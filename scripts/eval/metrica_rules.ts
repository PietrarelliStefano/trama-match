/**
 * The proposal rules (app/src/ai/proposals.ts) against real events, on the three open Metrica matches, with the
 * tracking as it is and made to look like a video pre-analysis (scripts/eval/degrade.ts).
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && npx vite-node ../scripts/eval/metrica_rules.ts -- /tmp/metrica [partite=1,2,3] [modo=pulito,video] [semi=3] [abbina=uno] [v=cross] [regola=valore ...]
 *
 * - abbina=uno: proposals and real events matched one to one (quality.matchPairs, as the app's «Qualità AI» does
 *   since 15 November 2026), the closest first; by default every proposal near a real event is right and every
 *   real event near a proposal is found, as in the tables of docs/STATO.md up to then (4-5 points more);
 * - partite: which matches (default all three). The rule of the house: tune on ONE (match 1), check on the others;
 * - modo: "pulito" = the tracking as Metrica gives it, "video" = degraded (default both);
 * - semi: how many different degradations are added up in "video" (default 3);
 * - fermo=senza: in "video", no ball at all while play is stopped (Metrica gives none; by default one is made up
 *   as a video shows it, see degrade.ts): the other extreme, for the stoppage rules;
 * - v=<tipo>: lists every real event (OK / --) and every proposal (OK / NEUTRO / FALSO) of that type
 *   (tiro, cross, ingresso_area, gioco_diretto, fermo);
 * - regola=valore: rules by the names of app/src/ai/rules.ts (e.g. crossGapS=0 stopOutS=0), as scripts/eval/phases.ts;
 * - d.<nome>=valore: a setting of the degradation (degrade.ts), e.g. d.airLost=0.7.
 *
 * To compare with the proposals of another commit (the "before" of a change), save that version next to the current
 * one and name it in PROPOSALS (it is measured with today's rules.ts: the settings it does not know are ignored):
 *   git show <commit>:app/src/ai/proposals.ts > app/src/ai/proposals.prima.ts
 *   cd app && PROPOSALS=$PWD/src/ai/proposals.prima.ts npx vite-node ../scripts/eval/metrica_rules.ts -- /tmp/metrica
 *   rm app/src/ai/proposals.prima.ts
 *
 * The reference, from Metrica's events (never shown to the rules):
 * - tiro: every SHOT; cross: every event Metrica calls CROSS (passes, lost balls, balls out). Balls from a wide
 *   channel in the last 30 m into the box that Metrica does not call a cross are NEUTRAL: a proposal there is
 *   neither right nor wrong;
 * - gioco diretto: open-play balls from the first 45 m, at least 30 m forward, landing past 60 m. Long balls from
 *   set pieces (goal kicks, free kicks) and somewhat shorter ones (22 m, past 52 m) are neutral;
 * - gioco fermo: the stretches (1 s or more) where Metrica gives no ball: the ball is out of play;
 * - transizioni: Metrica's RECOVERY events. A proposed transition is right if the team really won the ball there
 *   (within 3 s before the clip and 6 s into it). Only the precision counts: most recoveries are not proposed by design;
 * - ingresso in area: read on the clean ball path with the team of Metrica's last event (so on clean tracking it
 *   only checks who had the ball; it is there to see what the degraded tracking loses).
 * A proposal is right within ±3 s of a real event of the same team (the window of quality.benchmark).
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import * as current from "../../app/src/ai/proposals";
// PROPOSALS=<file>: another version of proposals.ts, saved next to the current one (it imports ./ai and ./rules).
const mod = (process.env.PROPOSALS ? await import(/* @vite-ignore */ process.env.PROPOSALS) : current) as typeof current;
const { propose, stoppages } = mod;
import { mergeRules } from "../../app/src/ai/rules";
import { MATCH_S, matchPairs } from "../../app/src/ai/quality";
import { degrade, nullRuns, VIDEO_LIKE } from "./degrade";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/metrica_rules.ts -- <cartella di metrica_matches.py> [partite=1,2,3] [modo=pulito,video] [semi=3] [v=tipo] [regola=valore ...]");
  process.exit(1);
}
const opt: Record<string, string> = {};
const given: Record<string, number | boolean> = {};
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  if (["partite", "modo", "semi", "v", "fermo", "abbina"].includes(k)) opt[k] = v;
  else if (k.startsWith("d.")) (VIDEO_LIKE as unknown as Record<string, number>)[k.slice(2)] = Number(v);
  else given[k] = v === "true" ? true : v === "false" ? false : Number(v);
}
const matches = (opt.partite ?? "1,2,3").split(",").map(Number);
const modes = (opt.modo ?? "pulito,video").split(",");
const seeds = Number(opt.semi ?? 3);
const rules = mergeRules(given);
const unknown = Object.keys(given).filter((k) => !(k in rules));
if (unknown.length) {
  console.error(`Regole sconosciute: ${unknown.join(", ")}`);
  process.exit(1);
}

