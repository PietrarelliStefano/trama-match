import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData } from "/home/user/matchmind/app/src/api/types";
import { buildTopDown, prepareAnalysis } from "/home/user/matchmind/app/src/ai/ai";
import { plausible, possessions, propose, stoppages } from "/home/user/matchmind/app/src/ai/proposals";
import { teamMetrics, phaseAverages } from "/home/user/matchmind/app/src/ai/teamMetrics";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";
const dir = process.argv.slice(2).filter((a) => a !== "--")[0];
const n = 2;
const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
const time = (name: string, f: () => unknown) => { const t = performance.now(); f(); console.log(`${name.padEnd(46)} ${(performance.now() - t).toFixed(0)} ms`); };
const clean = prepareAnalysis(structuredClone(raw), dump.second_half);
const ctx = { data: clean, map: dump.team_map, videoId: "v", names: { home: "H", away: "A" } };
time("stoppages (prima volta)", () => stoppages(clean));
time("possessions", () => possessions(ctx));
time("propose", () => propose(ctx));
time("teamMetrics", () => teamMetrics(clean, dump.team_map, { secondHalf: dump.second_half }));
const ranges = Array.from({ length: 300 }, (_, i) => [i * 18, i * 18 + 10] as [number, number]);
time("phaseAverages con 300 intervalli", () => phaseAverages(clean, dump.team_map, "home", { secondHalf: dump.second_half, intervals: ranges }));
time("buildTopDown (0 stacchi)", () => buildTopDown(clean));
const cuts = structuredClone(clean);
cuts.samples.forEach((s, i) => { if (i % 50 === 0) s.cut = true; });
time(`buildTopDown (${Math.floor(cuts.samples.length / 50)} stacchi, come una regia TV)`, () => buildTopDown(cuts));

// plausible(): what it drops
let total = 0, kept = 0, trueDropped = 0, falseKept = 0, falseAll = 0;
for (const seed of [1, 2, 3]) {
  const d = prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE }), dump.second_half);
  const pts = d.samples.flatMap((s, i) => (s.ball?.[3] ? [{ t: s.t, x: s.ball[3][0], y: s.ball[3][1], i }] : []));
  const ok = new Set(plausible(pts).map((p) => p.i));
  for (const p of pts) {
    const c = clean.samples[p.i].ball?.[3];
    if (!c) continue; // dead ball made up by the simulator: no truth
    total++;
    const isTrue = Math.hypot(c[0] - p.x, c[1] - p.y) < 4;
    if (!isTrue) falseAll++;
    if (ok.has(p.i)) { kept++; if (!isTrue) falseKept++; } else if (isTrue) trueDropped++;
  }
}
console.log(`plausible() sui dati degradati (3 semi, palla a gioco vivo): ${total} campioni, falsi ${falseAll} · tolti ${total - kept}, di cui veri ${trueDropped} · falsi rimasti ${falseKept} su ${falseAll}`);
process.exit(0);
