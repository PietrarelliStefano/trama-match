/**
 * Phases «al limite» (rule edgeMarginM, app/src/ai/proposals.ts): are the proposals marked as close to a threshold
 * really the ones whose phase changes when the tracking is a little different?
 *
 *   cd app && npx vite-node ../scripts/eval/phase_edge.ts -- <cartella di metrica_matches.py> [partite=2,3] [sposta=3] [regola=valore ...]
 *
 * The «possesso» proposals on the clean tracking are compared, second by second, with those on the same match
 * after a perturbation: the calibration moved by ±`sposta` m along the pitch, the tracking made to look like a
 * video (degrade.ts, 3 seeds), and both. Only the seconds where both give the ball to the same team count.
 * Printed: the share of seconds marked «al limite» (the line of the team defending close to a threshold), how
 * often the block changes there and where nothing is marked, and how much score the marked ones lose.
 * (The same mark on the ball's depth against the zone thresholds was measured here and dropped: marked phases
 * changed 9–18% of the time against 7–9% of the others.)
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, AnalysisObject, TagEvent } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { phaseEdges, propose } from "../../app/src/ai/proposals";
import { mergeRules } from "../../app/src/ai/rules";
import { degrade, VIDEO_LIKE } from "./degrade";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/phase_edge.ts -- <cartella di metrica_matches.py> [partite=2,3] [sposta=3] [regola=valore ...]");
  process.exit(1);
}
const opt: Record<string, string> = {};
const given: Record<string, number> = {};
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  if (k === "partite" || k === "sposta") opt[k] = v;
  else given[k] = Number(v);
}
const matches = (opt.partite ?? "2,3").split(",").map(Number);
const SHIFT = Number(opt.sposta ?? 3);
const rules = mergeRules(given);

function shifted(raw: AnalysisData, dx: number): AnalysisData {
  return {
    ...raw,
    samples: raw.samples.map((s) => ({
      ...s,
      objs: s.objs.map((o): AnalysisObject => [o[0], o[1], o[2], o[3], o[4], o[5], o[6], o[7] ? [o[7][0] + dx, o[7][1]] : null]),
      ball: s.ball ? [s.ball[0], s.ball[1], s.ball[2], s.ball[3] ? [s.ball[3][0] + dx, s.ball[3][1]] : null] : null,
    })),
  } as AnalysisData;
}

/** The CSV matches say nothing about roles: the keeper is the player who stays deepest (as in metrica_rules.ts). */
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
    const side = mean < 52.5 ? 1 : -1;
    list.sort((a, b) => side * (a.x - b.x));
    if (list[0]) keepers.add(list[0].id);
  }
  for (const s of d.samples) for (const o of s.objs) if (keepers.has(o[0])) o[1] = 1;
}

interface Second { owner: string; att: string; def: string; line: boolean; ball: boolean; score: number }

function seconds(data: AnalysisData, map: AnalysisInfo["team_map"], n: number, r = rules): (Second | null)[] {
  const out: (Second | null)[] = new Array(n).fill(null);
  const all = propose({ data, map, videoId: "v", names: { home: "CASA", away: "OSPITI" }, rules: r });
  for (const e of all.filter((x: TagEvent) => x.moment === "possesso" && x.attack_phase !== "gioco_diretto")) {
    const edges = phaseEdges(e.ai_reason);
    const row = { owner: e.owner, att: e.attack_phase, def: e.defense_phase, line: edges.some((x) => x.what === "linea"), ball: edges.some((x) => x.what === "palla"), score: e.ai_score ?? 0 };
    for (let s = Math.ceil(e.start); s < e.end && s < n; s++) out[s] = row;
  }
  return out;
}

interface Acc { both: number; lineN: number; lineFlip: number; clearN: number; clearFlip: number; ballN: number; ballFlip: number; openN: number; openFlip: number }
const acc: Record<string, Acc> = {};
let marked = 0;
let lost = 0;
let lowered = 0;
let total = 0;
for (const n of matches) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"] };
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  markKeepers(raw, dump.second_half);
  const N = Math.ceil(raw.samples[raw.samples.length - 1].t) + 2;
  const prep = (d: AnalysisData) => prepareAnalysis(structuredClone(d), dump.second_half);
  const clean = prep(raw);
  const A = seconds(clean, dump.team_map, N);
  // What the mark costs: the same proposals without it.
  const plain = seconds(clean, dump.team_map, N, mergeRules({ ...given, edgeMarginM: 0 }));
  for (let s = 0; s < N; s++) {
    if (!plain[s]) continue;
    total++;
    if (!A[s]) lost++;
    else if (A[s]!.line || A[s]!.ball) {
      marked++;
      lowered += plain[s]!.score - A[s]!.score;
    }
  }
  // One at a time: each is a whole match in memory.
  const perturbed: [string, () => AnalysisData][] = [
    [`calibrazione ±${SHIFT} m`, () => shifted(raw, SHIFT)], [`calibrazione ±${SHIFT} m`, () => shifted(raw, -SHIFT)],
    ...[1, 2, 3].map((s): [string, () => AnalysisData] => ["come da video", () => degrade(raw, s * 101 + n, { ...VIDEO_LIKE })]),
    ...[1, 2].map((s): [string, () => AnalysisData] => [`come da video + calibrazione ±${SHIFT} m`, () => shifted(degrade(raw, s * 101 + n, { ...VIDEO_LIKE }), s === 1 ? SHIFT : -SHIFT)]),
  ];
  for (const [name, make] of perturbed) {
    const B = seconds(prepareAnalysis(make(), dump.second_half), dump.team_map, N);
    const r = (acc[name] ??= { both: 0, lineN: 0, lineFlip: 0, clearN: 0, clearFlip: 0, ballN: 0, ballFlip: 0, openN: 0, openFlip: 0 });
    for (let s = 0; s < N; s++) {
      const a = A[s];
      const b = B[s];
      if (!a || !b || a.owner !== b.owner) continue;
      r.both++;
      if (a.line) {
        r.lineN++;
        if (a.def !== b.def) r.lineFlip++;
      } else {
        r.clearN++;
        if (a.def !== b.def) r.clearFlip++;
      }
      if (a.ball) {
        r.ballN++;
        if (a.att !== b.att) r.ballFlip++;
      } else {
        r.openN++;
        if (a.att !== b.att) r.openFlip++;
      }
    }
  }
}
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "–");
console.log(`Partite ${matches.join("+")} · margine ${rules.edgeMarginM} m · secondi di «possesso» sui dati puliti: segnati «al limite» ${pct(marked, total)}, affidabilità tolta in media ${(marked ? lowered / marked : 0).toFixed(2)}, proposte perse per il segno ${pct(lost, total)}`);
for (const [k, r] of Object.entries(acc)) {
  console.log(`${k.padEnd(40)} BLOCCO: al limite ${pct(r.lineN, r.both).padStart(6)} dei secondi, cambia ${pct(r.lineFlip, r.lineN).padStart(6)} · non segnato cambia ${pct(r.clearFlip, r.clearN).padStart(6)} (preso ${pct(r.lineFlip, r.lineFlip + r.clearFlip)} dei cambi)`);
}
process.exit(0);
