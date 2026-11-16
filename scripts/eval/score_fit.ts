/**
 * Fits and checks the scores of the AI's event proposals (app/src/ai/eventScore.ts): the chance that a proposed
 * tiro, cross, ingresso in area, gioco diretto or transizione is right, from the margins of the rule that made it.
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && NODE_OPTIONS=--max-old-space-size=6000 npx vite-node ../scripts/eval/score_fit.ts -- /tmp/metrica [semi=3] [massimo=3] [lambda=3] [soloquota=tipo,tipo] [v=1] [regola=valore ...]
 *
 * - FIT on match 1 only (tracking as it is + `semi` degradations «as from a video», scripts/eval/degrade.ts):
 *   per type, a ridge-penalised logistic regression (`lambda`, on standardised inputs) on a few inputs (at
 *   most `massimo`), each allowed only with the sign its meaning gives it (SIGNS), chosen one at a time while the
 *   cross-validated log-loss on match 1 falls by 2% or more (folds are 5-minute blocks of the match, so the same
 *   event seen in the clean and in the degraded tracking is never on both sides);
 * - CHECK on matches 2 and 3: for the score in the code today, for the score of before (how well the ball was
 *   seen, kept as ScoreInputs.visibility) and for the model just fitted: reliability by score band (share of
 *   proposals really right), Brier score, AUC, and how many proposals are at 70% or more with their precision;
 * - prints SCORE_MODELS ready to paste into eventScore.ts. After pasting, «nel codice» and «appena tarato» agree.
 * - «solo quota partita 1» is the yardstick: every proposal of a type scored with the share of right ones in match 1.
 *   A model that does no better than that on matches 2 and 3 does not hold (BASE_ONLY).
 * - v=1: the AUC of every input alone on match 1.
 * Right or wrong as in metrica_rules.ts with abbina=uno (one proposal per real event, ±3 s; neutral ones left out).
 */
import type { AnalysisData, AnalysisInfo, TagEvent } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { eventScore, SCORE_MODELS, type ScoreModel, type ScoreType } from "../../app/src/ai/eventScore";
import { propose, scoreInputs } from "../../app/src/ai/proposals";
import { matchPairs } from "../../app/src/ai/quality";
import { mergeRules } from "../../app/src/ai/rules";
import { degrade, VIDEO_LIKE } from "./degrade";
import { loadMatch, matchesReal, pick, truthOf, TYPES, when, type Truth, type Type } from "./metrica_truth";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/score_fit.ts -- <cartella di metrica_matches.py> [semi=3] [massimo=3] [lambda=3] [soloquota=tipo,tipo] [v=1] [regola=valore ...]");
  process.exit(1);
}
const opt: Record<string, string> = {};
const given: Record<string, number> = {};
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  if (["semi", "massimo", "v", "lambda", "soloquota"].includes(k)) opt[k] = v;
  else given[k] = Number(v);
}
const seeds = Number(opt.semi ?? 3);
const maxInputs = Number(opt.massimo ?? 3);
const LAMBDA = Number(opt.lambda ?? 3);
const rules = mergeRules(given);

interface Row { type: Type; match: number; mode: "pulito" | "video"; t: number; y: 0 | 1; x: Record<string, number>; old: number; code: number }

function rowsOf(n: number): Row[] {
  const { dump, raw } = loadMatch(dir, n);
  const clean = prepareAnalysis(structuredClone(raw), dump.second_half);
  const { truth } = truthOf(dump, clean);
  const out: Row[] = [];
  const one = (data: AnalysisData, map: AnalysisInfo["team_map"], mode: Row["mode"]) => {
    const all = propose({ data, map, videoId: "v", names: { home: "CASA", away: "OSPITI" }, rules });
    for (const type of TYPES) {
      const mine = pick(type, all);
      const { real, neutral } = truth[type] as Truth;
      const right = new Set(matchPairs(mine, real, (m, r) => (matchesReal(type, m, r) ? Math.abs(when(type, m) - r.t) : null)).map(([i]) => mine[i]));
      for (const m of mine) {
        const inputs = scoreInputs(m);
        if (!inputs) throw new Error(`Proposta senza ingressi del punteggio: ${type}`);
        if (!right.has(m) && neutral.some((r) => matchesReal(type, m, r))) continue;
        out.push({ type, match: n, mode, t: when(type, m as TagEvent), y: right.has(m) ? 1 : 0, x: inputs.x, old: inputs.visibility, code: m.ai_score ?? 0 });
      }
    }
  };
  one(clean, dump.team_map, "pulito");
  for (let seed = 1; seed <= seeds; seed++) one(prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE }), dump.second_half), dump.team_map, "video");
  return out;
}

// ---------------------------------------------------------------------------
// Ridge-penalised logistic regression (Newton's method on standardised inputs), given back on the raw inputs.

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => (Math.abs(r[i]) < 1e-12 ? 0 : r[n] / r[i]));
}

