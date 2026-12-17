/**
 * The moment proposals of a whole match under given rules: possessions by zone of the ball and transitions, with
 * counts and minutes, and how long it takes.
 *
 *   cd app && npx vite-node ../scripts/eval/phases.ts -- <analisi.json.gz> <inizio 2° tempo s> [0=away,1=home[,home=left]] [regola=valore ...]
 *
 * Rules are the names of `app/src/ai/rules.ts`, e.g. `buildUpEndM=30 finalThirdStartM=65`. Without any: the defaults.
 * Uses the app's own code (proposals.ts, rules.ts): what it prints is what the analyst gets.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo } from "../../app/src/api/types";
import { alignHalves, dropBadPositions } from "../../app/src/ai/ai";
import { propose } from "../../app/src/ai/proposals";
import { mergeRules, phaseSummary } from "../../app/src/ai/rules";

const args = process.argv.slice(2).filter((a) => a !== "--");
const [file, secondHalf, mapArg = "0=away,1=home", ...rest] = args;
if (!file || !secondHalf) {
  console.error("Uso: npx vite-node ../scripts/eval/phases.ts -- <analisi.json.gz> <inizio 2° tempo s> [0=away,1=home] [regola=valore ...]");
  process.exit(1);
}
const raw = JSON.parse(gunzipSync(readFileSync(file)).toString()) as AnalysisData;
dropBadPositions(raw);
const data = alignHalves(raw, Number(secondHalf));
const map: Record<string, string> = {};
for (const part of mapArg.split(",")) {
  const [k, v] = part.split("=");
  if (k === "home") map.home_attacks = v;
  else map[k] = v;
}
const given: Record<string, number | boolean> = {};
for (const kv of rest) {
  const [k, v] = kv.split("=");
  given[k] = v === "true" ? true : v === "false" ? false : Number(v);
}
const rules = mergeRules(given);
const started = Date.now();
const tags = propose({ data, map: map as unknown as AnalysisInfo["team_map"], videoId: "v", names: { home: "CASA", away: "OSPITI" }, rules });
const ms = Date.now() - started;
const s = phaseSummary(tags);
const line = (title: string, rows: Record<string, { n: number; seconds: number }>) =>
  console.log(`${title.padEnd(14)}` + Object.entries(rows).sort().map(([k, v]) => `${k} ${v.n} (${Math.round(v.seconds / 60)} min)`).join(" · "));
console.log(`Regole: ${Object.entries(rules).filter(([k, v]) => v !== mergeRules()[k as keyof typeof rules]).map(([k, v]) => `${k}=${v}`).join(" ") || "predefinite"}`);
console.log(`Proposte di momenti: ${s.total} in ${(ms / 1000).toFixed(1)} s`);
// Zona bassa / media / alta for the team on the ball = blocco alto / medio / basso for the other (the rule of opposites).
line("Zona palla", s.zones);
console.log(`Transizioni   ${s.transitions} (${Math.round(s.transitionSeconds / 60)} min)`);
process.exit(0);
