/**
 * The players' speed behind «gioco fermo» (proposals.playerSpeeds), on the open Metrica matches made to look like a
 * video (scripts/eval/degrade.ts): how far the median speed of the outfield players is from the truth, and how
 * often «slow» (under stopPlayerMs) is said when it is true.
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && npx vite-node ../scripts/eval/speed_eval.ts -- /tmp/metrica [partite=2,3] [semi=3] [lento=1.5]
 *
 * The truth is the same measure on the clean tracking with a short window (line fitted over ±0.6 s). Compared:
 * the difference of two positions about a second apart (what the rule did until 15 November 2026), and the fitted
 * line over ±0.6, ±1 (in use: proposals.SPEED_HALF_S) and ±1.5 s.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { playerSpeeds, SPEED_HALF_S } from "../../app/src/ai/proposals";
import { degrade, VIDEO_LIKE } from "./degrade";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/speed_eval.ts -- <cartella di metrica_matches.py> [partite=2,3] [semi=3] [lento=1.5]");
  process.exit(1);
}
const opt: Record<string, string> = {};
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  opt[k] = v;
}
const matches = (opt.partite ?? "2,3").split(",").map(Number);
const seeds = Number(opt.semi ?? 3);
const SLOW = Number(opt.lento ?? 1.5);

/** The measure of before: each track against its own position about 1 s earlier. */
function twoPoints(data: AnalysisData): (number | null)[] {
  const samples = data.samples;
  return samples.map((s, i) => {
    let j = i - 1;
    while (j >= 0 && s.t - samples[j].t < 0.9) j--;
    const prev = samples[j];
    if (!prev || s.t - prev.t > 1.5) return null;
    const before = new Map<number, [number, number]>();
    for (const o of prev.objs) if (o[7] && o[1] === 0) before.set(o[0], o[7]);
    const v: number[] = [];
    for (const o of s.objs) {
      const p = o[7] && o[1] === 0 ? before.get(o[0]) : undefined;
      if (p) v.push(Math.hypot(o[7]![0] - p[0], o[7]![1] - p[1]) / (s.t - prev.t));
    }
    return v.length >= 6 ? v.sort((a, b) => a - b)[v.length >> 1] : null;
  });
}

interface Row { n: number; abs: number; bias: number; slowTrue: number; slowHit: number; slowSaid: number; total: number }
const rows: Record<string, Row> = {};
for (const n of matches) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8")) as { second_half: number };
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  const clean = prepareAnalysis(structuredClone(raw), dump.second_half);
  const truth = playerSpeeds(clean, 0.6);
  for (let seed = 1; seed <= seeds; seed++) {
    const d = prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE }), dump.second_half);
    const variants: [string, () => (number | null)[]][] = [
      ["due posizioni a ~1 s (prima)", () => twoPoints(d)],
      ["retta ai minimi quadrati ±0,6 s", () => playerSpeeds(d, 0.6)],
      [`retta ai minimi quadrati ±${String(SPEED_HALF_S).replace(".", ",")} s (in uso)`, () => playerSpeeds(d)],
      ["retta ai minimi quadrati ±1,5 s", () => playerSpeeds(d, 1.5)],
      ["(riferimento) due posizioni, dati puliti", () => twoPoints(clean)],
    ];
    for (const [name, f] of variants) {
      const v = f();
      const r = (rows[name] ??= { n: 0, abs: 0, bias: 0, slowTrue: 0, slowHit: 0, slowSaid: 0, total: 0 });
      for (let i = 0; i < truth.length; i++) {
        if (truth[i] == null) continue;
        r.total++;
        if (v[i] == null) continue;
        r.n++;
        r.abs += Math.abs(v[i]! - truth[i]!);
        r.bias += v[i]! - truth[i]!;
        const a = truth[i]! < SLOW;
        const b = v[i]! < SLOW;
        if (a) r.slowTrue++;
        if (b) r.slowSaid++;
        if (a && b) r.slowHit++;
      }
    }
  }
}
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");
console.log(`Velocità mediana dei giocatori di movimento per campione · partite ${matches.join("+")} come da video (${seeds} semi) contro i dati puliti (retta ±0,6 s)`);
for (const [name, r] of Object.entries(rows)) {
  console.log(`  ${name.padEnd(44)} errore medio ${(r.abs / r.n).toFixed(2)} m/s · distorsione ${r.bias >= 0 ? "+" : ""}${(r.bias / r.n).toFixed(2)} · «lenti» (< ${SLOW} m/s): riconosciuti ${pct(r.slowHit, r.slowTrue)}, giusti ${pct(r.slowHit, r.slowSaid)} · misurabile ${pct(r.n, r.total)}`);
}
process.exit(0);
