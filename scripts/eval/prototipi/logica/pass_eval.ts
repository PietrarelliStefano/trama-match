/** Kick / pass detection from changes of the ball's velocity at a player's feet, against Metrica's events. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TeamSide } from "/home/user/matchmind/app/src/api/types";
import { prepareAnalysis, sideOf } from "/home/user/matchmind/app/src/ai/ai";
import { plausible } from "/home/user/matchmind/app/src/ai/proposals";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";
const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
const opt: Record<string, number> = { vOut: 8, ratio: 0.6, near: 2.5, slow: 6, tol: 1 };
for (const kv of args.slice(1)) { const [k, v] = kv.split("="); opt[k] = Number(v); }
const matches = (args.find((a) => a.startsWith("partite="))?.split("=")[1] ?? "2,3").split(",").map(Number);

interface Kick { t: number; side: TeamSide; complete: boolean | null; len: number }
function kicks(data: AnalysisData, map: AnalysisInfo["team_map"]): Kick[] {
  const pts = plausible(data.samples.flatMap((s) => {
    const b = s.ball?.[3];
    if (!b) return [];
    let near = Infinity; let side: TeamSide | null = null;
    for (const o of s.objs) { if (!o[7]) continue; const sd = sideOf(o, map); if (!sd) continue; const d = Math.hypot(o[7][0] - b[0], o[7][1] - b[1]); if (d < near) { near = d; side = sd; } }
    return [{ t: s.t, x: b[0], y: b[1], near, side }];
  }));
  const out: Kick[] = [];
  const vel = (i: number) => { const a = pts[i], b = pts[i + 1]; if (!b || b.t - a.t > 0.5) return null; const dt = b.t - a.t; return [(b.x - a.x) / dt, (b.y - a.y) / dt] as [number, number]; };
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i];
    const vo = vel(i);
    if (!vo || !p.side || p.near > opt.near) continue;
    const so = Math.hypot(vo[0], vo[1]);
    if (so < opt.vOut) continue;
    const vi = i > 0 && p.t - pts[i - 1].t <= 0.5 ? vel(i - 1) : null;
    if (vi) {
      const si = Math.hypot(vi[0], vi[1]);
      const cos = si > 0 ? (vi[0] * vo[0] + vi[1] * vo[1]) / (si * so) : 1;
      if (!(si <= opt.ratio * so || cos < 0.7)) continue; // already flying the same way: not a new kick
    }
    // reception: the ball slows down or turns near a player, or is lost from sight
    let complete: boolean | null = null;
    let j = i + 1;
    for (; j < pts.length - 1 && pts[j].t - p.t <= 6; j++) {
      const v = vel(j);
      if (!v) break;
      const s = Math.hypot(v[0], v[1]);
      const vp = vel(j - 1);
      const cos = vp && s > 0 ? (vp[0] * v[0] + vp[1] * v[1]) / (Math.hypot(vp[0], vp[1]) * s || 1) : 1;
      if (pts[j].near <= opt.near && pts[j].side && (s < opt.slow || cos < 0.7)) { complete = pts[j].side === p.side; break; }
    }
    const last = out[out.length - 1];
    if (last && p.t - last.t < 0.45 && last.side === p.side) continue;
    out.push({ t: p.t, side: p.side, complete, len: Math.hypot(pts[j]?.x - p.x, pts[j]?.y - p.y) });
  }
  return out;
}
const acc: Record<string, { real: number; caught: number; found: number; right: number; cmpN: number; cmpOk: number; long: number; longCaught: number; short: number; shortCaught: number }> = {};
for (const n of matches) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  const real = dump.events.filter((e: any) => ["PASS", "BALL LOST", "SHOT", "BALL OUT"].includes(e.type) && e.x !== null && e.end > e.t).map((e: any) => ({ t: e.t, side: e.team as TeamSide, complete: e.type === "PASS", len: e.end_x !== null ? Math.hypot(e.end_x - e.x, e.end_y - e.y) : 0 }));
  for (const mode of ["pulito", "video"]) {
    const datas = mode === "pulito" ? [prepareAnalysis(structuredClone(raw), dump.second_half)] : [1, 2, 3].map((s) => prepareAnalysis(degrade(raw, s * 101 + n, { ...VIDEO_LIKE, deadBall: false }), dump.second_half));
    for (const d of datas) {
      const ks = kicks(d, dump.team_map);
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
