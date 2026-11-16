/**
 * Are the «costanti» (app/src/ai/patterns.ts) real? Diagnostics on the open Metrica matches, with the tags of
 * scripts/eval/patterns.ts (build-ups and set pieces made from the events):
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && NODE_OPTIONS=--max-old-space-size=6000 npx vite-node ../scripts/eval/patterns_diag.ts -- /tmp/metrica [rumore] [n=3,4,…]
 *
 * For every code with at least 8 clips, the three matches together:
 * - costanti found on the real clips, and on two kinds of made-up clips (30 times each):
 *   · with nothing recurring: every piece of how a clip starts taken from another clip at random (patterns.
 *     dealtAtRandom: the start of the ball, each of its steps, the place of each role, the pressure). There is
 *     nothing to find there: the number should fall to about 0;
 *   · with the route, the structure and the outcome swapped whole between clips: what is left is what recurs in
 *     the routes alone or in the structures alone (a team that often starts the same way), not their pairing nor
 *     the outcome. Before November 2026 this gave as many costanti as the real clips;
 * - stability: the weights of the distance and the thresholds at ×0.8 and ×1.2, and 20% of the clips removed
 *   (20 times): adjusted Rand index against the costanti of the defaults, on the clips both have;
 * - what a costante says about a clip: the effectiveness of each clip against the mean of the other clips of its
 *   costante (leave one out): Spearman ρ (only with two costanti or more), and the squared error against predicting
 *   it with the mean of the code's other clips (under 100% = the costante says something). With the outcome inside
 *   the distance this is circular (clips are grouped because they ended alike); without it, it is a prediction;
 * - n=3,4,…: the first n clips of the largest code alone: what is said with few clips (order, title of the first).
 * rumore: tracking made to look like a video (degrade.ts), as in patterns.ts.
 *
 * To compare with another version of patterns.ts, name it in PATTERNS (as in patterns.ts):
 *   git show <commit>:app/src/ai/patterns.ts > app/src/ai/patterns.prima.ts
 *   cd app && PATTERNS=$PWD/src/ai/patterns.prima.ts npx vite-node ../scripts/eval/patterns_diag.ts -- /tmp/metrica
 */
import { existsSync } from "node:fs";
import * as current from "../../app/src/ai/patterns";
import type { ClipFeatures, CodedClips, CodeRanking, RankingSettings } from "../../app/src/ai/patterns";
import { loadMatch } from "./metrica_tags";

const mod = (process.env.PATTERNS ? await import(/* @vite-ignore */ process.env.PATTERNS) : current) as typeof current;
const { extractClips, mergeClips, rankClips, RANKING_DEFAULTS } = mod;
// The piece-by-piece deal is the current version's, whichever version is measured.
const { dealtAtRandom, fitRoles } = current;

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/patterns_diag.ts -- <cartella di metrica_matches.py> [rumore] [n=3,4,…]");
  process.exit(1);
}
const noise = args.includes("rumore");
const sizes = (args.find((a) => a.startsWith("n="))?.slice(2) ?? "").split(",").filter(Boolean).map(Number);

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
function shuffle<T>(a: readonly T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}
const copy = <T,>(v: T): T => structuredClone(v);

const folders = [1, 2, 3].map((n) => [`${dir}/metrica${n}`, `metrica${n}`] as const).filter(([f]) => existsSync(`${f}/events.json`));
const matches = folders.map(([f, id]) => loadMatch(f, id, noise));
const perMatch: CodedClips[][] = matches.map((m) => extractClips([m.source]));
let all: CodedClips[] = copy(perMatch[0]);
for (const g of perMatch.slice(1)) {
  const merged = mergeClips(all, g);
  for (const x of g) if (!merged.some((o) => o.key === x.key)) merged.push(copy(x));
  all = merged;
}
console.log(`${matches.length} partite${noise ? " · con rumore da video" : ""}${process.env.PATTERNS ? ` · ${process.env.PATTERNS.split("/").pop()}` : ""}`);

/**
 * What a clip is made of, by ingredient: each is dealt again from another clip, whole (the ball's route, the team
 * with the pressure it faces, how it ended; for a set piece the delivery and the box).
 */
const INGREDIENTS: string[][] = [
  ["route", "lanes", "exit", "startX", "opening", "openingLanes"],
  ["players", "traits", "pressure", "pressureSpread", "roles"],
  ["evidence", "outcome", "outcomeValue", "outcomeByAnalyst", "progression", "bypassed", "duration", "changes", "E", "residual"],
];
const SET_INGREDIENTS: string[][] = [["side", "zone", "kickAt"], ["attBox", "defBox", "attEdge", "defEdge", "marking"], ["firstContact", "secondBall", "counter", "struck"]];
function dealt(clips: ClipFeatures[]): ClipFeatures[] {
  const out = clips.map((c) => ({ ...c, setPlay: c.setPlay ? { ...c.setPlay } : null })) as unknown as Record<string, unknown>[];
  for (const keys of INGREDIENTS) {
    const from = shuffle(clips) as unknown as Record<string, unknown>[];
    out.forEach((c, i) => {
      for (const k of keys) if (k in from[i]) c[k] = copy(from[i][k]);
    });
  }
  for (const keys of SET_INGREDIENTS) {
    const from = shuffle(clips);
    out.forEach((c, i) => {
      const mine = c.setPlay as Record<string, unknown> | null;
      const theirs = from[i].setPlay as unknown as Record<string, unknown> | null;
      if (mine && theirs) for (const k of keys) mine[k] = theirs[k];
    });
  }
  return out as unknown as ClipFeatures[];
}

