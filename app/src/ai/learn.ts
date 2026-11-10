/**
 * Experimental: weights learned from the analyst's own choices. Among the imported tags he accepted, the ones he
 * flagged («Momento chiave», «Per lo staff») or put in a montage are the chosen ones; a small logistic regression on
 * the figures behind the order (patterns.ts: outcome, progression, opponents bypassed, how typical the clip is of its
 * pattern, how much the pattern recurs and works, difficulty residual) gives each new clip a probability of being
 * chosen, which the ranking can blend with its own order.
 *
 * Pure and deterministic. Off by default, and it refuses to learn from fewer than MIN_POSITIVES choices.
 */
import type { TagEvent } from "../api/types";
import type { CodeRanking } from "./patterns";

export const SIGNALS = ["outcome", "progression", "bypassed", "typicality", "recurrence", "patternEffectiveness", "residual"] as const;
export type SignalKey = (typeof SIGNALS)[number];
export type ClipSignals = Record<SignalKey, number>;

export const SIGNAL_LABELS: Record<SignalKey, string> = {
  outcome: "Esito",
  progression: "Progressione",
  bypassed: "Avversari superati",
  typicality: "Tipica della sua costante",
  recurrence: "Ricorrenza della costante",
  patternEffectiveness: "Efficacia della costante",
  residual: "Meglio o peggio a parità di pressione",
};

export interface LearnedModel {
  /** Weights on the signals as they are (not standardised), and the intercept. */
  weights: ClipSignals;
  bias: number;
  examples: number;
  positives: number;
  /** Area under the ROC curve on clips left out of the fit (0.5 = chance), null if it cannot be measured. */
  auc: number | null;
  /** How it was measured: one match left out at a time, or 5 folds. */
  validation: "partita" | "k-fold";
}

export interface Example {
  matchId: string;
  /** The code (patterns.codeOf key): negatives only count for codes with a choice. */
  key: string;
  signals: ClipSignals;
  chosen: boolean;
}

export const MIN_POSITIVES = 30;

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** Probability of being chosen (0..1). */
export function probability(model: Pick<LearnedModel, "weights" | "bias">, s: ClipSignals): number {
  let z = model.bias;
  for (const k of SIGNALS) z += model.weights[k] * (s[k] ?? 0);
  return sigmoid(z);
}

/**
 * Logistic regression by gradient descent on standardised columns, with a light L2 penalty (not on the intercept).
 * Returns weights for the columns as given.
 */
export function fitLogistic(X: readonly (readonly number[])[], y: readonly boolean[], l2 = 0.01, iterations = 800): { weights: number[]; bias: number } {
  const n = X.length;
  const d = n ? X[0].length : 0;
  const mean = new Array<number>(d).fill(0);
  const std = new Array<number>(d).fill(0);
  for (const row of X) row.forEach((v, j) => (mean[j] += v / n));
  for (const row of X) row.forEach((v, j) => (std[j] += (v - mean[j]) ** 2 / n));
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j]) || 1;
  const Z = X.map((row) => row.map((v, j) => (v - mean[j]) / std[j]));
  const w = new Array<number>(d).fill(0);
  let b = 0;
  const rate = 0.5;
  for (let it = 0; it < iterations; it++) {
    const g = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < d; j++) z += w[j] * Z[i][j];
      const err = sigmoid(z) - (y[i] ? 1 : 0);
      gb += err / n;
      for (let j = 0; j < d; j++) g[j] += (err * Z[i][j]) / n;
    }
    b -= rate * gb;
    for (let j = 0; j < d; j++) w[j] -= rate * (g[j] + l2 * w[j]);
  }
  const weights = w.map((v, j) => v / std[j]);
  return { weights, bias: b - weights.reduce((s, v, j) => s + v * mean[j], 0) };
}

