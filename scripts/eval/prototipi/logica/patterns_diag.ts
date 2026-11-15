/** Diagnostics of the «costanti» (patterns.ts): cluster quality, null test, circularity with the outcome, resampling stability. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, TagEvent } from "/home/user/matchmind/app/src/api/types";
import { prepareAnalysis } from "/home/user/matchmind/app/src/ai/ai";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";
import { clipDistance, cluster, clusterThreshold, evaluate, extractClips, fitRoles, mergeRanking, type ClipFeatures, type RankingSettings, type RankingSource } from "/home/user/matchmind/app/src/ai/patterns";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
const mode = args[1] ?? "pulito";
const tags = JSON.parse(readFileSync("/tmp/claude-0/logic/patterns_tags.json", "utf8")) as Record<string, TagEvent[]>;
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const shuffle = <T>(a: T[]): T[] => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

const sources: RankingSource[] = [1, 2, 3].map((n) => {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  const data = prepareAnalysis(mode === "video" ? degrade(raw, 101 + n, { ...VIDEO_LIKE }) : raw, dump.second_half);
  return { id: `metrica${n}`, matchId: `metrica${n}`, data, map: dump.team_map, team: "home", tags: tags[`metrica${n}`] };
});
const t0 = Date.now();
const groups = extractClips(sources);
console.log(`modo ${mode}: clip lette in ${Date.now() - t0} ms`);

function distOf(clips: ClipFeatures[], S: RankingSettings): number[][] {
  fitRoles(clips);
  const n = clips.length;
  const d = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) d[i][j] = d[j][i] = clipDistance(clips[i], clips[j], S).d;
  return d;
}
function patternsOf(d: number[][], S: RankingSettings): number[][] {
  return cluster(d, clusterThreshold(d, S)).filter((g) => g.length >= S.minPattern);
}
function ari(a: number[], b: number[]): number {
  const n = a.length;
  const ct = new Map<string, number>(), ca = new Map<number, number>(), cb = new Map<number, number>();
  for (let i = 0; i < n; i++) { ct.set(`${a[i]}|${b[i]}`, (ct.get(`${a[i]}|${b[i]}`) ?? 0) + 1); ca.set(a[i], (ca.get(a[i]) ?? 0) + 1); cb.set(b[i], (cb.get(b[i]) ?? 0) + 1); }
  const c2 = (x: number) => (x * (x - 1)) / 2;
  let s = 0, sa = 0, sb = 0;
  for (const v of ct.values()) s += c2(v);
  for (const v of ca.values()) sa += c2(v);
  for (const v of cb.values()) sb += c2(v);
  const exp = (sa * sb) / c2(n);
  const max = (sa + sb) / 2;
  return max === exp ? 1 : (s - exp) / (max - exp);
}
const labelsOf = (groups: number[][], n: number) => { const l = Array.from({ length: n }, (_, i) => -1 - i); groups.forEach((g, k) => g.forEach((i) => (l[i] = k))); return l; };
function spearman(x: number[], y: number[]): number {
  const rank = (v: number[]) => { const o = v.map((a, i) => [a, i] as const).sort((p, q) => p[0] - q[0]); const r = new Array<number>(v.length); for (let i = 0; i < o.length; ) { let j = i; while (j < o.length && o[j][0] === o[i][0]) j++; for (let k = i; k < j; k++) r[o[k][1]] = (i + j - 1) / 2; i = j; } return r; };
  const a = rank(x), b = rank(y);
  const m = (v: number[]) => v.reduce((s, q) => s + q, 0) / v.length;
  const ma = m(a), mb = m(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

for (const g of groups.filter((x) => x.key.includes("costruzione_bassa"))) {
  const S = mergeRanking({});
  const clips = g.clips.map((c) => evaluate({ ...c }, S));
  const n = clips.length;
  const d = distOf(clips, S);
  const pats = patternsOf(d, S);
  const inPat = pats.flat();
  // silhouette of the clips in patterns (against the other patterns)
  const sil: number[] = [];
  for (const p of pats) for (const i of p) {
    const a = p.length > 1 ? p.filter((j) => j !== i).reduce((s, j) => s + d[i][j], 0) / (p.length - 1) : 0;
    let b = Infinity;
    for (const q of pats) if (q !== p) b = Math.min(b, q.reduce((s, j) => s + d[i][j], 0) / q.length);
    if (b < Infinity) sil.push((b - a) / Math.max(a, b));
  }
  const flat: number[] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) flat.push(d[i][j]);
  flat.sort((a, b) => a - b);
  const thr = clusterThreshold(d, S);
  console.log(`\n== ${g.key}: ${n} clip · soglia ${thr.toFixed(3)} (distanze: 5° pct ${flat[Math.floor(flat.length * 0.05)].toFixed(2)}, mediana ${flat[flat.length >> 1].toFixed(2)}, 95° ${flat[Math.floor(flat.length * 0.95)].toFixed(2)}) · ${pats.length} costanti, ${inPat.length} clip dentro (${Math.round((100 * inPat.length) / n)}%)`);
  console.log(`   silhouette media delle clip nelle costanti ${(sil.reduce((a, b) => a + b, 0) / sil.length).toFixed(2)} · con silhouette < 0: ${Math.round((100 * sil.filter((s) => s < 0).length) / sil.length)}%`);
  // missing components
  console.log(`   clip senza percorso ${clips.filter((c) => !c.route).length}, senza struttura ${clips.filter((c) => !c.players).length}, senza esito ${clips.filter((c) => c.outcomeValue === null).length}`);

  // null: the three components shuffled independently across clips
  let nullPat = 0, nullIn = 0;
  const R = 30;
  for (let r = 0; r < R; r++) {
    const pr = shuffle(clips), ps = shuffle(clips), po = shuffle(clips);
    const fake = clips.map((c, i) => ({ ...c, route: pr[i].route, lanes: pr[i].lanes, players: ps[i].players, traits: ps[i].traits, pressure: ps[i].pressure, roles: null, outcomeValue: po[i].outcomeValue, E: po[i].E }));
    const dd = distOf(fake, S);
    const pp = patternsOf(dd, S);
    nullPat += pp.length;
    nullIn += pp.flat().length;
  }
  console.log(`   NULLO (percorso, struttura ed esito rimescolati tra le clip, ${R} volte): ${(nullPat / R).toFixed(1)} costanti, ${(nullIn / R).toFixed(0)} clip dentro (${Math.round((100 * nullIn) / R / n)}%)`);

  // circularity: does a pattern "predict" E of a member from the other members? with and without the outcome in the distance
  for (const [name, over] of [["predefinito (0,4 percorso + 0,4 struttura + 0,2 esito)", {}], ["senza esito nella distanza", { outcomeWeight: 0 }], ["solo struttura+pressione (situazione di partenza)", { outcomeWeight: 0, routeWeight: 0 }], ["solo percorso", { outcomeWeight: 0, structureWeight: 0 }]] as [string, Partial<RankingSettings>][]) {
    const S2 = mergeRanking(over);
    const d2 = distOf(clips, S2);
    const p2 = patternsOf(d2, S2);
    const xs: number[] = [], ys: number[] = [];
    let within = 0, cnt = 0;
    for (const p of p2) for (const i of p) {
      const others = p.filter((j) => j !== i && clips[j].E !== null);
      if (clips[i].E === null || !others.length) continue;
      const m = others.reduce((s, j) => s + clips[j].E!, 0) / others.length;
      xs.push(m); ys.push(clips[i].E!);
      within += (clips[i].E! - m) ** 2; cnt++;
    }
    const all = clips.filter((c) => c.E !== null).map((c) => c.E!);
    const mean = all.reduce((a, b) => a + b, 0) / all.length;
    const tot = all.reduce((s, e) => s + (e - mean) ** 2, 0) / all.length;
    console.log(`   ${name.padEnd(52)} ${String(p2.length).padStart(2)} costanti, ${String(p2.flat().length).padStart(3)} clip · efficacia di una clip dalle compagne di costante (una fuori alla volta): ρ ${spearman(xs, ys).toFixed(2)} · varianza residua ${(within / cnt / tot).toFixed(2)} di quella totale · ARI col predefinito ${ari(labelsOf(pats, n), labelsOf(p2, n)).toFixed(2)}`);
  }
  // resampling stability: 80% of the clips, 20 times
  const aris: number[] = [];
  for (let r = 0; r < 20; r++) {
    const idx = shuffle(Array.from({ length: n }, (_, i) => i)).slice(0, Math.round(n * 0.8)).sort((a, b) => a - b);
    const sub = idx.map((i) => ({ ...clips[i] }));
    const ps = patternsOf(distOf(sub, S), S);
    const ls = labelsOf(ps, sub.length);
    const full = labelsOf(pats, n);
    aris.push(ari(idx.map((i) => full[i]), ls));
  }
  aris.sort((a, b) => a - b);
  console.log(`   stabilità togliendo il 20% delle clip (20 volte): ARI mediano ${aris[10].toFixed(2)}, minimo ${aris[0].toFixed(2)}`);
  fitRoles(clips);
}
process.exit(0);