const rank = (g: CodedClips, clips: ClipFeatures[], settings?: Partial<RankingSettings>): CodeRanking => rankClips([{ ...g, clips: copy(clips) }], settings)[0];
function labels(r: CodeRanking, ids: string[]): number[] {
  const of = new Map<string, number>();
  for (const p of r.patterns) for (const id of p.clipIds) of.set(id, p.index);
  let single = 1000;
  return ids.map((id) => of.get(id) ?? single++);
}
function ari(a: number[], b: number[]): number {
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
  const expected = n > 1 ? (sa * sb) / c2(n) : 0;
  const max = (sa + sb) / 2;
  return max === expected ? 1 : (index - expected) / (max - expected);
}
function spearman(x: number[], y: number[]): number {
  const ranks = (v: number[]) => {
    const o = v.map((a, i) => [a, i] as const).sort((p, q) => p[0] - q[0]);
    const r = new Array<number>(v.length);
    for (let i = 0; i < o.length; ) {
      let j = i;
      while (j < o.length && o[j][0] === o[i][0]) j++;
      for (let k = i; k < j; k++) r[o[k][1]] = (i + j - 1) / 2;
      i = j;
    }
    return r;
  };
  const a = ranks(x);
  const b = ranks(y);
  const m = (v: number[]) => v.reduce((s, q) => s + q, 0) / v.length;
  const ma = m(a);
  const mb = m(b);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : NaN;
}
const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
const f2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "–");

