/**
 * Kicks read on the ball's path (proposals.passes) against Metrica's events (passes, lost balls, shots, balls out),
 * with the tracking as it is and made to look like a video (degrade.ts, three degradations).
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && NODE_OPTIONS=--max-old-space-size=6000 npx vite-node ../scripts/eval/pass_eval.ts -- /tmp/metrica [partite=2,3] [tol=1]
 *
 * A kick is found when one of the same team is read within `tol` seconds of it (one to one). Match 1 is for tuning
 * (the thresholds are constants of proposals.ts), 2 and 3 for checking.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, TeamSide } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { passes } from "../../app/src/ai/proposals";
import { degrade, VIDEO_LIKE } from "./degrade";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/pass_eval.ts -- <cartella di metrica_matches.py> [partite=2,3] [tol=1]");
  process.exit(1);
}
const opt: Record<string, number> = { tol: 1 };
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  if (k !== "partite") opt[k] = Number(v);
}
const matches = (args.find((a) => a.startsWith("partite="))?.split("=")[1] ?? "2,3").split(",").map(Number);

const acc: Record<string, { real: number; caught: number; found: number; right: number; cmpN: number; cmpOk: number; long: number; longCaught: number; short: number; shortCaught: number }> = {};
for (const n of matches) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  const real = dump.events.filter((e: any) => ["PASS", "BALL LOST", "SHOT", "BALL OUT"].includes(e.type) && e.x !== null && e.end > e.t).map((e: any) => ({ t: e.t, side: e.team as TeamSide, complete: e.type === "PASS", len: e.end_x !== null ? Math.hypot(e.end_x - e.x, e.end_y - e.y) : 0 }));
  for (const mode of ["pulito", "video"]) {
    const datas = mode === "pulito" ? [prepareAnalysis(structuredClone(raw), dump.second_half)] : [1, 2, 3].map((s) => prepareAnalysis(degrade(raw, s * 101 + n, { ...VIDEO_LIKE, deadBall: false }), dump.second_half));
    for (const d of datas) {
      const ks = passes({ data: d, map: dump.team_map, videoId: "v", names: { home: "CASA", away: "OSPITI" } });
      const r = (acc[mode] ??= { real: 0, caught: 0, found: 0, right: 0, cmpN: 0, cmpOk: 0, long: 0, longCaught: 0, short: 0, shortCaught: 0 });
      r.real += real.length; r.found += ks.length;
      const used = new Set<number>();
      let p = 0;
      for (const e of real) {
        while (p < ks.length && ks[p].t < e.t - opt.tol) p++;
        let best = -1;
        for (let q = p; q < ks.length && ks[q].t <= e.t + opt.tol; q++) if (!used.has(q) && ks[q].side === e.side && (best < 0 || Math.abs(ks[q].t - e.t) < Math.abs(ks[best].t - e.t))) best = q;
        const isLong = e.len >= 15;
        if (isLong) r.long++; else r.short++;
        if (best < 0) continue;
        used.add(best);
        r.caught++; r.right++;
        if (isLong) r.longCaught++; else r.shortCaught++;
        if (ks[best].complete !== null) { r.cmpN++; if (ks[best].complete === e.complete) r.cmpOk++; }
      }
    }
  }
}
const pct = (a: number, b: number) => `${Math.round((100 * a) / b)}%`;
for (const [mode, r] of Object.entries(acc)) console.log(`${mode.padEnd(7)} calci veri (passaggi, palle perse, tiri) ${r.real} · trovati ${pct(r.caught, r.real)} (corti <15 m ${pct(r.shortCaught, r.short)}, da 15 m in su ${pct(r.longCaught, r.long)}) · precisione ${pct(r.right, r.found)} · riuscito/sbagliato letto giusto ${pct(r.cmpOk, r.cmpN)} (su ${pct(r.cmpN, r.caught)} dei trovati)`);
process.exit(0);