interface RawEvent { t: number; end: number; team: TeamSide; type: string; sub: string; x: number | null; y: number | null; end_x: number | null; end_y: number | null }
interface Real { t: number; side: TeamSide; what: string }
interface Truth { real: Real[]; neutral: Real[] }
interface Row { real: number; found: number; right: number; neutral: number; caught: number }
const TYPES = ["tiro", "cross", "ingresso_area", "gioco_diretto", "transizione"] as const;
type Type = (typeof TYPES)[number];

const MID_Y = 34;
const BOX_HALF = 20.16;
const BOX_DEPTH = 16.5;

function load(n: number) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"]; events: RawEvent[] };
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  markKeepers(raw, dump.second_half);
  return { dump, raw };
}

/** The CSV matches say nothing about roles: the keeper is the player who stays deepest (as the video pipeline finds him). */
function markKeepers(d: AnalysisData, second: number): void {
  if (d.samples.some((s) => s.objs.some((o) => o[1] === 1))) return;
  const sum = new Map<number, { team: number; x: number; n: number }>();
  for (const s of d.samples) {
    if (s.t >= second) break;
    for (const o of s.objs) {
      if (!o[7]) continue;
      const a = sum.get(o[0]) ?? { team: o[2], x: 0, n: 0 };
      a.x += o[7][0];
      a.n++;
      sum.set(o[0], a);
    }
  }
  const keepers = new Set<number>();
  for (const team of [0, 1]) {
    const list = [...sum].filter(([, a]) => a.team === team && a.n > 1000).map(([id, a]) => ({ id, x: a.x / a.n }));
    const mean = list.reduce((s, a) => s + a.x, 0) / list.length;
    // The deepest of his team: the furthest from the middle on his team's side.
    const side = mean < 52.5 ? 1 : -1;
    list.sort((a, b) => side * (a.x - b.x));
    if (list[0]) keepers.add(list[0].id);
  }
  for (const s of d.samples) for (const o of s.objs) if (keepers.has(o[0])) o[1] = 1;
}

