import { describe, expect, it } from "vitest";
import { describeModel, type LearnedModel } from "./learn";
import { RANKING_DEFAULTS, RANKING_LABELS, type RankingSettings } from "./patterns";
import { changedRanking, choiceFromFile, choiceToFile, cleanRanking, isDefaultRanking, RANKING_FIELDS, RANKING_GROUPS, rankingProblems, repeatLevel, REPEAT_LEVELS, withRepeatLevel } from "./rankingSettings";
import { groupsAt, searchGroups } from "./settingsLevels";
import { OTHER_MATCHES } from "./teamMatches";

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
    expect(rankingProblems({ ...RANKING_DEFAULTS, routeWeight: 0, structureWeight: 0 })[0]).toContain("somiglianza");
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

describe("pesi su due livelli (essenziali e Avanzate)", () => {
  it("ogni peso ha un livello; gli essenziali sono 6–10, con etichetta semplice, spiegazione e unità", () => {
    for (const f of RANKING_FIELDS) expect(["essential", "advanced"], f.key).toContain(f.level);
    const essentials = RANKING_FIELDS.filter((f) => f.level === "essential");
    expect(essentials.length).toBeGreaterThanOrEqual(6);
    expect(essentials.length).toBeLessThanOrEqual(10);
    expect(essentials.map((f) => f.key)).toEqual(
      expect.arrayContaining(["outcomeShare", "progressionShare", "bypassShare", "outShot", "outLostOwn", "otherMatches"]),
    );
    for (const f of essentials) {
      expect(f.short, f.key).toBeTruthy();
      expect(f.hint, f.key).toBeTruthy();
      expect(f.unit, f.key).toBeTruthy();
    }
    // Patterns in words: the exact numbers stay under «Avanzate».
    expect(RANKING_FIELDS.find((f) => f.key === "patternChance")?.level).toBe("advanced");
    expect(RANKING_FIELDS.find((f) => f.key === "minCodeClips")?.level).toBe("advanced");
  });

  it("i livelli non cambiano i predefiniti (istantanea); «Ultime gare» = le 4 di prima", () => {
    expect(RANKING_DEFAULTS).toEqual({
      routeWeight: 0.4, structureWeight: 0.4, outcomeShare: 0.5, progressionShare: 0.3, bypassShare: 0.2, outShot: 1, outBox: 0.8,
      outFinalThird: 0.6, outHalfway: 0.4, outFoul: 0.3, outLongBall: 0.2, outKept: 0.25, outLostMiddle: 0.1, outLostOwn: 0, windowS: 10,
      consequenceS: 10, openingS: 4, pressZoneM: 35, clusterQuantile: 0.15, clusterMaxDistance: 0.5, clusterMinDistance: 0.2, minPattern: 3,
      patternChance: 0.05, minCodeClips: 8, shrinkClips: 3, minPlayers: 8, outSetFirst: 0.6, outSetSecond: 0.4, outSetCleared: 0.1,
      outSetCounter: 0, setShotS: 8, setFlightS: 3, learnedShare: 0.5, otherMatches: OTHER_MATCHES,
    });
    expect(cleanRanking({ otherMatches: 20 }).otherMatches).toBe(9);
    expect(cleanRanking({ otherMatches: 0 }).otherMatches).toBe(1);
  });

  it("«Quanto devono ripetersi le situazioni»: Poco / Normale / Molto, Normale = predefiniti", () => {
    expect(repeatLevel(RANKING_DEFAULTS)).toBe("normale");
    const strict = withRepeatLevel(RANKING_DEFAULTS, "molto");
    expect(repeatLevel(strict)).toBe("molto");
    expect(strict.patternChance).toBeLessThan(RANKING_DEFAULTS.patternChance);
    expect(strict.minCodeClips).toBeGreaterThan(RANKING_DEFAULTS.minCodeClips);
    const loose = withRepeatLevel(RANKING_DEFAULTS, "poco");
    expect(loose.patternChance).toBeGreaterThan(RANKING_DEFAULTS.patternChance);
    expect(loose.minCodeClips).toBeLessThan(RANKING_DEFAULTS.minCodeClips);
    // Only those two change, and the values are inside their limits.
    expect(changedRanking(loose)).toEqual({ patternChance: loose.patternChance, minCodeClips: loose.minCodeClips });
    for (const l of REPEAT_LEVELS) expect(cleanRanking(withRepeatLevel(RANKING_DEFAULTS, l.id))).toEqual(withRepeatLevel(RANKING_DEFAULTS, l.id));
    expect(repeatLevel({ ...RANKING_DEFAULTS, patternChance: 0.07 })).toBeNull();
    expect(withRepeatLevel(strict, "normale")).toEqual(RANKING_DEFAULTS);
  });

  it("la ricerca nelle Avanzate trova i pesi per etichetta", () => {
    const advanced = groupsAt(RANKING_GROUPS, "advanced");
    const keys = (q: string) => searchGroups(advanced, q).flatMap((g) => g.fields.map((f) => f.key));
    expect(keys("palla inattiva")).toEqual(expect.arrayContaining(["outSetFirst", "setShotS"]));
    expect(keys("costante")).toEqual(expect.arrayContaining(["patternChance", "minPattern"]));
    expect(keys("tiro o gol")).not.toContain("outShot");
    expect(keys("zzz")).toEqual([]);
  });
});