function fit(rows: Row[], keys: string[]): ScoreModel {
  const n = rows.length;
  const mean = keys.map((k) => rows.reduce((s, r) => s + (r.x[k] ?? 0), 0) / n);
  const sd = keys.map((k, j) => Math.sqrt(rows.reduce((s, r) => s + ((r.x[k] ?? 0) - mean[j]) ** 2, 0) / n) || 1);
  const X = rows.map((r) => [1, ...keys.map((k, j) => ((r.x[k] ?? 0) - mean[j]) / sd[j])]);
  const d = keys.length + 1;
  let w = new Array<number>(d).fill(0);
  for (let it = 0; it < 30; it++) {
    const g = new Array<number>(d).fill(0);
    const H = Array.from({ length: d }, () => new Array<number>(d).fill(0));
    for (let i = 0; i < n; i++) {
      const p = 1 / (1 + Math.exp(-X[i].reduce((s, v, j) => s + v * w[j], 0)));
      for (let j = 0; j < d; j++) {
        g[j] += (p - rows[i].y) * X[i][j];
        for (let k = 0; k < d; k++) H[j][k] += p * (1 - p) * X[i][j] * X[i][k];
      }
    }
    for (let j = 1; j < d; j++) {
      g[j] += LAMBDA * w[j];
      H[j][j] += LAMBDA;
    }
    H[0][0] += 1e-6;
    const step = solve(H, g);
    w = w.map((v, j) => v - step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  const weights: Record<string, number> = {};
  let bias = w[0];
  keys.forEach((k, j) => {
    weights[k] = w[j + 1] / sd[j];
    bias -= (w[j + 1] * mean[j]) / sd[j];
  });
  return { bias, weights };
}

const prob = (m: ScoreModel, x: Record<string, number>) => {
  let z = m.bias;
  for (const [k, w] of Object.entries(m.weights)) z += w * (x[k] ?? 0);
  return 1 / (1 + Math.exp(-z));
};
const clip = (p: number) => Math.min(0.99, Math.max(0.01, p));
const logLoss = (rows: Row[], p: (r: Row) => number) => -rows.reduce((s, r) => s + (r.y ? Math.log(clip(p(r))) : Math.log(1 - clip(p(r)))), 0) / Math.max(1, rows.length);
const brier = (rows: Row[], p: (r: Row) => number) => rows.reduce((s, r) => s + (p(r) - r.y) ** 2, 0) / Math.max(1, rows.length);
function auc(rows: Row[], p: (r: Row) => number): number {
  const pos = rows.filter((r) => r.y).map(p);
  const neg = rows.filter((r) => !r.y).map(p);
  if (!pos.length || !neg.length) return NaN;
  let s = 0;
  for (const a of pos) for (const b of neg) s += a > b ? 1 : a === b ? 0.5 : 0;
  return s / (pos.length * neg.length);
}

/**
 * Which way each input may count (+1: more of it, more likely right; −1: less likely), decided from what the rule
 * means and before looking at the data. An input is used only with that sign: with a few dozen proposals per type a
 * free fit finds weights that mean nothing (a cross less likely the surer the possession) and do not hold on the
 * other matches. Inputs not listed here are never used.
 */
const SIGNS: Record<Type, Record<string, 1 | -1>> = {
  // A shot comes from in front of goal, off a player's feet, fast, and its flight is short; a ball of the team that
  // defends that goal is a clearance.
  tiro: { central: -1, near: -1, end: -1, flying: -1, over: 1, v: 1, post: 1, target: 1, mine: 1, holds: 1, theirs: -1, gap: -1, out: -1 },
  cross: { pace: 1, wide: 1, lost: -1, seen: 1, across: 1, sure: 1, holds: 1, mine: 1, near: -1, flight: -1 },
  ingresso_area: { sure: 1, holds: 1, mine: 1, near: -1, inside: 1, gap: -1, wait: -1, seen: 1 },
  gioco_diretto: { gain: 1, seen: 1, around: 1, sure: 1, mine: 1, near: -1, duel: 1 },
  transizione: { sure: 1, before: 1, touches: 1, held: 1, seen: 1, q: 1 },
};

/**
 * Types whose inputs did not hold on matches 2 and 3 (November 2026): their score is the share of right proposals
 * of match 1 and nothing else. Tried and dropped, each better than that share on match 1 and no better (Brier, AUC)
 * on the matches never seen: ingresso in area with `inside`, gioco diretto with `around` and `near`, transizione with
 * `before` (how sure the possession of the team that lost the ball was). `soloquota=` (empty) fits them all again.
 */
const BASE_ONLY = new Set<string>((opt.soloquota ?? "ingresso_area,gioco_diretto,transizione").split(",").filter(Boolean));
/** One input for every this many proposals of the rarer kind (right or wrong) in match 1: fewer than that cannot carry a weight. */
const PER_INPUT = 5;

const FOLDS = 5;
const fold = (r: Row) => Math.floor(r.t / 300) % FOLDS;
function cvLoss(rows: Row[], keys: string[]): number {
  let total = 0;
  for (let f = 0; f < FOLDS; f++) {
    const train = rows.filter((r) => fold(r) !== f);
    const test = rows.filter((r) => fold(r) === f);
    if (!test.length) continue;
    const m = fit(train, keys);
    total += logLoss(test, (r) => prob(m, r.x)) * test.length;
  }
  return total / rows.length;
}

function choose(type: Type, rows: Row[]): string[] {
  const signs = SIGNS[type];
  const all = Object.keys(signs).filter((k) => new Set(rows.map((r) => r.x[k] ?? 0)).size > 1).sort();
  const rightWay = (keys: string[]) => Object.entries(fit(rows, keys).weights).every(([k, w]) => w * signs[k] > 0);
  const chosen: string[] = [];
  let best = cvLoss(rows, []);
  const right = rows.filter((r) => r.y).length;
  const room = BASE_ONLY.has(type) ? 0 : Math.min(maxInputs, Math.floor(Math.min(right, rows.length - right) / PER_INPUT));
  while (chosen.length < room) {
    let pickKey: string | null = null;
    let pickLoss = best;
    for (const k of all) {
      if (chosen.includes(k) || !rightWay([...chosen, k])) continue;
      const l = cvLoss(rows, [...chosen, k]);
      if (l < pickLoss - 1e-9) {
        pickLoss = l;
        pickKey = k;
      }
    }
    // Worth it only if the loss falls by at least 2%: with a few dozen proposals less than that is noise.
    if (!pickKey || pickLoss > best * 0.98) break;
    chosen.push(pickKey);
    best = pickLoss;
  }
  return chosen;
}

// ---------------------------------------------------------------------------

const NAMES: Record<Type, string> = { tiro: "Tiri", cross: "Cross", ingresso_area: "Ingressi in area", gioco_diretto: "Gioco diretto", transizione: "Transizioni" };
const BANDS: [string, number, number][] = [["<50%", 0, 0.5], ["50–69%", 0.5, 0.7], ["70–84%", 0.7, 0.85], ["≥85%", 0.85, 1.01]];
const pc = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");

const tune = rowsOf(1);
const check = [...rowsOf(2), ...rowsOf(3)];
const fitted = {} as Record<ScoreType, ScoreModel>;
for (const type of TYPES) {
  const rows = tune.filter((r) => r.type === type);
  if (opt.v) {
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r.x)))].sort();
    console.log(`\n-- ${NAMES[type]}, partita 1: ${rows.length} proposte, giuste ${pc(rows.filter((r) => r.y).length, rows.length)}; AUC di ogni ingresso da solo`);
    for (const k of keys) console.log(`   ${k.padEnd(10)} ${auc(rows, (r) => r.x[k] ?? 0).toFixed(2)}`);
  }
  fitted[type] = fit(rows, choose(type, rows));
}

