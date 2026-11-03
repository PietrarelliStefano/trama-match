/**
 * Measures the AI proposals of a whole match against ESPN (the reference from espn_reference.py).
 *
 *   cd app && npx vite-node ../scripts/eval/proposals.ts -- <analisi.json.gz> <riferimento.json> <inizio 2° tempo s> [mappa] [dettagli]
 *
 * - analisi.json.gz: <progetto>/cache/analysis/<video>.json.gz of a whole-match video (part ALTRO);
 * - inizio 2° tempo: the video's second_half (Gara), in seconds;
 * - mappa: jersey clusters → teams as in the project's analysis.team_map, e.g. "0=away,1=home" (default);
 *   add ",home=left" if the analyst confirmed that home attacks left in the 1st half;
 * - dettagli: "v" lists every real shot (OK / --) and every proposed one (OK / FALSO).
 *
 * Prints: attack directions, proposals per type with average length, durations, minutes covered,
 * shots against ESPN (±25 s, same team), stoppages caught, shots falling inside a stoppage.
 * Uses the app's own code (proposals.ts, ai.ts): what it prints is what the analyst gets.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo } from "../../app/src/api/types";
import { alignHalves, attackDirection, dropBadPositions } from "../../app/src/ai/ai";
import { propose, stoppages } from "../../app/src/ai/proposals";

const args = process.argv.slice(2).filter((a) => a !== "--");
const [file, refFile, secondHalfArg, mapArg = "0=away,1=home", detail = ""] = args;
if (!file || !refFile || !secondHalfArg) {
  console.error("Uso: npx vite-node ../scripts/eval/proposals.ts -- <analisi.json.gz> <riferimento.json> <inizio 2° tempo s> [0=away,1=home[,home=left]] [v]");
  process.exit(1);
}

const raw = JSON.parse(gunzipSync(readFileSync(file)).toString()) as AnalysisData;
dropBadPositions(raw);
const data = alignHalves(raw, Number(secondHalfArg));
const map: Record<string, string> = {};
for (const part of mapArg.split(",")) {
  const [k, v] = part.split("=");
  if (k === "home") map.home_attacks = v;
  else map[k] = v;
}
const teamMap = map as unknown as AnalysisInfo["team_map"];
const ref: { kind: string; side: string; t: number; text: string }[] = JSON.parse(readFileSync(refFile, "utf8"));

console.log("Direzione d'attacco (1° tempo): casa", attackDirection(data, teamMap, "home"), "· ospiti", attackDirection(data, teamMap, "away"));
const all = propose({ data, map: teamMap, videoId: "v", names: { home: "CASA", away: "OSPITI" } });

// Proposals per type.
const byType = new Map<string, number[]>();
for (const e of all) {
  const key = e.kind === "event" ? `evento:${e.code}:${e.owner}` : `${e.moment}:${e.attack_phase}/${e.defense_phase}`;
  byType.set(key, [...(byType.get(key) ?? []), e.end - e.start]);
}
console.log(`\nProposte: ${all.length}`);
for (const [k, v] of [...byType].sort()) console.log(`  ${k.padEnd(50)} ${String(v.length).padStart(4)}   media ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)} s`);

// Durations and coverage of the tactical clips.
const q = (v: number[], p: number) => v[Math.min(v.length - 1, Math.floor(v.length * p))]?.toFixed(1) ?? "–";
for (const m of ["possesso", "transizione"]) {
  const d = all.filter((e) => e.moment === m).map((e) => e.end - e.start).sort((a, b) => a - b);
  console.log(`Durata ${m.padEnd(12)} p10 ${q(d, 0.1)} · mediana ${q(d, 0.5)} · p90 ${q(d, 0.9)} s · sotto 8 s: ${d.filter((x) => x < 8).length}`);
}
const covered = all.filter((e) => e.kind === "moment").reduce((s, e) => s + e.end - e.start, 0);
console.log(`Clip tattiche: ${Math.round(covered / 60)} minuti (palla in gioco reale in Serie A: circa 55)`);

// Shots against ESPN.
const W = 25;
const real = ref.filter((r) => ["gol", "tiro_porta", "tiro_fuori", "tiro_respinto"].includes(r.kind));
const mine = all.filter((e) => e.code === "tiro");
const same = (m: (typeof mine)[number], r: (typeof real)[number]) => m.owner === r.side && Math.abs((m.at ?? m.start) - r.t) <= W;
const right = mine.filter((m) => real.some((r) => same(m, r)));
const caught = real.filter((r) => mine.some((m) => same(m, r)));
console.log(`\nTiri ESPN ${real.length} · proposti ${mine.length} · giusti ${right.length} (${mine.length ? Math.round((100 * right.length) / mine.length) : 0}%) · trovati ${caught.length} (${real.length ? Math.round((100 * caught.length) / real.length) : 0}%)`);

// Stoppages against ESPN's commentary.
const pauses = stoppages(data);
const stops = ref.filter((r) => r.kind.startsWith("stop:"));
const hit = stops.filter((s) => pauses.some(([a, b]) => b >= s.t - 15 && a <= s.t + 45));
const shotsInPause = real.filter((s) => pauses.some(([a, b]) => s.t - 2 >= a && s.t - 2 <= b));
const paused = pauses.reduce((s, [a, b]) => s + b - a, 0);
console.log(`Gioco fermo: ${pauses.length} pause, ${Math.round(paused / 60)} minuti · interruzioni ESPN prese ${hit.length}/${stops.length} · tiri ESPN dentro una pausa ${shotsInPause.length}/${real.length}`);

if (detail === "v") {
  console.log("");
  for (const r of real) console.log(`  vero  ${r.side.padEnd(4)} ${r.t.toFixed(1).padStart(7)} ${r.kind.padEnd(13)} ${caught.includes(r) ? "OK" : "--"}`);
  for (const m of mine) console.log(`  prop  ${m.owner.padEnd(4)} ${(m.at ?? m.start).toFixed(1).padStart(7)} ${right.includes(m) ? "OK   " : "FALSO"} ${m.ai_reason}`);
}