/** Area under the ROC curve (ties count half); NaN with one class only. */
export function auc(scores: readonly number[], positive: readonly boolean[]): number {
  const idx = scores.map((s, i) => [s, i] as const).sort((a, b) => a[0] - b[0]);
  const rank = new Array<number>(scores.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) rank[idx[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  const np = positive.filter(Boolean).length;
  const nn = positive.length - np;
  if (!np || !nn) return NaN;
  const sum = rank.reduce((s, r, i) => s + (positive[i] ? r : 0), 0);
  return (sum - (np * (np + 1)) / 2) / (np * nn);
}

const row = (s: ClipSignals) => SIGNALS.map((k) => s[k] ?? 0);

function modelOf(fit: { weights: number[]; bias: number }): Pick<LearnedModel, "weights" | "bias"> {
  return { weights: Object.fromEntries(SIGNALS.map((k, j) => [k, fit.weights[j]])) as ClipSignals, bias: fit.bias };
}

export type LearnResult =
  | { ok: true; model: LearnedModel; message: string }
  | { ok: false; message: string; examples: number; positives: number };

const comma = (v: number) => v.toFixed(2).replace(".", ",");

/**
 * Fits the model on the analyst's choices. Only codes with at least one choice count (in the others nothing was
 * chosen yet: their tags say nothing). Validation: one match left out at a time with 3 matches or more, else 5 folds.
 */
export function learn(all: readonly Example[], min = MIN_POSITIVES): LearnResult {
  const withChoice = new Set(all.filter((e) => e.chosen).map((e) => e.key));
  const examples = all.filter((e) => withChoice.has(e.key));
  const positives = examples.filter((e) => e.chosen).length;
  if (positives < min) return { ok: false, message: `Servono più scelte (${positives} su ${min})`, examples: examples.length, positives };
  if (positives === examples.length) return { ok: false, message: "Tutte le clip accettate sono anche scelte: non c'è niente da cui distinguerle.", examples: examples.length, positives };
  const X = examples.map((e) => row(e.signals));
  const y = examples.map((e) => e.chosen);
  const fit = modelOf(fitLogistic(X, y));

  // Out-of-fold predictions: each clip is scored by a model that never saw it (nor its match).
  const matches = [...new Set(examples.map((e) => e.matchId))].sort();
  const byMatch = matches.length >= 3;
  const foldOf = (e: Example, i: number) => (byMatch ? matches.indexOf(e.matchId) : i % 5);
  const folds = byMatch ? matches.length : 5;
  const scores: number[] = [];
  const truth: boolean[] = [];
  for (let f = 0; f < folds; f++) {
    const train = examples.map((_, i) => i).filter((i) => foldOf(examples[i], i) !== f);
    const test = examples.map((_, i) => i).filter((i) => foldOf(examples[i], i) === f);
    if (!test.length || !train.some((i) => y[i]) || train.every((i) => y[i])) continue;
    const m = modelOf(fitLogistic(train.map((i) => X[i]), train.map((i) => y[i])));
    for (const i of test) {
      scores.push(probability(m, examples[i].signals));
      truth.push(y[i]);
    }
  }
  const a = auc(scores, truth);
  const model: LearnedModel = {
    ...fit, examples: examples.length, positives, auc: Number.isFinite(a) ? Math.round(a * 1000) / 1000 : null, validation: byMatch ? "partita" : "k-fold",
  };
  return { ok: true, model, message: describeModel(model) };
}

/** «212 esempi, 41 scelte · AUC 0,71 (una partita fuori alla volta)». */
export function describeModel(m: LearnedModel): string {
  const how = m.validation === "partita" ? "una partita fuori alla volta" : "5 gruppi";
  return `${m.examples} esempi, ${m.positives} scelte · ${m.auc === null ? "AUC non misurabile" : `AUC ${comma(m.auc)} (${how}; 0,50 = a caso)`}`;
}

/** The ids of the tags used in the montages (editor sequences: a clip keeps the id of the tag it came from). */
export function tagsInSequences(docs: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  for (const doc of docs) {
    const items = doc && typeof doc === "object" ? (doc as { items?: unknown }).items : null;
    if (!Array.isArray(items)) continue;
    for (const it of items) {
      const id = it && typeof it === "object" ? (it as { event_id?: unknown }).event_id : null;
      if (typeof id === "string" && id) out.add(id);
    }
  }
  return out;
}

const FLAGGED = new Set(["chiave", "staff"]);

/** The analyst chose this tag: flagged «chiave» / «staff», or used in a montage. */
export function isChosen(ev: TagEvent, inSequences: ReadonlySet<string>): boolean {
  const flag = ev.labels?.flag;
  const flags = Array.isArray(flag) ? flag : flag ? [flag] : [];
  return inSequences.has(ev.id) || flags.some((f) => FLAGGED.has(String(f)));
}

/** The examples of one match: its accepted imported tags with the figures of their ranking. */
export function examplesOf(matchId: string, rankings: readonly CodeRanking[], events: readonly TagEvent[], inSequences: ReadonlySet<string>): Example[] {
  const accepted = new Map(events.filter((e) => e.origin === "import" && e.status === "confirmed").map((e) => [e.id, e]));
  const out: Example[] = [];
  for (const r of rankings) {
    for (const [id, signals] of Object.entries(r.signals)) {
      const ev = accepted.get(id);
      if (ev) out.push({ matchId, key: r.key, signals, chosen: isChosen(ev, inSequences) });
    }
  }
  return out;
}

// The model lives with the weights (Dati/classifica.json), which holds only numbers and switches.
const round = (v: number) => Math.round(v * 1e5) / 1e5;

export function modelToSettings(m: LearnedModel): Record<string, number> {
  const out: Record<string, number> = { learnedBias: round(m.bias), learnedExamples: m.examples, learnedPositives: m.positives, learnedByMatch: m.validation === "partita" ? 1 : 0 };
  if (m.auc !== null) out.learnedAuc = m.auc;
  for (const k of SIGNALS) out[`learned_${k}`] = round(m.weights[k]);
  return out;
}

/** The saved model, or null when there is none (or it is incomplete). */
export function modelFromSettings(raw: unknown): LearnedModel | null {
  const g = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const num = (k: string) => (typeof g[k] === "number" && Number.isFinite(g[k] as number) ? (g[k] as number) : null);
  const bias = num("learnedBias");
  const weights = SIGNALS.map((k) => num(`learned_${k}`));
  if (bias === null || weights.some((w) => w === null)) return null;
  return {
    weights: Object.fromEntries(SIGNALS.map((k, j) => [k, weights[j]])) as ClipSignals, bias,
    examples: num("learnedExamples") ?? 0, positives: num("learnedPositives") ?? 0, auc: num("learnedAuc"),
    validation: num("learnedByMatch") ? "partita" : "k-fold",
  };
}

/** The model to rank with: only when the analyst turned it on. */
export function activeModel(raw: unknown): LearnedModel | null {
  return raw && typeof raw === "object" && (raw as Record<string, unknown>).useLearned === true ? modelFromSettings(raw) : null;
}
