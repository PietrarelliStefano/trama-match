/**
 * Measures the AI proposals on every match of the reference set (banco_prepara.py), with the app's own code.
 *
 *   cd app && npx vite-node ../scripts/eval/banco.ts -- [--salva] [--banco ../../Dati/banco]
 *
 * For each match the proposals are made again from the pre-analysis with the default rules (what a match with no
 * rules of its own gets), never told where the analyst tagged, and compared with:
 * - ESPN (when linked): shots right and found (±25 s, same team; when ESPN gives only the minute, from 5 s before to
 *   65 s after it), stoppages caught, shots inside a stoppage;
 * - the analyst's tags: "trovati" = confirmed tags (by hand or accepted proposals, with the analyst's type and times)
 *   that a proposal of the same type covers; "giuste" = proposals of the types the analyst has reviewed (at least 5
 *   decided, at most 20% still waiting), inside the stretch of that type's decisions, that match a confirmed tag of
 *   the same type. Elsewhere the analyst has not looked, so a proposal there is neither right nor wrong. A match with
 *   no rejected proposal is flagged: they may have been accepted all at once, and "giuste" says little.
 * Rows for the "taratura" matches and the "verifica" ones, then the change against the last measure saved with
 * --salva (banco/misura.json): a rule is kept only if it does not get worse on the verifica matches.
 * Prints only counts, never names, notes or players.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent } from "../../app/src/api/types";
import { alignHalves, dropBadPositions } from "../../app/src/ai/ai";
import { propose, stoppages } from "../../app/src/ai/proposals";
import { ESPN_MATCH_S, MATCH_S } from "../../app/src/ai/quality";

interface Match {
  project: string;
  name: string;
  video: string;
  analysis: string;
  kickoff: number;
  second_half: number;
  team_map: AnalysisInfo["team_map"];
}
interface Espn { kind: string; side: string; t: number; outcome?: string; how?: string }
interface Figures {
  proposals: number;
  clipMinutes: number;
  /** Proposed «Rigore». */
  penalties?: number;
  shots?: { real: number; proposed: number; right: number; found: number };
  /** Shots found per outcome and type of the commentary ("esito:alto", "tipo:testa"…): [found, real]. */
  shotClasses?: Record<string, [number, number]>;
  stops?: { real: number; caught: number; shotsInPause: number };
  analyst?: { tags: number; found: number; rejected: number; inStretch: number; right: number };
  /** ESPN gave the shots only to the minute. */
  minuteClock?: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).filter((a) => a !== "--");
const save = args.includes("--salva");
const at = args.indexOf("--banco");
const banco = at >= 0 ? resolve(args[at + 1]) : resolve(here, "../../../Dati/banco");
if (!existsSync(resolve(banco, "banco.json"))) {
  console.error(`Non trovo ${banco}/banco.json: prima esegui engine/.venv/bin/python scripts/eval/banco_prepara.py`);
  process.exit(1);
}
const read = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;
const listing = read<{ matches: { project: string; name: string; role: "taratura" | "verifica" }[] }>(resolve(banco, "banco.json"));

