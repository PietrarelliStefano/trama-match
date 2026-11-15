/** Sanity of the block labels against event context: passes per defensive action (PPDA-like), losses, long balls, per label. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, TagEvent } from "/home/user/matchmind/app/src/api/types";
import { prepareAnalysis } from "/home/user/matchmind/app/src/ai/ai";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";
import * as P from "./proposals_proto";
const dir = process.argv.slice(2).filter((a) => a !== "--")[0];
const acc: Record<string, { n: number; s: number; pass: number; def: number; lost: number; long: number; fwd: number }> = {};
for (const mode of ["pulito", "video"]) for (const n of [1, 2, 3]) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  const data = prepareAnalysis(mode === "pulito" ? structuredClone(raw) : degrade(raw, 101 + n, { ...VIDEO_LIKE }), dump.second_half);
  const all = P.propose({ data, map: dump.team_map, videoId: "v", names: { home: "H", away: "A" } }).filter((e: TagEvent) => e.moment === "possesso" && e.attack_phase !== "gioco_diretto");
  for (const e of all as TagEvent[]) {
    for (const key of [`${mode} · difesa: ${e.defense_phase}`, `${mode} · attacco: ${e.attack_phase}`]) {
      const r = (acc[key] ??= { n: 0, s: 0, pass: 0, def: 0, lost: 0, long: 0, fwd: 0 });
      r.n++;
      r.s += e.end - e.start;
      for (const ev of dump.events) {
        if (ev.t < e.start || ev.t > e.end) continue;
        if (ev.team === e.owner && ev.type === "PASS") { r.pass++; if (ev.x !== null && ev.end_x !== null && Math.hypot(ev.end_x - ev.x, ev.end_y - ev.y) >= 30) r.long++; }
        if (ev.team === e.owner && ev.type === "BALL LOST") r.lost++;
        if (ev.team !== e.owner && (ev.type === "CHALLENGE" || ev.type === "RECOVERY")) r.def++;
      }
    }
  }
}
for (const [k, r] of Object.entries(acc).sort()) console.log(`${k.padEnd(40)} n ${String(r.n).padStart(4)} · ${(r.s / 60).toFixed(0).padStart(3)} min · passaggi/azione difensiva ${(r.pass / Math.max(1, r.def)).toFixed(1).padStart(5)} · azioni difensive/min ${(r.def / (r.s / 60)).toFixed(1)} · palle perse/min ${(r.lost / (r.s / 60)).toFixed(1)} · passaggi ≥30 m ${(100 * r.long / Math.max(1, r.pass)).toFixed(0)}%`);
process.exit(0);