function table(title: string, rows: Row[]): void {
  console.log(`\n== ${title}`);
  for (const type of TYPES) {
    const mine = rows.filter((r) => r.type === type);
    console.log(`   ${NAMES[type]}: ${mine.length} proposte, giuste ${pc(mine.filter((r) => r.y).length, mine.length)}`);
    const base = tune.filter((r) => r.type === type);
    const share = base.filter((r) => r.y).length / Math.max(1, base.length);
    const versions: [string, (r: Row) => number][] = [["prima (visibilità)", (r) => r.old], ["solo quota partita 1", () => Math.round(share * 100) / 100], ["nel codice", (r) => r.code], ["appena tarato", (r) => eventScore(type, r.x, fitted)]];
    for (const [name, p] of versions) {
      const bands = BANDS.map(([label, lo, hi]) => {
        const b = mine.filter((r) => p(r) >= lo && p(r) < hi);
        return `${label}: ${b.length ? `${b.length} → ${pc(b.filter((r) => r.y).length, b.length)}` : "0"}`;
      });
      const top = mine.filter((r) => p(r) >= 0.7);
      console.log(`      ${name.padEnd(19)} Brier ${brier(mine, p).toFixed(3)} · AUC ${auc(mine, p).toFixed(2)} · ${bands.join(" | ")} · a 70% o più: ${top.length} (${pc(top.length, mine.length)}), giuste ${pc(top.filter((r) => r.y).length, top.length)}`);
    }
  }
}

table("Partita 1 (taratura) · pulito", tune.filter((r) => r.mode === "pulito"));
table(`Partita 1 (taratura) · come da video (${seeds} degradazioni insieme)`, tune.filter((r) => r.mode === "video"));
table("VERIFICA partite 2+3 · pulito", check.filter((r) => r.mode === "pulito"));
table(`VERIFICA partite 2+3 · come da video (${seeds} degradazioni insieme)`, check.filter((r) => r.mode === "video"));

const num = (v: number) => String(Number(v.toPrecision(3)));
console.log("\n// Da incollare in app/src/ai/eventScore.ts:");
console.log("export const SCORE_MODELS: Record<ScoreType, ScoreModel> = {");
for (const type of TYPES) {
  const m = fitted[type];
  console.log(`  ${type}: { bias: ${num(m.bias)}, weights: { ${Object.entries(m.weights).map(([k, w]) => `${k}: ${num(w)}`).join(", ")} } },`);
}
console.log("};");
void SCORE_MODELS;
process.exit(0);