const PROPOSED_SHOT = ["gol", "tiro_porta", "tiro_fuori", "tiro_respinto"];
const MIN_DECIDED = 5;
const MAX_WAITING = 0.2;
const typeKey = (e: Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code">) =>
  `${e.kind}|${e.moment}|${e.owner}|${e.attack_phase}|${e.defense_phase}|${e.code}`;
/**
 * The tag says the same as the proposal: AI proposals are neutral (a transition carries both the attacking and the
 * defending phase), a tag by hand fills only the analysed team's side. Same kind, moment, owner and code, and every
 * phase the tag names is the proposal's.
 */
const compatible = (p: Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code">, t: typeof p) =>
  p.kind === t.kind && p.moment === t.moment && p.owner === t.owner && p.code === t.code &&
  (!t.attack_phase || t.attack_phase === p.attack_phase) && (!t.defense_phase || t.defense_phase === p.defense_phase);
const overlap = (a: TagEvent, b: TagEvent) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
/** A proposal and a tag are the same thing: same type, and the same instant (events) or mostly the same stretch (clips). */
const same = (p: TagEvent, t: TagEvent) => {
  if (!compatible(p, t)) return false;
  if (p.kind === "event") return Math.abs((p.at ?? p.start) - (t.at ?? t.start)) <= MATCH_S;
  return overlap(p, t) > 0.5 * Math.min(p.end - p.start, t.end - t.start);
};

function measure(match: Match, espn: Espn[] | null, events: TagEvent[]): Figures {
  const raw = JSON.parse(gunzipSync(readFileSync(match.analysis)).toString()) as AnalysisData;
  dropBadPositions(raw);
  const data = alignHalves(raw, match.second_half);
  const all = propose({ data, map: match.team_map, videoId: match.video, names: { home: "CASA", away: "OSPITI" } });
  const f: Figures = {
    proposals: all.length,
    clipMinutes: Math.round(all.filter((e) => e.kind === "moment").reduce((s, e) => s + e.end - e.start, 0) / 60),
    penalties: all.filter((e) => e.moment === "palla_inattiva" && e.attack_phase === "rigore").length,
  };
  if (espn) {
    const real = espn.filter((r) => PROPOSED_SHOT.includes(r.kind));
    // A proposed «Rigore» is a shot too (ESPN counts the penalty as one), at the kick: lead of the clip after its start.
    const mine = all.flatMap((e) =>
      e.code === "tiro" ? [e] : e.moment === "palla_inattiva" && e.attack_phase === "rigore" ? [{ ...e, at: e.start + 3 }] : []);
    // ESPN without seconds: every shot on a whole minute from the start of its half.
    const halfStart = (t: number) => (t >= match.second_half ? match.second_half : match.kickoff);
    const minuteClock = real.length > 3 && real.every((r) => {
      const s = (r.t - halfStart(r.t)) % 60;
      return Math.min(s, 60 - s) < 0.2;
    });
    f.minuteClock = minuteClock;
    const hit = (m: TagEvent, r: Espn) => {
      const d = (m.at ?? m.start) - r.t;
      return m.owner === r.side && (minuteClock ? d >= -5 && d <= 65 : Math.abs(d) <= ESPN_MATCH_S);
    };
    f.shots = {
      real: real.length, proposed: mine.length,
      right: mine.filter((m) => real.some((r) => hit(m, r))).length,
      found: real.filter((r) => mine.some((m) => hit(m, r))).length,
    };
    const classes: Record<string, [number, number]> = {};
    for (const r of real) {
      const ok = mine.some((m) => hit(m, r)) ? 1 : 0;
      for (const key of [r.outcome && `esito:${r.outcome}`, r.how && `tipo:${r.how}`]) {
        if (!key) continue;
        const c = (classes[key] ??= [0, 0]);
        c[0] += ok;
        c[1]++;
      }
    }
    f.shotClasses = classes;
    const pauses = stoppages(data);
    const stops = espn.filter((r) => r.kind.startsWith("stop:"));
    f.stops = {
      real: stops.length,
      caught: stops.filter((s) => pauses.some(([a, b]) => b >= s.t - 15 && a <= s.t + 45)).length,
      shotsInPause: real.filter((s) => pauses.some(([a, b]) => s.t - 2 >= a && s.t - 2 <= b)).length,
    };
  }
  // The analyst's truth: confirmed tags of the types the AI proposes, with the analyst's own type and times.
  const tags = events.filter((e) => e.status === "confirmed" && e.end >= e.start && all.some((p) => compatible(p, e)));
  if (tags.length) {
    // Reviewed types: what the AI first proposed (ai_original), decided enough and with little still waiting.
    const ai = events.filter((e) => e.origin === "ai");
    const firstOf = (e: TagEvent) => (e.ai_original ? { ...e, ...e.ai_original } as TagEvent : e);
    const byType = new Map<string, { decided: number; waiting: number; from: number; to: number }>();
    for (const e of ai) {
      const o = firstOf(e);
      const r = byType.get(typeKey(o)) ?? { decided: 0, waiting: 0, from: Infinity, to: -Infinity };
      if (e.status === "proposed") r.waiting++;
      else {
        r.decided++;
        r.from = Math.min(r.from, o.start, e.start);
        r.to = Math.max(r.to, o.end, e.end);
      }
      byType.set(typeKey(o), r);
    }
    const judged = all.filter((p) => {
      const r = byType.get(typeKey(p));
      return r && r.decided >= MIN_DECIDED && r.waiting <= MAX_WAITING * r.decided && p.start >= r.from && p.end <= r.to;
    });
    f.analyst = {
      tags: tags.length,
      found: tags.filter((t) => all.some((p) => same(p, t))).length,
      rejected: ai.filter((e) => e.status === "rejected").length,
      inStretch: judged.length,
      right: judged.filter((p) => tags.some((t) => same(p, t))).length,
    };
  }
  return f;
}

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");
const cell = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? "–" : `${a}/${b} ${pct(a, b)}`);

function row(name: string, f: Figures): string[] {
  return [
    name,
    String(f.proposals),
    String(f.clipMinutes),
    cell(f.shots?.right, f.shots?.proposed),
    cell(f.shots?.found, f.shots?.real) + (f.minuteClock ? "*" : ""),
    cell(f.stops?.caught, f.stops?.real),
    f.stops ? `${f.stops.shotsInPause}` : "–",
    f.analyst?.inStretch ? cell(f.analyst.right, f.analyst.inStretch) : "–",
    cell(f.analyst?.found, f.analyst?.tags),
  ];
}

function sum(list: Figures[]): Figures {
  const add = <K extends "shots" | "stops" | "analyst">(k: K) => {
    const parts = list.map((f) => f[k]).filter(Boolean) as NonNullable<Figures[K]>[];
    if (!parts.length) return undefined;
    const out = {} as Record<string, number>;
    for (const p of parts) for (const [key, v] of Object.entries(p)) out[key] = (out[key] ?? 0) + (v as number);
    return out as unknown as Figures[K];
  };
  return {
    proposals: list.reduce((s, f) => s + f.proposals, 0),
    clipMinutes: list.reduce((s, f) => s + f.clipMinutes, 0),
    shots: add("shots"), stops: add("stops"), analyst: add("analyst"),
  };
}

const HEAD = ["Gara", "Proposte", "Min clip", "Tiri giusti", "Tiri trovati", "Pause ESPN", "Tiri in pausa", "Giuste (rivisto)", "Tag trovati"];
function print(rows: string[][]): void {
  const widths = HEAD.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r: string[]) => r.map((c, i) => (i ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  ");
  console.log(line(HEAD));
  for (const r of rows) console.log(line(r));
}

const results: Record<string, Figures> = {};
const rows: string[][] = [];
for (const role of ["taratura", "verifica"] as const) {
  const mine = listing.matches.filter((m) => m.role === role);
  if (!mine.length) continue;
  for (const m of mine) {
    const folder = resolve(banco, m.project);
    const match = read<Match>(resolve(folder, "gara.json"));
    if (!existsSync(match.analysis)) {
      console.error(`${m.name}: manca la pre-analisi (${match.analysis}), la salto.`);
      continue;
    }
    const espn = existsSync(resolve(folder, "espn.json")) ? read<Espn[]>(resolve(folder, "espn.json")) : null;
    results[m.project] = measure(match, espn, read<TagEvent[]>(resolve(folder, "decisioni.json")));
    rows.push(row(`${m.name} (${role})`, results[m.project]));
  }
  const present = mine.filter((m) => results[m.project]);
  if (present.length > 1) rows.push(row(`Totale ${role}`, sum(present.map((m) => results[m.project]))));
}
console.log("");
print(rows);
console.log("\nTiri: ±25 s dalla cronaca ESPN, stessa squadra (* = ESPN solo al minuto: da −5 a +65 s). Giuste: tipi già rivisti, nel tratto delle decisioni.");
// Shots found per kind of shot, as the commentary describes them.
const withClasses = listing.matches.filter((m) => results[m.project]?.shotClasses && Object.keys(results[m.project].shotClasses!).length);
if (withClasses.length) {
  const KEYS = ["esito:porta", "esito:fuori", "esito:alto", "esito:respinto", "tipo:piede", "tipo:testa", "tipo:punizione", "tipo:rigore"];
  const LABEL: Record<string, string> = {
    "esito:porta": "in porta (gol e parate)", "esito:fuori": "fuori", "esito:alto": "alti", "esito:respinto": "respinti",
    "tipo:piede": "di piede", "tipo:testa": "di testa", "tipo:punizione": "su punizione", "tipo:rigore": "rigori",
  };
  console.log("\nTiri ESPN trovati, per come li descrive la cronaca:");
  const width = Math.max(...withClasses.map((m) => m.name.length));
  console.log(`  ${"".padEnd(26)}${withClasses.map((m) => m.name.padStart(width + 2)).join("")}`);
  for (const k of KEYS) {
    if (!withClasses.some((m) => results[m.project].shotClasses![k])) continue;
    const cells = withClasses.map((m) => {
      const c = results[m.project].shotClasses![k];
      return (c ? `${c[0]}/${c[1]}` : "–").padStart(width + 2);
    });
    console.log(`  ${LABEL[k].padEnd(26)}${cells.join("")}`);
  }
}
console.log(`\nRigori proposti: ${listing.matches.filter((m) => results[m.project]).map((m) => `${m.name} ${results[m.project].penalties ?? 0}`).join(" · ")}`);
for (const m of listing.matches) {
  const f = results[m.project];
  if (f?.analyst?.inStretch && !f.analyst.rejected)
    console.log(`Attenzione, ${m.name}: nessuna proposta scartata. Se sono state accettate in blocco, «giuste» non misura la precisione.`);
}

// Change against the last saved measure.
const saved = resolve(banco, "misura.json");
if (existsSync(saved)) {
  const before = read<{ date: string; commit: string; results: Record<string, Figures> }>(saved);
  const delta = (a: number | undefined, b: number | undefined, label: string) =>
    a === undefined || b === undefined || a === b ? "" : `${label} ${b > a ? "+" : ""}${b - a}`;
  const lines: string[] = [];
  for (const m of listing.matches) {
    const [a, b] = [before.results[m.project], results[m.project]];
    if (!a || !b) continue;
    const parts = [
      delta(a.proposals, b.proposals, "proposte"),
      delta(a.shots?.right, b.shots?.right, "tiri giusti"),
      delta(a.shots?.found, b.shots?.found, "tiri trovati"),
      delta(a.stops?.caught, b.stops?.caught, "pause prese"),
      delta(a.stops?.shotsInPause, b.stops?.shotsInPause, "tiri in pausa"),
      delta(a.analyst?.right, b.analyst?.right, "giuste"),
      delta(a.analyst?.found, b.analyst?.found, "tag trovati"),
    ].filter(Boolean);
    lines.push(`  ${m.name}: ${parts.length ? parts.join(", ") : "uguale"}`);
  }
  console.log(`\nRispetto alla misura del ${before.date} (${before.commit}):`);
  for (const l of lines) console.log(l);
}
if (save) {
  let commit = "";
  try {
    commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: here }).toString().trim();
    if (execFileSync("git", ["status", "--porcelain", "--", "../../app/src/ai"], { cwd: here }).toString().trim()) commit += " + modifiche";
  } catch {
    commit = "?";
  }
  writeFileSync(saved, JSON.stringify({ date: new Date().toISOString().slice(0, 10), commit, results }, null, 1) + "\n");
  console.log(`\nMisura salvata in ${saved}`);
}