function truthOf(dump: ReturnType<typeof load>["dump"], clean: AnalysisData): { truth: Record<Type, Truth>; dead: [number, number][] } {
  const second = dump.second_half;
  const homeRight = dump.team_map.home_attacks !== "left";
  // Events as the aligned analysis shows them: the 2nd half turned round.
  const events = dump.events.map((e) => {
    const turn = e.t >= second;
    const fx = (x: number | null) => (x === null ? null : turn ? 105 - x : x);
    const fy = (y: number | null) => (y === null ? null : turn ? 68 - y : y);
    return { ...e, x: fx(e.x), y: fy(e.y), end_x: fx(e.end_x), end_y: fy(e.end_y) };
  });
  const depth = (side: TeamSide, x: number) => ((side === "home") === homeRight ? x : 105 - x);
  const truth = Object.fromEntries(TYPES.map((t) => [t, { real: [], neutral: [] }])) as Record<Type, Truth>;
  const setPieces = events.filter((e) => e.type === "SET PIECE").map((e) => e.t);
  for (const e of events) {
    // Recoveries: a transition proposed where the team really won the ball (not at a restart) is right. Most real
    // recoveries are not proposed by design (lost again at once, same action): only the precision says something.
    if (e.type === "RECOVERY") truth.transizione.real.push({ t: e.t, side: e.team, what: `RECOVERY ${e.sub}` });
    if (e.type === "SHOT") {
      const d = e.x !== null ? 105 - depth(e.team, e.x) : NaN;
      truth.tiro.real.push({ t: e.t, side: e.team, what: `${e.sub || "tiro"} da ${Math.round(d)} m${d > BOX_DEPTH || Math.abs((e.y ?? MID_Y) - MID_Y) > BOX_HALF ? " (fuori area)" : ""}` });
    }
    if (!["PASS", "BALL LOST", "BALL OUT"].includes(e.type) || e.x === null || e.y === null) continue;
    const from = depth(e.team, e.x);
    const to = e.end_x !== null ? depth(e.team, e.end_x) : null;
    const intoBox = to !== null && e.end_y !== null && 105 - to <= BOX_DEPTH && Math.abs(e.end_y - MID_Y) <= BOX_HALF;
    const wide = 105 - from <= 30 && Math.abs(e.y - MID_Y) > BOX_HALF;
    if (e.sub.includes("CROSS")) truth.cross.real.push({ t: e.t, side: e.team, what: `${e.type} ${e.sub}` });
    else if (wide && intoBox) truth.cross.neutral.push({ t: e.t, side: e.team, what: `${e.type} ${e.sub} dalla fascia in area` });
    if (to === null) continue;
    const dead = e.sub.includes("GOAL KICK") || setPieces.some((t) => e.t - t >= -0.2 && e.t - t <= 1.5);
    const what = `${e.type} ${e.sub} da ${Math.round(from)} a ${Math.round(to)} m in ${(e.end - e.t).toFixed(1)} s`;
    if (from <= 45 && to - from >= 30 && to >= 60 && !dead) truth.gioco_diretto.real.push({ t: e.t, side: e.team, what });
    else if (to - from >= 22 && to >= 52) truth.gioco_diretto.neutral.push({ t: e.t, side: e.team, what: `${what}${dead ? " (palla inattiva)" : ""}` });
  }
  // Entries into the box on the clean path, for the team of the last event.
  let k = 0;
  let last: TeamSide | null = null;
  let prev: { t: number; x: number; y: number } | null = null;
  const S = clean.samples;
  for (let i = 0; i < S.length; i++) {
    const b = S[i].ball?.[3];
    while (k < events.length && events[k].t <= S[i].t) {
      if (["PASS", "CARRY", "RECOVERY", "SHOT", "SET PIECE"].includes(events[k].type)) last = events[k].team;
      k++;
    }
    if (!b) {
      prev = null;
      continue;
    }
    const cur = { t: S[i].t, x: b[0], y: b[1] };
    if (prev && last && cur.t - prev.t < 0.5) {
      const inside = (p: { x: number; y: number }) => 105 - depth(last!, p.x) <= BOX_DEPTH && Math.abs(p.y - MID_Y) <= BOX_HALF;
      const next = S[i + 2]?.ball?.[3];
      if (!inside(prev) && inside(cur) && next && inside({ x: next[0], y: next[1] })) {
        const list = truth.ingresso_area.real;
        if (!list.length || cur.t - list[list.length - 1].t >= 4 || list[list.length - 1].side !== last) list.push({ t: cur.t, side: last, what: "palla in area" });
      }
    }
    prev = cur;
  }
  const dead = nullRuns(S).map(([i, j]): [number, number] => [S[i].t, S[j - 1].t]).filter(([a, b]) => b - a >= 1);
  return { truth, dead };
}

const overlap = (a: [number, number][], b: [number, number][]) => {
  let total = 0;
  let j = 0;
  for (const [s, e] of a) {
    while (j < b.length && b[j][1] < s) j++;
    for (let k = j; k < b.length && b[k][0] < e; k++) total += Math.max(0, Math.min(e, b[k][1]) - Math.max(s, b[k][0]));
  }
  return total;
};
const length = (a: [number, number][]) => a.reduce((s, [x, y]) => s + y - x, 0);

interface Result {
  rows: Record<Type, Row>;
  stop: { real: number; found: number; both: number; first: number; firstOf: number; total: number };
  moments: number;
  momentsDead: number;
  counts: Record<string, number>;
  /** Real long balls not proposed as gioco diretto because they are inside a proposed counter-attack. */
  inCounter: number;
  ms: number;
  n: number;
}

function when(type: Type, e: TagEvent): number {
  return e.kind === "event" ? e.at ?? e.start : e.start;
}

function matchesReal(type: Type, e: TagEvent, r: Real): boolean {
  if (e.owner !== r.side) return false;
  // A transition's clip starts a few seconds before the recovery (3 by default, fewer after a stoppage).
  if (type === "transizione") return r.t >= e.start - MATCH_S && r.t <= e.start + 2 * MATCH_S;
  // A moment holds the long ball anywhere inside it; an event is an instant.
  if (e.kind === "moment") return r.t >= e.start - MATCH_S && r.t <= e.end;
  return Math.abs(when(type, e) - r.t) <= MATCH_S;
}

const pick = (type: Type, all: TagEvent[]) => all.filter((e) => (type === "gioco_diretto" ? e.attack_phase === "gioco_diretto" : type === "transizione" ? e.moment === "transizione" : e.code === type));

