import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData } from "/home/user/matchmind/app/src/api/types";
import { prepareAnalysis } from "/home/user/matchmind/app/src/ai/ai";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";
import * as P from "./proposals_proto";

const dir = process.argv.slice(2).filter((a) => a !== "--")[0];
function oldSpeed(data: AnalysisData): (number | null)[] {
  const samples = data.samples;
  const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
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
    return v.length >= 6 ? med(v) : null;
  });
}
const rows: Record<string, { n: number; abs: number; bias: number; agree: number; slowT: number; slowHit: number; slowSaid: number; cover: number; tot: number }> = {};
for (const n of [2, 3]) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  const clean = prepareAnalysis(structuredClone(raw), dump.second_half);
  P.PROTO.speed = "reg"; P.PROTO.halfS = 0.6;
  const truth = P.protoSpeed(clean); // clean, centred fit ±0.6 s: the reference
  for (let seed = 1; seed <= 3; seed++) {
    const d = prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE }), dump.second_half);
    const variants: [string, () => (number | null)[]][] = [
      ["attuale: differenza a ~1 s (per traccia)", () => oldSpeed(d)],
      ["retta ai minimi quadrati ±0,6 s", () => { P.PROTO.speed = "reg"; P.PROTO.halfS = 0.6; return P.protoSpeed(d); }],
      ["retta ai minimi quadrati ±1,0 s", () => { P.PROTO.speed = "reg"; P.PROTO.halfS = 1.0; return P.protoSpeed(d); }],
      ["retta ai minimi quadrati ±1,5 s", () => { P.PROTO.speed = "reg"; P.PROTO.halfS = 1.5; return P.protoSpeed(d); }],
      ["Theil–Sen (mediana delle pendenze) ±1,0 s", () => { P.PROTO.speed = "med"; P.PROTO.halfS = 1.0; return P.protoSpeed(d); }],
      ["(riferimento) attuale su dati puliti", () => oldSpeed(clean)],
    ];
    for (const [name, f] of variants) {
      const v = f();
      const r = (rows[name] ??= { n: 0, abs: 0, bias: 0, agree: 0, slowT: 0, slowHit: 0, slowSaid: 0, cover: 0, tot: 0 });
      for (let i = 0; i < truth.length; i++) {
        if (truth[i] == null) continue;
        r.tot++;
        if (v[i] == null) continue;
        r.cover++;
        r.n++;
        r.abs += Math.abs(v[i]! - truth[i]!);
        r.bias += v[i]! - truth[i]!;
        const a = truth[i]! < 1.5, b = v[i]! < 1.5;
        if (a === b) r.agree++;
        if (a) r.slowT++;
        if (b) r.slowSaid++;
        if (a && b) r.slowHit++;
      }
    }
  }
}
console.log("Velocità mediana dei giocatori di movimento per campione, partite 2+3 degradate (3 semi), contro i dati puliti (retta ±0,6 s)");
for (const [name, r] of Object.entries(rows)) console.log(`${name.padEnd(46)} errore medio ${(r.abs / r.n).toFixed(2)} m/s · distorsione ${(r.bias / r.n >= 0 ? "+" : "")}${(r.bias / r.n).toFixed(2)} · «lenti <1,5»: richiamo ${(100 * r.slowHit / r.slowT).toFixed(0)}% precisione ${(100 * r.slowHit / r.slowSaid).toFixed(0)}% · misurabile ${(100 * r.cover / r.tot).toFixed(0)}%`);
process.exit(0);