const totals = { fine: 0, fineIn: 0, within: 0, against: 0, real: 0, realIn: 0, clips: 0, nul: 0, nulIn: 0, aris: [] as number[], drop: [] as number[], xs: [] as number[], ys: [] as number[] };
for (const g of [...all].sort((a, b) => b.clips.length - a.clips.length)) {
  const n = g.clips.length;
  if (n < 8) continue;
  const ids = g.clips.map((c) => c.id);
  const started = Date.now();
  const base = rank(g, g.clips);
  const ms = Date.now() - started;
  const inside = base.patterns.reduce((s, p) => s + p.size, 0);
  console.log(`\n== ${g.key}: ${n} clip · ${base.patterns.length} costanti con ${inside} clip (${Math.round((100 * inside) / n)}%) · ${ms} ms`);

  const R = 30;
  let nullPatterns = 0;
  let nullIn = 0;
  let nullAny = 0;
  let finePatterns = 0;
  let fineIn = 0;
  let fineAny = 0;
  const withRoles = copy(g.clips);
  fitRoles(withRoles);
  for (let r = 0; r < R; r++) {
    const x = rank(g, dealt(g.clips));
    nullPatterns += x.patterns.length;
    nullIn += x.patterns.reduce((s, p) => s + p.size, 0);
    if (x.patterns.length) nullAny++;
    // Piece by piece: `players` are rebuilt from the dealt roles (the ranking fits the roles again from them).
    const fine = dealtAtRandom(withRoles, rnd).map((c) => ({ ...c, players: c.roles ? c.roles.filter((p): p is [number, number] => !!p) : c.players, roles: null }));
    const y = rank(g, fine);
    finePatterns += y.patterns.length;
    fineIn += y.patterns.reduce((s, p) => s + p.size, 0);
    if (y.patterns.length) fineAny++;
  }
  console.log(`   senza nulla che si ripete (ogni pezzo dell'inizio preso a caso da un'altra clip, ${R} volte): ${(finePatterns / R).toFixed(1)} costanti, ${(fineIn / R).toFixed(1)} clip dentro (${Math.round((100 * fineIn) / R / n)}%), almeno una ${fineAny} volte su ${R}`);
  console.log(`   percorso, struttura ed esito interi scambiati tra le clip (${R} volte): ${(nullPatterns / R).toFixed(1)} costanti, ${(nullIn / R).toFixed(1)} clip dentro (${Math.round((100 * nullIn) / R / n)}%), almeno una ${nullAny} volte su ${R}`);
  totals.fine += finePatterns / R;
  totals.fineIn += fineIn / R;

  const aris: number[] = [];
  const baseLabels = labels(base, ids);
  for (const k of ["routeWeight", "structureWeight", "outcomeWeight", "clusterQuantile", "clusterMaxDistance", "openingS"] as (keyof RankingSettings)[]) {
    if (!(k in RANKING_DEFAULTS)) continue;
    // The opening is read from the analysis: changing it means reading the clips again, which this tool does not do.
    if (k === ("openingS" as keyof RankingSettings)) continue;
    for (const f of [0.8, 1.2]) aris.push(ari(baseLabels, labels(rank(g, g.clips, { [k]: RANKING_DEFAULTS[k] * f }), ids)));
  }
  const drop: number[] = [];
  for (let r = 0; r < 20; r++) {
    const keep = shuffle(g.clips).slice(0, Math.round(n * 0.8));
    const kept = keep.map((c) => c.id);
    drop.push(ari(labels(base, kept), labels(rank(g, keep), kept)));
  }
  console.log(`   stabilità (ARI): pesi e soglie ±20% mediano ${f2(med(aris))}, minimo ${f2(Math.min(...aris))} · senza il 20% delle clip mediano ${f2(med(drop))}, minimo ${f2(Math.min(...drop))}`);

  const E = new Map(base.strengths.map((x) => [x.id, x.E]));
  const xs: number[] = [];
  const ys: number[] = [];
  let within = 0;
  let against = 0;
  const everyE = [...E.values()].filter((v): v is number => v != null);
  const sumE = everyE.reduce((s, v) => s + v, 0);
  for (const p of base.patterns) {
    for (const id of p.clipIds) {
      const mine = E.get(id);
      const others = p.clipIds.filter((x) => x !== id).map((x) => E.get(x)).filter((v): v is number => v != null);
      if (mine == null || !others.length) continue;
      const m = others.reduce((s, v) => s + v, 0) / others.length;
      xs.push(m);
      ys.push(mine);
      within += (mine - m) ** 2;
      // The yardstick: the mean of all the other clips of the code, in a costante or not.
      against += (mine - (sumE - mine) / Math.max(1, everyE.length - 1)) ** 2;
    }
  }
  totals.within += within;
  totals.against += against;
  const known = [...E.values()].filter((v): v is number => v != null);
  const mean = known.reduce((s, v) => s + v, 0) / Math.max(1, known.length);
  const total = known.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, known.length);
  void total;
  console.log(`   efficacia di una clip dalle compagne di costante (una fuori alla volta): ${xs.length} clip · ρ ${base.patterns.length > 1 ? f2(spearman(xs, ys)) : "–"} · errore rispetto a predirla con la media del codice ${against ? `${Math.round((100 * within) / against)}%` : "–"} (sotto 100% = la costante dice qualcosa)`);
  for (const p of [...base.patterns].sort((a, b) => b.size - a.size).slice(0, 6)) console.log(`      ${String(p.size).padStart(2)} clip in ${p.matches} partite · efficacia ${Math.round(p.effectiveness * 100)}% · ${p.successText} · ${p.description}`);

  totals.real += base.patterns.length;
  totals.realIn += inside;
  totals.clips += n;
  totals.nul += nullPatterns / R;
  totals.nulIn += nullIn / R;
  totals.aris.push(...aris);
  totals.drop.push(...drop);
  totals.xs.push(...xs);
  totals.ys.push(...ys);
}
console.log(`\n==== In tutto (${totals.clips} clip): ${totals.real} costanti con ${totals.realIn} clip (${Math.round((100 * totals.realIn) / totals.clips)}%) · senza nulla che si ripete ${totals.fine.toFixed(1)} costanti con ${totals.fineIn.toFixed(1)} clip (${Math.round((100 * totals.fineIn) / totals.clips)}%) · percorso/struttura/esito interi scambiati ${totals.nul.toFixed(1)} costanti con ${totals.nulIn.toFixed(1)} clip (${Math.round((100 * totals.nulIn) / totals.clips)}%)`);
console.log(`     stabilità: pesi e soglie ±20% ARI mediano ${f2(med(totals.aris))}, minimo ${f2(Math.min(...totals.aris))} · senza il 20% delle clip mediano ${f2(med(totals.drop))}, minimo ${f2(Math.min(...totals.drop))}`);
console.log(`     efficacia dalle compagne di costante: ${totals.xs.length} clip · errore rispetto alla media del codice ${totals.against ? `${Math.round((100 * totals.within) / totals.against)}%` : "–"} (sotto 100% = le costanti predicono l'efficacia di una clip mai vista meglio della media del codice)`);

if (sizes.length) {
  const g = [...all].sort((a, b) => b.clips.length - a.clips.length)[0];
  console.log(`\n==== Poche clip: le prime n di ${g.key}`);
  for (const n of sizes) {
    const r = rank(g, g.clips.slice(0, n)) as CodeRanking & { order?: string; orderNote?: string };
    const first = r.strengths[0];
    console.log(`   n = ${String(n).padStart(2)}: ${r.patterns.length} costanti${r.order ? ` · ordine «${r.order}»` : ""}${r.orderNote ? ` · ${r.orderNote}` : ""}\n            1ª: ${first?.reason ?? "–"}`);
  }
}
process.exit(0);
