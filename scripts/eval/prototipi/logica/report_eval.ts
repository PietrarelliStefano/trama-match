/** Report computations (zones.ts, formations.ts, setPieces via patterns) on Metrica: accuracy against events, robustness, time, memory. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "/home/user/matchmind/app/src/api/types";
import { attackDirection, prepareAnalysis, sideOf } from "/home/user/matchmind/app/src/ai/ai";
import { plausible, possessions } from "/home/user/matchmind/app/src/ai/proposals";
import { assignRoles, clipFeaturesOf } from "/home/user/matchmind/app/src/ai/patterns";
import { layoutLineup } from "/home/user/matchmind/app/src/analysis/lineupLayout";
import { computeReport, type LoadedMatch } from "/home/user/matchmind/app/src/report/compute";
import { anonymousSheet, matchShapes } from "/home/user/matchmind/app/src/report/formations";
import { BUILD_GRID, BOX_GRID, firstPassEnd, frame, grid, BOX_X } from "/home/user/matchmind/app/src/report/zones";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";

const dir = process.argv.slice(2).filter((a) => a !== "--")[0];
const tagsAll = JSON.parse(readFileSync("/tmp/claude-0/logic/patterns_tags.json", "utf8")) as Record<string, TagEvent[]>;
const mem = () => Math.round(process.memoryUsage().heapUsed / 1e6);
const gc = () => (globalThis as any).gc?.();
const PLAY = new Set(["campo_largo", "campo_medio"]);
interface Ev { t: number; end: number; team: TeamSide; type: string; sub: string; x: number | null; y: number | null; end_x: number | null; end_y: number | null }

gc();
const m0 = mem();
const loaded: { n: number; dump: { second_half: number; team_map: AnalysisInfo["team_map"]; events: Ev[] }; raw: AnalysisData; clean: AnalysisData }[] = [];
for (const n of [1, 2, 3]) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  {
    const sum = new Map<number, { team: number; x: number; n: number }>();
    for (const s of raw.samples) { if (s.t >= dump.second_half) break; for (const o of s.objs) { if (!o[7]) continue; const a = sum.get(o[0]) ?? { team: o[2], x: 0, n: 0 }; a.x += o[7][0]; a.n++; sum.set(o[0], a); } }
    if (!raw.samples.some((s) => s.objs.some((o) => o[1] === 1)) && process.env.NOKEEPERS !== "1") {
      const ks = new Set<number>();
      for (const team of [0, 1]) { const list = [...sum].filter(([, a]) => a.team === team && a.n > 1000).map(([id, a]) => ({ id, x: a.x / a.n })); const mean = list.reduce((s, a) => s + a.x, 0) / list.length; const side = mean < 52.5 ? 1 : -1; list.sort((a, b) => side * (a.x - b.x)); if (list[0]) ks.add(list[0].id); }
      for (const s of raw.samples) for (const o of s.objs) if (ks.has(o[0])) o[1] = 1;
      console.log(`   (portieri segnati per la partita ${n}: ${[...ks].join(", ")})`);
    }
  }
  gc();
  const m1 = mem();
  const clean = prepareAnalysis(raw, dump.second_half);
  gc();
  console.log(`memoria: partita ${n} letta ${m1 - m0 - loaded.length * 0} MB cumulati, dopo prepareAnalysis ${mem() - m0} MB`);
  loaded.push({ n, dump, raw, clean });
}
const cell = (p: { x: number; y: number }, g: { xs: number[]; ys: number[] }) => { const G = grid([p], g); for (let r = 0; r < G.counts.length; r++) for (let c = 0; c < G.counts[r].length; c++) if (G.counts[r][c]) return `${r}:${c}`; return "fuori"; };
const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

for (const mode of ["pulito", "video"]) {
  const errs: number[] = []; let same = 0, none = 0, tot = 0;
  const cErr: number[] = []; let cSame = 0, cTot = 0, cAtStart = 0;
  for (const { n, dump, raw } of loaded) {
    const data = mode === "pulito" ? prepareAnalysis(structuredClone(raw), dump.second_half) : prepareAnalysis(degrade(raw, 101 + n, { ...VIDEO_LIKE }), dump.second_half);
    const a = { videoId: `metrica${n}`, data, map: dump.team_map };
    const ball = plausible(data.samples.flatMap((s) => (s.ball?.[3] && PLAY.has(s.shot) ? [{ t: s.t, x: s.ball[3][0], y: s.ball[3][1] }] : [])));
    const dirs = { home: attackDirection(data, a.map, "home"), away: attackDirection(data, a.map, "away") };
    const v = { a, ball, dir: dirs, ctx: { data, map: a.map, videoId: a.videoId, names: { home: "", away: "" } }, poss: null, aiEvents: null } as any;
    const aligned = (e: Ev) => { const turn = e.t >= dump.second_half; const f = (x: number | null, w: number) => (x === null ? null : turn ? w - x : x); return { x: f(e.x, 105), y: f(e.y, 68), ex: f(e.end_x, 105), ey: f(e.end_y, 68) }; };
    // 1. first pass of the build-ups
    for (const tag of tagsAll[`metrica${n}`].filter((t) => t.attack_phase === "costruzione_bassa")) {
      const first = dump.events.find((e) => e.t >= tag.start && e.t <= tag.start + 6 && e.team === tag.owner && (e.type === "PASS" || e.type === "BALL LOST") && e.end_x !== null && e.x !== null);
      if (!first) continue;
      const al = aligned(first);
      const truth = frame({ x: al.ex!, y: al.ey! }, dirs[tag.owner]);
      tot++;
      const got = firstPassEnd(v, tag.start, tag.owner);
      if (!got) { none++; continue; }
      errs.push(Math.hypot(got.x - truth.x, got.y - truth.y));
      if (cell(got, BUILD_GRID) === cell(truth, BUILD_GRID)) same++;
    }
    // 2. where crosses arrive (crossOf of zones.ts, copied: it is not exported)
    const lower = (t: number) => { let lo = 0, hi = ball.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ball[m].t < t) lo = m + 1; else hi = m; } return lo; };
    const ballAt = (t: number, side: TeamSide, within = 1) => { const i = lower(t); let best: any = null; for (const k of [i - 1, i]) { const b = ball[k]; if (b && Math.abs(b.t - t) <= within && (!best || Math.abs(b.t - t) < Math.abs(best.t - t))) best = b; } return best ? frame(best, dirs[side]) : null; };
    const crossOf = (at: number, side: TeamSide) => { const from = ballAt(at, side, 1); if (!from) return null; const i0 = lower(at + 0.2); for (let i = i0; i < ball.length && ball[i].t <= at + 2.5; i++) { const p = frame(ball[i], dirs[side]); if (p.x >= BOX_X - 2) return { from, to: p, first: i === i0 }; } return { from, to: ballAt(at + 1.2, side, 0.5), first: false }; };
    for (const e of dump.events.filter((x) => x.sub.includes("CROSS") && x.x !== null && x.end_x !== null && ["PASS", "BALL LOST", "BALL OUT"].includes(x.type))) {
      const al = aligned(e);
      const truth = frame({ x: al.ex!, y: al.ey! }, dirs[e.team]);
      const c = crossOf(e.t, e.team);
      if (!c || !c.to) continue;
      cTot++;
      cErr.push(Math.hypot(c.to.x - truth.x, c.to.y - truth.y));
      if (cell(c.to, BOX_GRID) === cell(truth, BOX_GRID)) cSame++;
      if (Math.hypot(c.to.x - c.from.x, c.to.y - c.from.y) < 6) cAtStart++;
    }
  }
  errs.sort((a, b) => a - b);
  cErr.sort((a, b) => a - b);
  console.log(`\n[${mode}] zones.firstPassEnd contro la fine vera del primo passaggio (${tot} costruzioni): errore mediano ${errs[errs.length >> 1].toFixed(1)} m, 75° pct ${errs[Math.floor(errs.length * 0.75)].toFixed(1)} m · stessa cella della mappa ${Math.round((100 * same) / tot)}% · nessun risultato ${Math.round((100 * none) / tot)}%`);
  console.log(`[${mode}] zones.crossOf, arrivo del cross contro la fine vera (${cTot} cross veri): errore mediano ${cErr[cErr.length >> 1].toFixed(1)} m · stessa cella ${Math.round((100 * cSame) / cTot)}% · «arrivo» a meno di 6 m dalla partenza ${Math.round((100 * cAtStart) / cTot)}%`);
}

// 3. shapes: formation strings and role purity
for (const mode of ["pulito", "video"]) {
  console.log(`\n[${mode}] formations.matchShapes (foglio anonimo 4-4-2): modulo letto FP / FNP per partita e squadra; purezza dei ruoli = quota dei campioni in cui il posto è occupato dal giocatore vero che lo occupa più spesso`);
  for (const { n, dump, raw } of loaded) {
    const data = mode === "pulito" ? prepareAnalysis(structuredClone(raw), dump.second_half) : prepareAnalysis(degrade(raw, 101 + n, { ...VIDEO_LIKE }), dump.second_half);
    // real identities: in the degraded data ids change, so purity is computed on the clean ids of the same sample index (same order is not kept): only on clean
    for (const side of ["home", "away"] as TeamSide[]) {
      const t0 = Date.now();
      const sh = matchShapes(anonymousSheet(side), [{ videoId: "v", data, map: dump.team_map }], [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: dump.second_half }] as any);
      const ms = Date.now() - t0;
      const st = sh.stretches[0];
      let purity = "";
      if (mode === "pulito") {
        const dirs = { home: attackDirection(data, dump.team_map, "home"), away: attackDirection(data, dump.team_map, "away") };
        const poss = possessions({ data, map: dump.team_map, videoId: "v", names: { home: "", away: "" } });
        const players = anonymousSheet(side).players.map((p, k) => ({ id: `${side}-${k}`, team: side, number: p.number, name: p.name, role: p.role, starter: p.starter, position: k, pos: p.pos })) as any;
        const lu = layoutLineup(players, "4-4-2", true);
        const tplV = lu.spots.slice(1).map((s) => ({ x: s.y, y: Math.min(0.95, (s.x / 0.5) * 0.92 + 0.02) }));
        const tpl = tplV.map((p) => [p.y * 45 + 5, p.x * 68] as [number, number]);
        const parts: string[] = [];
        for (const phase of [1, -1]) {
          const sets: { pts: [number, number][]; ids: number[] }[] = [];
          let last = -Infinity, k = 0;
          for (const s of data.samples) {
            if (s.t >= dump.second_half) break; // one half: the same eleven
            if (!PLAY.has(s.shot) || s.t - last < 0.8) continue;
            while (k < poss.length && poss[k].end < s.t) k++;
            const p = poss[k];
            if (!p || s.t < p.start || (p.side === side ? 1 : -1) !== phase) continue;
            const pts: [number, number][] = []; const ids: number[] = [];
            for (const o of s.objs) { if (!o[7] || sideOf(o, dump.team_map) !== side || o[1] !== 0) continue; const f = frame({ x: o[7][0], y: o[7][1] }, dirs[side]); pts.push([f.x, f.y]); ids.push(o[0]); }
            if (pts.length < 8) continue;
            last = s.t; sets.push({ pts, ids });
          }
          const centre = (pts: [number, number][]): [number, number] => [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
          let roles = tpl.map((p) => [...p] as [number, number]); const rc = centre(roles); roles = roles.map((p) => [p[0] - rc[0], p[1] - rc[1]]);
          let counts: Map<number, number>[] = [];
          for (let pass = 0; pass < 3; pass++) {
            const sums = roles.map(() => [0, 0, 0]); counts = roles.map(() => new Map());
            for (const set of sets) { const c = centre(set.pts); const cen = set.pts.map((p) => [p[0] - c[0], p[1] - c[1]] as [number, number]); const pick = assignRoles(cen, roles); pick.forEach((idx, role) => { if (idx < 0) return; sums[role][0] += cen[idx][0]; sums[role][1] += cen[idx][1]; sums[role][2]++; counts[role].set(set.ids[idx], (counts[role].get(set.ids[idx]) ?? 0) + 1); }); }
            roles = sums.map((s, j) => (s[2] ? [s[0] / s[2], s[1] / s[2]] : roles[j]));
          }
          const pur = counts.map((c) => { const v = [...c.values()]; const t = v.reduce((a, b) => a + b, 0); return t ? Math.max(...v) / t : 0; });
          // distinct real players as the top of a role
          const tops = new Set(counts.map((c) => [...c].sort((a, b) => b[1] - a[1])[0]?.[0]));
          parts.push(`${phase === 1 ? "FP" : "FNP"} purezza media ${(100 * pur.reduce((a, b) => a + b, 0) / pur.length).toFixed(0)}% (min ${(100 * Math.min(...pur)).toFixed(0)}%), ${tops.size} giocatori veri distinti sui 10 posti`);
        }
        purity = " · 1° tempo: " + parts.join("; ");
      }
      console.log(`   partita ${n} ${side.padEnd(4)}: FP ${st.fp?.formation ?? "–"} (${st.fp?.seconds ?? 0} s) / FNP ${st.fnp?.formation ?? "–"} (${st.fnp?.seconds ?? 0} s) · ${ms} ms${purity}`);
    }
  }
}

// 4. set pieces: box counts clean vs degraded (track ids renewed)
{
  const rows: Record<string, { n: number; d: number; b: number; nullD: number; markC: number; markD: number; markSame: number; zoneSame: number; zoneN: number; firstSame: number; firstN: number }> = {};
  for (const { n, dump, raw } of loaded) {
    const tags = tagsAll[`metrica${n}`].filter((t) => t.moment === "palla_inattiva" && t.attack_phase === "corner");
    const src = (data: AnalysisData) => [{ id: `metrica${n}`, matchId: `metrica${n}`, data, map: dump.team_map, team: "home" as TeamSide, tags }];
    const A = new Map([...clipFeaturesOf(src(prepareAnalysis(structuredClone(raw), dump.second_half))).values()].flat().map((c) => [c.id, c.setPlay!]));
    for (const seed of [1, 2, 3]) {
      const B = new Map([...clipFeaturesOf(src(prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE }), dump.second_half))).values()].flat().map((c) => [c.id, c.setPlay!]));
      for (const [id, a] of A) {
        const b = B.get(id);
        if (!b) continue;
        for (const key of ["attBox", "defBox", "attEdge", "defEdge"] as const) {
          const r = (rows[key] ??= { n: 0, d: 0, b: 0, nullD: 0, markC: 0, markD: 0, markSame: 0, zoneSame: 0, zoneN: 0, firstSame: 0, firstN: 0 });
          if (a[key] === null) continue;
          if (b[key] === null) { r.nullD++; continue; }
          r.n++; r.d += Math.abs(b[key]! - a[key]!); r.b += b[key]! - a[key]!;
        }
        const r = (rows.altro ??= { n: 0, d: 0, b: 0, nullD: 0, markC: 0, markD: 0, markSame: 0, zoneSame: 0, zoneN: 0, firstSame: 0, firstN: 0 });
        r.n++;
        if (a.marking) r.markC++;
        if (b.marking) r.markD++;
        if (a.marking && b.marking && a.marking === b.marking) r.markSame++;
        if (a.zone) { r.zoneN++; if (a.zone === b.zone) r.zoneSame++; }
        if (a.firstContact) { r.firstN++; if (a.firstContact === b.firstContact) r.firstSame++; }
      }
    }
  }
  console.log(`\nPalle inattive (26 corner × 3 degradazioni con tracce spezzate, contro la lettura sui dati puliti):`);
  for (const key of ["attBox", "defBox", "attEdge", "defEdge"]) { const r = rows[key]; console.log(`   ${key.padEnd(8)} differenza media ${(r.d / r.n).toFixed(2)} giocatori, distorsione ${(r.b / r.n >= 0 ? "+" : "")}${(r.b / r.n).toFixed(2)} · non letto ${r.nullD}`); }
  const r = rows.altro;
  console.log(`   marcatura letta: pulito ${r.markC}/${r.n}, degradato ${r.markD}/${r.n}, uguale ${r.markSame} · zona di battuta uguale ${r.zoneSame}/${r.zoneN} · primo contatto uguale ${r.firstSame}/${r.firstN}`);
}

// 5. time and memory of the whole report on 3 matches (AI path: no confirmed tags)
{
  const matches: LoadedMatch[] = loaded.map(({ n, dump, clean }) => ({ id: `m${n}`, side: "home", events: tagsAll[`metrica${n}`].map((t) => ({ ...t, video_id: "v", status: "confirmed" })) as TagEvent[], analyses: [{ videoId: "v", data: clean, map: dump.team_map, secondHalf: dump.second_half }], videos: [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: dump.second_half }] as any, sheet: null }));
  gc();
  const before = mem();
  const t0 = Date.now();
  const out = computeReport(matches);
  console.log(`\ncomputeReport su 3 partite: ${Date.now() - t0} ms · memoria prima ${before} MB (3 analisi pronte), picco dopo ${mem()} MB · zone: costruzioni ${out.zones.team.buildUp.items.length}, ingressi ${out.zones.team.entries.items.length}, cross ${out.zones.team.crosses.items.length}, recuperi alti ${out.zones.team.recoveries.items.length}, progressioni ${out.zones.team.progression.items.length}`);
}
process.exit(0);
