import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, TagEvent, TeamSide } from "/home/user/matchmind/app/src/api/types";
import { prepareAnalysis } from "/home/user/matchmind/app/src/ai/ai";
import { propose } from "/home/user/matchmind/app/src/ai/proposals";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";
const dir = process.argv.slice(2).filter((a) => a !== "--")[0];
const buckets: Record<string, [number, number]> = {};
const match: Record<string, { found: number; right: number; real: number; caught: number }> = {};
for (const n of [2, 3]) for (const seed of [1, 2, 3]) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  const data = prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE }), dump.second_half);
  const all = propose({ data, map: dump.team_map, videoId: "v", names: { home: "H", away: "A" } });
  const at = (e: TagEvent) => e.at ?? e.start;
  for (const code of ["tiro", "cross", "ingresso_area"]) {
    const mine = all.filter((e) => e.code === code);
    const real: { t: number; team: TeamSide }[] = code === "tiro" ? dump.events.filter((e: any) => e.type === "SHOT") : code === "cross" ? dump.events.filter((e: any) => e.sub.includes("CROSS")) : [];
    if (!real.length) continue;
    for (const m of mine) {
      const ok = real.some((r) => r.team === m.owner && Math.abs(at(m) - r.t) <= 3);
      const s = m.ai_score ?? 0;
      const b = `${code} · punteggio ${s >= 0.9 ? "≥0,90" : s >= 0.75 ? "0,75–0,89" : s >= 0.6 ? "0,60–0,74" : "<0,60"}`;
      (buckets[b] ??= [0, 0])[0]++;
      if (ok) buckets[b][1]++;
    }
    if (code !== "tiro") continue;
    for (const [name, win, oneToOne] of [["±3 s, molti-a-molti (strumento attuale)", 3, false], ["±3 s, uno-a-uno", 3, true], ["±25 s, molti-a-molti (benchmarkEspn)", 25, false], ["±25 s, uno-a-uno", 25, true]] as [string, number, boolean][]) {
      const r = (match[name] ??= { found: 0, right: 0, real: 0, caught: 0 });
      r.found += mine.length; r.real += real.length;
      if (!oneToOne) {
        r.right += mine.filter((m) => real.some((x) => x.team === m.owner && Math.abs(at(m) - x.t) <= win)).length;
        r.caught += real.filter((x) => mine.some((m) => x.team === m.owner && Math.abs(at(m) - x.t) <= win)).length;
      } else {
        const used = new Set<number>();
        for (const m of mine) {
          let best = -1;
          real.forEach((x, j) => { if (used.has(j) || x.team !== m.owner || Math.abs(at(m) - x.t) > win) return; if (best < 0 || Math.abs(at(m) - x.t) < Math.abs(at(m) - real[best].t)) best = j; });
          if (best >= 0) { used.add(best); r.right++; r.caught++; }
        }
      }
    }
  }
}
for (const [k, v] of Object.entries(buckets).sort()) console.log(`${k.padEnd(34)} ${String(v[0]).padStart(4)} proposte, giuste ${Math.round((100 * v[1]) / v[0])}%`);
for (const [k, r] of Object.entries(match)) console.log(`tiri · ${k.padEnd(42)} precisione ${Math.round((100 * r.right) / r.found)}% · richiamo ${Math.round((100 * r.caught) / r.real)}%`);
process.exit(0);
