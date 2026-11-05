/**
 * The tag ranking (app/src/ai/patterns.ts) on open data: the Metrica sample match 3 (tracking + events).
 *
 *   engine/.venv/bin/python scripts/eval/metrica_dump.py /tmp/metrica
 *   cd app && npx vite-node ../scripts/eval/patterns.ts -- /tmp/metrica [quota] [rumore]
 *
 * - quota: clusterQuantile (default from RANKING_DEFAULTS); "-" keeps the default;
 * - rumore: makes the tracking look like a video pre-analysis (ball missing in stretches for ~24% of the samples,
 *   10% of the players not seen, positions off by ~1 m), to see what the ranking keeps with AI-quality data.
 *
 * Build-ups («Costruzione bassa») are taken from Metrica's events: possessions that start in the team's own third
 * (goal kicks, the keeper, regains by the back line), for both teams; they become tags as the Sportscode import makes
 * them (origin "import", status "proposed"). The ranking only sees the tracking (as the AI pre-analysis), never the
 * events, so its effectiveness can be checked against what really happened next (shots, entries into the box).
 *
 * Prints: patterns per code (count, effectiveness, description), the top 10 of «Punti di forza» and «Punti deboli»
 * with times, the correlation of effectiveness with the real outcome (Spearman, AUC, permutation test) and how stable
 * the patterns are when weights and threshold change by ±20% (adjusted Rand index).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { clipDistance, clipFeaturesOf, fitRoles, mergeRanking, RANKING_DEFAULTS, rankTags, type CodeRanking, type RankingSettings, type RankingSource } from "../../app/src/ai/patterns";

const args = process.argv.slice(2).filter((a) => a !== "--");
const [dir, thresholdArg, noiseArg] = args;
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/patterns.ts -- <cartella di metrica_dump.py> [soglia]");
  process.exit(1);
}

interface MetricaEvent { t: number; team: "home" | "away" | null; type: string; result: string; set_piece: string | null; x: number | null; y: number | null; end_x: number | null; end_y: number | null }
const dump = JSON.parse(readFileSync(`${dir}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"]; events: MetricaEvent[] };
const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/analysis.json.gz`)).toString()) as AnalysisData;
const second = dump.second_half;
if (noiseArg === "rumore") addNoise(raw);
const data = prepareAnalysis(raw, second);
const map = dump.team_map;

// Events in the frame of the team doing them, attacking left → right (home attacks right in the 1st half; the
// 2nd half is turned round like the analysis).
const events = dump.events.map((e) => {
  const turn = e.t >= second;
  const f = (x: number | null, w: number) => (x === null ? null : turn ? w - x : x);
  let x = f(e.x, 105);
  let y = f(e.y, 68);
  let ex = f(e.end_x, 105);
  let ey = f(e.end_y, 68);
  if (e.team === "away") [x, y, ex, ey] = [x === null ? null : 105 - x, y === null ? null : 68 - y, ex === null ? null : 105 - ex, ey === null ? null : 68 - ey];
  return { ...e, x, y, ex, ey };
});

// Possession chains: consecutive events of one team (challenges and fouls do not break them, the ball out does).
// Starts in the own third, except kick-offs and throw-ins.
interface Chain { team: "home" | "away"; events: typeof events }
const chains: Chain[] = [];
let cur: Chain | null = null;
for (const e of events) {
  if (e.type === "GENERIC" || e.type === "FOUL_COMMITTED" || e.type === "CARD") continue;
  if (e.type === "BALL_OUT") {
    cur = null;
    continue;
  }
  if (!e.team) continue;
  if (!cur || cur.team !== e.team) {
    cur = { team: e.team, events: [] };
    chains.push(cur);
  }
  cur.events.push(e);
}
// A build-up is a settled possession: at least 2 events over 4 s (a regain cleared at once is not one).
const low = chains.filter((c) => c.events.length >= 2 && c.events[c.events.length - 1].t - c.events[0].t >= 4 && c.events[0].x !== null && c.events[0].x < 35 && c.events[0].set_piece !== "KICK_OFF" && c.events[0].set_piece !== "THROW_IN");

// What really happened (Metrica's events, within the chain and up to 25 s): 4 shot, 3 box, 2 final third, 1 halfway, 0 nothing.
const inBox = (x: number | null, y: number | null) => x !== null && y !== null && x >= 105 - 16.5 && Math.abs(y - 34) <= 20.16;
const realLevel = (c: Chain) => {
  const t0 = c.events[0].t;
  const evs = c.events.filter((e) => e.t - t0 <= 25);
  if (evs.some((e) => e.type === "SHOT")) return 4;
  if (evs.some((e) => inBox(e.x, e.y) || (e.result === "COMPLETE" && inBox(e.ex, e.ey)))) return 3;
  const far = Math.max(...evs.map((e) => Math.max(e.x ?? 0, e.result === "COMPLETE" ? e.ex ?? 0 : 0)));
  return far >= 70 ? 2 : far >= 52.5 ? 1 : 0;
};

const tags: TagEvent[] = low.map((c, i) => {
  const t0 = c.events[0].t;
  const t1 = c.events[c.events.length - 1].t;
  return {
    id: `cb${String(i).padStart(3, "0")}`, video_id: "v", kind: "moment", moment: "possesso", owner: c.team, attack_phase: "costruzione_bassa",
    defense_phase: "", code: "", at: null, start: Math.max(0, t0 - 0.5), end: Math.min(t0 + 25, t1 + 1.5), labels: {}, players: [], note: "",
    origin: "import", status: "proposed", ai_score: null, ai_reason: "",
  };
});
// PATTERNS_TAGS=<file>: the tags are also written there (to load them into a project and see the queue).
if (process.env.PATTERNS_TAGS) writeFileSync(process.env.PATTERNS_TAGS, JSON.stringify(tags));
const real = new Map(tags.map((t, i) => [t.id, realLevel(low[i])]));
const source: RankingSource = { id: "v", matchId: "metrica3", data, map, team: "home", tags };

const settings: Partial<RankingSettings> = thresholdArg && thresholdArg !== "-" ? { clusterQuantile: Number(thresholdArg) } : {};
const started = Date.now();
const ranking = rankTags([source], settings);
const ms = Date.now() - started;
const feats = clipFeaturesOf([source], settings);

const clock = (t: number) => {
  const m = t < second ? t / 60 : 45 + (t - second) / 60;
  return `${Math.floor(m)}'${String(Math.floor((m % 1) * 60)).padStart(2, "0")}`;
};
const name = (key: string) => (key.endsWith(":o") ? "Costruzione bassa Team A (casa)" : "Costruzione bassa Team B (ospiti)");
console.log(`Metrica partita 3: ${chains.length} possessi dagli eventi, ${low.length} partono dal proprio terzo · ranking in ${ms} ms`);

for (const r of ranking) {
  const fs = feats.get(r.key)!;
  console.log(`\n== ${name(r.key)}: ${r.clips} clip · efficacia media ${pct(r.mean)} · ${r.patterns.length} costanti, ${r.strengths.filter((x) => x.exception).length} eccezioni`);
  const missing = fs.filter((f) => f.missing.length).length;
  console.log(`   dati mancanti in ${missing} clip (${[...new Set(fs.flatMap((f) => f.missing))].join(", ") || "nessuno"})`);
  for (const p of [...r.patterns].sort((a, b) => b.size - a.size)) {
    console.log(`   costante ${p.index + 1}: ${String(p.size).padStart(2)} clip · efficacia ${pct(p.effectiveness)} (grezza ${pct(p.rawMean)}) · ${p.successText} · forza ${p.strength.toFixed(3)} debolezza ${p.weakness.toFixed(3)}\n      ${p.description}`);
  }
  for (const [label, list] of [["Punti di forza", r.strengths], ["Punti deboli", r.weaknesses]] as const) {
    console.log(`   -- ${label}, prime 10`);
    for (const x of list.slice(0, 10)) {
      const f = fs.find((c) => c.id === x.id)!;
      console.log(`   ${String(x.rank + 1).padStart(2)}. ${clock(f.start).padStart(6)} (${f.start.toFixed(1)} s) ${x.pattern !== null ? `C${x.pattern + 1}` : "ecc"} vero=${real.get(x.id)} · ${x.reason}`);
    }
  }
}

// Distances between the clips of a code, per component (quantiles 5/10/25/50%): the threshold is read against them.
console.log("\n== Distanze tra clip (quantili 5, 10, 25, 50%)");
for (const [key, cl] of feats) {
  fitRoles(cl);
  const q = (w: Partial<RankingSettings>) => {
    const S = mergeRanking({ ...settings, ...w });
    const v: number[] = [];
    for (let i = 0; i < cl.length; i++) for (let j = i + 1; j < cl.length; j++) v.push(clipDistance(cl[i], cl[j], S).d);
    v.sort((a, b) => a - b);
    return [0.05, 0.1, 0.25, 0.5].map((p) => v[Math.floor(p * v.length)].toFixed(2)).join(" ");
  };
  console.log(`   ${name(key)}: percorso ${q({ structureWeight: 0, outcomeWeight: 0 })} · struttura ${q({ routeWeight: 0, outcomeWeight: 0 })} · esito ${q({ routeWeight: 0, structureWeight: 0 })} · insieme ${q({})}`);
}

// Effectiveness against what really happened.
console.log("\n== Efficacia contro gli eventi veri di Metrica (0 nulla, 1 metà campo, 2 ultimo terzo, 3 area, 4 tiro)");
const all = [...feats.values()].flat().filter((f) => f.E !== null);
// For the team on the ball (codes are attacking here, so E is already its own).
const E = all.map((f) => f.E!);
const L = all.map((f) => real.get(f.id)!);
const rho = spearman(E, L);
const perm = permutationP(E, L, 2000);
console.log(`   clip ${all.length} · Spearman ρ = ${rho.toFixed(3)} (permutazioni: p = ${perm.toFixed(4)})`);
for (const k of [2, 3, 4]) console.log(`   AUC per "vero ≥ ${k}": ${auc(E, L.map((l) => l >= k)).toFixed(3)} (a caso 0,5; positivi ${L.filter((l) => l >= k).length})`);
const oc = all.map((f) => f.outcomeValue ?? 0);
console.log(`   solo l'esito letto dall'AI: Spearman ρ = ${spearman(oc, L).toFixed(3)}`);
const levels = [0, 1, 2, 3, 4].map((k) => {
  const v = all.filter((_, i) => L[i] === k).map((f) => f.E!);
  return `${k}: ${v.length ? pct(v.reduce((a, b) => a + b, 0) / v.length) : "–"} (${v.length})`;
});
console.log(`   efficacia media per esito vero: ${levels.join(" · ")}`);
const agreeTop = (r: CodeRanking) => {
  const top = r.strengths.slice(0, 10).map((x) => real.get(x.id)!);
  const bottom = r.weaknesses.slice(0, 10).map((x) => real.get(x.id)!);
  const m = (v: number[]) => (v.reduce((a, b) => a + b, 0) / v.length).toFixed(2);
  return `${name(r.key)}: esito vero medio prime 10 forza ${m(top)} · prime 10 deboli ${m(bottom)} · tutte ${m(r.strengths.map((x) => real.get(x.id)!))}`;
};
for (const r of ranking) console.log(`   ${agreeTop(r)}`);

// Stability: weights and threshold ±20%.
console.log("\n== Stabilità delle costanti (indice di Rand corretto rispetto ai predefiniti; eccezioni = gruppi da 1)");
const base = labelsOf(ranking);
const keys: (keyof RankingSettings)[] = ["routeWeight", "structureWeight", "outcomeWeight", "clusterQuantile", "clusterMaxDistance", "outcomeShare", "progressionShare", "bypassShare"];
const aris: number[] = [];
for (const k of keys) {
  for (const f of [0.8, 1.2]) {
    const s = { ...RANKING_DEFAULTS, ...settings, [k]: (({ ...RANKING_DEFAULTS, ...settings })[k] as number) * f };
    const other = labelsOf(rankTags([source], s));
    const row: string[] = [];
    for (const key of base.keys()) {
      const a = base.get(key)!;
      const b = other.get(key)!;
      const ari = adjustedRand(a.labels, b.labels);
      aris.push(ari);
      row.push(`${key.endsWith(":o") ? "casa" : "ospiti"} ARI ${ari.toFixed(2)} (${a.patterns}→${b.patterns} costanti)`);
    }
    console.log(`   ${k.padEnd(18)} ×${f.toFixed(1)}: ${row.join(" · ")}`);
  }
}
const sorted = [...aris].sort((a, b) => a - b);
console.log(`   ARI mediano ${sorted[sorted.length >> 1].toFixed(2)} · minimo ${sorted[0].toFixed(2)}`);

function labelsOf(rs: CodeRanking[]): Map<string, { labels: number[]; patterns: number }> {
  const out = new Map<string, { labels: number[]; patterns: number }>();
  for (const r of rs) {
    const ids = [...r.strengths].map((x) => x.id).sort();
    let single = 1000;
    const of = new Map<string, number>();
    for (const p of r.patterns) for (const id of p.clipIds) of.set(id, p.index);
    out.set(r.key, { labels: ids.map((id) => of.get(id) ?? single++), patterns: r.patterns.length });
  }
  return out;
}

function adjustedRand(a: number[], b: number[]): number {
  const n = a.length;
  const c2 = (x: number) => (x * (x - 1)) / 2;
  const cont = new Map<string, number>();
  const ra = new Map<number, number>();
  const rb = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    cont.set(`${a[i]}|${b[i]}`, (cont.get(`${a[i]}|${b[i]}`) ?? 0) + 1);
    ra.set(a[i], (ra.get(a[i]) ?? 0) + 1);
    rb.set(b[i], (rb.get(b[i]) ?? 0) + 1);
  }
  const index = [...cont.values()].reduce((s, v) => s + c2(v), 0);
  const sa = [...ra.values()].reduce((s, v) => s + c2(v), 0);
  const sb = [...rb.values()].reduce((s, v) => s + c2(v), 0);
  const expected = (sa * sb) / c2(n);
  const max = (sa + sb) / 2;
  return max === expected ? 1 : (index - expected) / (max - expected);
}

function ranks(v: number[]): number[] {
  const idx = v.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
  const r = new Array<number>(v.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

function spearman(a: number[], b: number[]): number {
  return pearson(ranks(a), ranks(b));
}

function permutationP(a: number[], b: number[], times: number): number {
  const obs = spearman(a, b);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let hits = 0;
  const bb = [...b];
  for (let k = 0; k < times; k++) {
    for (let i = bb.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [bb[i], bb[j]] = [bb[j], bb[i]];
    }
    if (spearman(a, bb) >= obs) hits++;
  }
  return (hits + 1) / (times + 1);
}

function auc(score: number[], pos: boolean[]): number {
  const r = ranks(score);
  const np = pos.filter(Boolean).length;
  const nn = pos.length - np;
  if (!np || !nn) return NaN;
  const sum = r.reduce((s, x, i) => s + (pos[i] ? x + 1 : 0), 0);
  return (sum - (np * (np + 1)) / 2) / (np * nn);
}

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

/** Video-like noise, deterministic: ball missing in stretches (~24%), 10% of players unseen, ~1 m error. */
function addNoise(d: AnalysisData): void {
  let seed = 99;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let hidden = 0;
  for (const s of d.samples) {
    if (hidden <= 0 && rnd() < 0.024) hidden = 5 + Math.floor(rnd() * 10);
    if (hidden > 0) {
      hidden--;
      s.ball = null;
    }
    s.objs = s.objs
      .filter(() => rnd() >= 0.1)
      .map((o) => (o[7] ? [o[0], o[1], o[2], o[3], o[4], o[5], o[6], [o[7][0] + (rnd() - 0.5) * 2, o[7][1] + (rnd() - 0.5) * 2]] : o) as typeof o);
  }
}
