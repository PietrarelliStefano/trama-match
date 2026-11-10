import { describe, expect, it } from "vitest";
import { describeModel, type LearnedModel } from "./learn";
import { RANKING_DEFAULTS, RANKING_LABELS, type RankingSettings } from "./patterns";
import { changedRanking, choiceFromFile, choiceToFile, cleanRanking, isDefaultRanking, RANKING_FIELDS, rankingProblems } from "./rankingSettings";

describe("pesi dell'importanza", () => {
  it("ogni peso ha un campo con etichetta, limiti e passo, e il predefinito ci sta dentro", () => {
    const keys = Object.keys(RANKING_DEFAULTS) as (keyof RankingSettings)[];
    expect(RANKING_FIELDS.map((f) => f.key).sort()).toEqual([...keys].sort());
    for (const f of RANKING_FIELDS) {
      expect(f.label).toBe(RANKING_LABELS[f.key]);
      expect(f.min).toBeLessThan(f.max);
      expect(f.step).toBeGreaterThan(0);
      expect(RANKING_DEFAULTS[f.key]).toBeGreaterThanOrEqual(f.min);
      expect(RANKING_DEFAULTS[f.key]).toBeLessThanOrEqual(f.max);
    }
    expect(cleanRanking({})).toEqual(RANKING_DEFAULTS);
    expect(cleanRanking(RANKING_DEFAULTS)).toEqual(RANKING_DEFAULTS);
  });

  it("valori salvati: fuori limite riportati dentro, a passo, e ciò che non è un numero ignorato", () => {
    const s = cleanRanking({ outShot: 7, outBox: -1, windowS: 12.4, clusterQuantile: 0.183, minPattern: "tre", sconosciuto: 4, outKept: NaN });
    expect(s.outShot).toBe(1);
    expect(s.outBox).toBe(0);
    expect(s.windowS).toBe(12);
    expect(s.clusterQuantile).toBe(0.18);
    expect(s.minPattern).toBe(RANKING_DEFAULTS.minPattern);
    expect(s.outKept).toBe(RANKING_DEFAULTS.outKept);
    expect("sconosciuto" in s).toBe(false);
    expect(cleanRanking({ clusterMinDistance: 0.5, clusterMaxDistance: 0.3 }).clusterMinDistance).toBe(0.3);
    expect(cleanRanking(null)).toEqual(RANKING_DEFAULTS);
  });

  it("controllo della bozza, in italiano", () => {
    expect(rankingProblems(RANKING_DEFAULTS)).toEqual([]);
    expect(rankingProblems({ ...RANKING_DEFAULTS, outcomeShare: 0, progressionShare: 0, bypassShare: 0 })[0]).toContain("efficacia");
    expect(rankingProblems({ ...RANKING_DEFAULTS, routeWeight: 0, structureWeight: 0, outcomeWeight: 0 })[0]).toContain("somiglianza");
    expect(rankingProblems({ ...RANKING_DEFAULTS, clusterMinDistance: 0.6, clusterMaxDistance: 0.5 })).toHaveLength(1);
    expect(rankingProblems({ ...RANKING_DEFAULTS, outLostOwn: 0.9, outShot: 0.5 })).toHaveLength(1);
  });

  it("si salvano solo le differenze, e «le mie scelte» solo con un modello", () => {
    expect(isDefaultRanking(RANKING_DEFAULTS)).toBe(true);
    const mine = { ...RANKING_DEFAULTS, outBox: 0.9 };
    expect(isDefaultRanking(mine)).toBe(false);
    expect(changedRanking(mine)).toEqual({ outBox: 0.9 });
    expect(choiceToFile({ settings: RANKING_DEFAULTS, useLearned: false, model: null })).toEqual({});
    expect(choiceToFile({ settings: mine, useLearned: true, model: null })).toEqual({ outBox: 0.9 });
    const model: LearnedModel = {
      weights: { outcome: 1.5, progression: 0.25, bypassed: 0, typicality: -0.5, recurrence: 2, patternEffectiveness: 0.1, residual: 0.3 },
      bias: -1.25, examples: 120, positives: 34, auc: 0.71, validation: "partita",
    };
    const file = choiceToFile({ settings: mine, useLearned: true, model });
    expect(Object.values(file).every((v) => typeof v === "number" || typeof v === "boolean")).toBe(true);
    const back = choiceFromFile(JSON.parse(JSON.stringify(file)));
    expect(back).toEqual({ settings: mine, useLearned: true, model });
    expect(choiceFromFile({ useLearned: true }).useLearned).toBe(false);
    expect(describeModel(model)).toBe("120 esempi, 34 scelte · AUC 0,71 (una partita fuori alla volta; 0,50 = a caso)");
  });
});
