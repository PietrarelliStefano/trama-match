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
import type { AnalysisData, AnalysisInfo, TagEvent } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import * as current from "../../app/src/ai/proposals";
// PROPOSALS=<file>: another version of proposals.ts, saved next to the current one (it imports ./ai and ./rules).
const mod = (process.env.PROPOSALS ? await import(/* @vite-ignore */ process.env.PROPOSALS) : current) as typeof current;
const { propose, stoppages } = mod;
import { mergeRules } from "../../app/src/ai/rules";
import { matchPairs } from "../../app/src/ai/quality";
import { degrade, VIDEO_LIKE } from "./degrade";
import { loadMatch, matchesReal, pick, truthOf, TYPES, when, type Truth, type Type } from "./metrica_truth";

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

interface Row { real: number; found: number; right: number; neutral: number; caught: number }
const load = (n: number) => loadMatch(dir, n);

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