function run(data: AnalysisData, map: AnalysisInfo["team_map"], truth: Record<Type, Truth>, dead: [number, number][], label: string): Result {
  const started = performance.now();
  const all = propose({ data, map, videoId: "v", names: { home: "CASA", away: "OSPITI" }, rules });
  const ms = performance.now() - started;
  const rows = {} as Record<Type, Row>;
  let inCounter = 0;
  for (const type of TYPES) {
    const mine = pick(type, all);
    const { real, neutral } = truth[type];
    let right = mine.filter((m) => real.some((r) => matchesReal(type, m, r)));
    let caught = real.filter((r) => mine.some((m) => matchesReal(type, m, r)));
    if (opt.abbina === "uno") {
      const pairs = matchPairs(mine, real, (m, r) => (matchesReal(type, m, r) ? Math.abs(when(type, m) - r.t) : null));
      right = pairs.map(([i]) => mine[i]);
      caught = pairs.map(([, j]) => real[j]);
    }
    const grey = mine.filter((m) => !right.includes(m) && neutral.some((r) => matchesReal(type, m, r)));
    rows[type] = { real: real.length, found: mine.length, right: right.length, neutral: grey.length, caught: caught.length };
    // A real long ball inside a proposed counter-attack of the same team is not missed: it is proposed as that.
    if (type === "gioco_diretto") inCounter = real.filter((r) => !caught.includes(r) && all.some((e) => e.attack_phase === "contropiede" && e.owner === r.side && r.t >= e.start && r.t <= e.end)).length;
    if (opt.v === type) {
      console.log(`\n-- ${label}: ${type}`);
      for (const r of real) console.log(`  vero  ${r.side.padEnd(4)} ${r.t.toFixed(1).padStart(7)} ${caught.includes(r) ? "OK" : "--"} ${r.what}`);
      for (const m of mine) console.log(`  prop  ${m.owner.padEnd(4)} ${when(type, m).toFixed(1).padStart(7)} ${right.includes(m) ? "OK    " : grey.includes(m) ? "NEUTRO" : "FALSO "} ${m.ai_reason}`);
    }
  }
  const pauses = stoppages(data, rules);
  // The first 3 s of each real stoppage of 5 s or more: what the old rule missed (the ball just gone out).
  const long = dead.filter(([a, b]) => b - a >= 5);
  const firsts = long.map(([a]): [number, number] => [a, a + 3]);
  const tactical = all.filter((e) => e.kind === "moment").map((e): [number, number] => [e.start, e.end]).sort((a, b) => a[0] - b[0]);
  if (opt.v === "fermo") {
    console.log(`\n-- ${label}: gioco fermo`);
    for (const [a, b] of dead) console.log(`  vero  ${a.toFixed(1).padStart(7)} – ${b.toFixed(1).padStart(7)} (${(b - a).toFixed(0)} s) coperto ${Math.round((100 * overlap([[a, b]], pauses)) / (b - a))}%`);
    for (const [a, b] of pauses) console.log(`  prop  ${a.toFixed(1).padStart(7)} – ${b.toFixed(1).padStart(7)} (${(b - a).toFixed(0)} s) vero ${Math.round((100 * overlap([[a, b]], dead)) / Math.max(0.1, b - a))}%`);
  }
  const counts: Record<string, number> = {};
  for (const e of all) {
    const key = e.kind === "event" ? e.code : e.moment === "transizione" ? e.attack_phase : e.attack_phase === "gioco_diretto" ? "gioco_diretto" : "possesso";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const total = data.samples.length * 0.2;
  return {
    rows, ms, n: 1, counts, inCounter,
    stop: { real: length(dead), found: length(pauses), both: overlap(pauses, dead), first: overlap(firsts, pauses), firstOf: length(firsts), total },
    moments: length(tactical), momentsDead: overlap(tactical, dead),
  };
}

function add(a: Result | null, b: Result): Result {
  if (!a) return b;
  for (const t of TYPES) for (const k of ["real", "found", "right", "neutral", "caught"] as const) a.rows[t][k] += b.rows[t][k];
  for (const k of ["real", "found", "both", "first", "firstOf", "total"] as const) a.stop[k] += b.stop[k];
  for (const [k, v] of Object.entries(b.counts)) a.counts[k] = (a.counts[k] ?? 0) + v;
  a.moments += b.moments;
  a.momentsDead += b.momentsDead;
  a.inCounter += b.inCounter;
  a.ms += b.ms;
  a.n += b.n;
  return a;
}

/** The same result as one average run (so that matches add up, whatever the number of degradations). */
function perRun(r: Result): Result {
  const n = r.n;
  const out = structuredClone(r);
  for (const t of TYPES) for (const k of ["real", "found", "right", "neutral", "caught"] as const) out.rows[t][k] /= n;
  for (const k of ["real", "found", "both", "first", "firstOf", "total"] as const) out.stop[k] /= n;
  for (const k of Object.keys(out.counts)) out.counts[k] /= n;
  out.moments /= n;
  out.momentsDead /= n;
  out.inCounter /= n;
  out.ms /= n;
  out.n = 1;
  return out;
}

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");
const NAMES: Record<Type, string> = { tiro: "Tiri", cross: "Cross", ingresso_area: "Ingressi in area", gioco_diretto: "Gioco diretto", transizione: "Transizioni" };

function print(title: string, r: Result): void {
  const n = r.n;
  const f = (v: number) => (Number.isInteger(v / n) ? String(v / n) : (v / n).toFixed(1));
  console.log(`\n== ${title}${n > 1 ? ` (media di ${n} degradazioni)` : ""} · propose ${(r.ms / n / 1000).toFixed(2)} s`);
  console.log(`   ${"tipo".padEnd(17)} ${"veri".padStart(5)} ${"proposti".padStart(8)} ${"giusti".padStart(6)} ${"neutri".padStart(6)} ${"precisione".padStart(10)} ${"trovati".padStart(7)} ${"richiamo".padStart(8)}`);
  for (const t of TYPES) {
    const x = r.rows[t];
    console.log(`   ${NAMES[t].padEnd(17)} ${f(x.real).padStart(5)} ${f(x.found).padStart(8)} ${f(x.right).padStart(6)} ${f(x.neutral).padStart(6)} ${pct(x.right, x.found - x.neutral).padStart(10)} ${f(x.caught).padStart(7)} ${pct(x.caught, x.real).padStart(8)}`);
  }
  if (r.rows.gioco_diretto.found) console.log(`   Gioco diretto: altre ${f(r.inCounter)} palle lunghe vere sono dentro un contropiede proposto (non contate tra le trovate)`);
  const s = r.stop;
  console.log(`   Gioco fermo: vero ${pct(s.real, s.total)} della partita · trovato ${pct(s.found, s.total)} · del fermo vero preso ${pct(s.both, s.real)} · del trovato è davvero fermo ${pct(s.both, s.found)} · primi 3 s dopo l'interruzione ${pct(s.first, s.firstOf)}`);
  console.log(`   Clip tattiche: ${Math.round(r.moments / n / 60)} min, di cui a gioco fermo ${pct(r.momentsDead, r.moments)} · ${Object.entries(r.counts).sort().map(([k, v]) => `${k} ${f(v)}`).join(" · ")}`);
}

const changed = Object.entries(rules).filter(([k, v]) => v !== mergeRules()[k as keyof typeof rules]).map(([k, v]) => `${k}=${v}`);
console.log(`Regole: ${changed.join(" ") || "predefinite"}${opt.abbina === "uno" ? " · abbinamento uno a uno" : ""}`);
const sums: Record<string, Result | null> = {};
for (const n of matches) {
  const { dump, raw } = load(n);
  const clean = prepareAnalysis(structuredClone(raw), dump.second_half);
  const { truth, dead } = truthOf(dump, clean);
  for (const mode of modes) {
    let res: Result | null = null;
    if (mode === "pulito") res = run(clean, dump.team_map, truth, dead, `partita ${n} pulito`);
    else for (let seed = 1; seed <= seeds; seed++) res = add(res, run(prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE, deadBall: opt.fermo !== "senza" }), dump.second_half), dump.team_map, truth, dead, `partita ${n} video seme ${seed}`));
    print(`Metrica ${n} · ${mode === "pulito" ? "tracking pulito" : "come da video"}`, res!);
    // The matches never used for tuning, together.
    if (n !== 1 && matches.filter((m) => m !== 1).length > 1) sums[mode] = add(sums[mode] ?? null, perRun(res!));
  }
}
for (const [mode, r] of Object.entries(sums)) if (r) print(`Partite di verifica insieme (mai usate per tarare) · ${mode === "pulito" ? "tracking pulito" : "come da video"}`, { ...r, ms: r.ms / r.n, n: 1 });
process.exit(0);
