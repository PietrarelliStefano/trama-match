/**
 * The score of the AI's event proposals (tiro, cross, ingresso in area, gioco diretto, transizioni) as an estimate
 * of the chance that the proposal is right.
 *
 * Until November 2026 the score said how well the ball was seen around the event, which is not the same thing: of
 * the shots scored 0.90 or more, under half were shots. Now each proposal carries the margins of the rule that
 * made it (how far over the threshold, how sure the possession, what was not seen…) and a small logistic model per
 * type turns them into a probability:
 *
 *   p = 1 / (1 + exp(−(bias + Σ weight · input)))
 *
 * The models were FITTED on the open Metrica match 1 against its event data (tracking as it is plus three
 * degradations «as from a video», ridge-penalised logistic regression on a few inputs per type chosen on that match
 * alone) and CHECKED on matches 2 and 3, never used for fitting: reliability by score band, Brier score and AUC,
 * before and after, are printed by the script that refits them:
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && NODE_OPTIONS=--max-old-space-size=6000 npx vite-node ../scripts/eval/score_fit.ts -- /tmp/metrica
 *
 * (it prints the table below ready to paste). The inputs are computed in proposals.ts (ScoreInputs); an input a
 * model does not name is ignored, one that is missing counts as 0.
 */
export type ScoreType = "tiro" | "cross" | "ingresso_area" | "gioco_diretto" | "transizione";

export interface ScoreModel {
  bias: number;
  weights: Record<string, number>;
}

/** What a proposal was scored on. Not saved with the tag: proposals.scoreInputs gives it back for a tag just proposed. */
export interface ScoreInputs {
  type: ScoreType;
  /** The margins of the rule, by name (see proposals.ts where each proposal is made). */
  x: Record<string, number>;
  /** The score of before (how well the ball was seen): it still decides, with minScore, whether the proposal is shown. */
  visibility: number;
}

/**
 * Fitted on 16 November 2026 (score_fit.ts, match 1: 95 shots, 39 crosses, 239 entries, 34 long balls, 321
 * transitions proposed over the clean tracking and three degradations).
 * - tiro: `central` = metres from the middle of the pitch at the kick, `near` = metres from the ball to the nearest
 *   player at the kick (capped at 5), `over` = m/s over the shot threshold (0 when the flight was not seen).
 *   On matches 2+3 as from a video: Brier 0.40 → 0.21, AUC 0.38 → 0.74; at 70% or more 31 of 92, right 77% (all: 55%).
 * - cross: `pace` = m/s of the ball from the wing to the box. Brier 0.15 → 0.14, AUC 0.67 → 0.80.
 * - ingresso_area, gioco_diretto, transizione: no input held on matches 2 and 3 (score_fit.ts, BASE_ONLY): the
 *   score is the share of right proposals of that type in match 1 (89%, 94%, 92%), the same for all of them.
 */
export const SCORE_MODELS: Record<ScoreType, ScoreModel> = {
  tiro: { bias: 2.45, weights: { central: -0.158, near: -0.555, over: 0.105 } },
  cross: { bias: -0.847, weights: { pace: 0.178 } },
  ingresso_area: { bias: 2.1, weights: {} },
  gioco_diretto: { bias: 2.77, weights: {} },
  transizione: { bias: 2.43, weights: {} },
};

/** The probability (0.01–0.99, two decimals) that a proposal of this type with these inputs is right. */
export function eventScore(type: ScoreType, x: Record<string, number>, models: Record<ScoreType, ScoreModel> = SCORE_MODELS): number {
  const m = models[type];
  let z = m.bias;
  for (const [k, w] of Object.entries(m.weights)) {
    const v = x[k];
    if (typeof v === "number" && Number.isFinite(v)) z += w * v;
  }
  const p = 1 / (1 + Math.exp(-z));
  return Math.round(Math.min(0.99, Math.max(0.01, p)) * 100) / 100;
}
