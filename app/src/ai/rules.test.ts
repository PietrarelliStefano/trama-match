import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { changedRules, DEFAULT_RULES, isDefault, mergeRules, phaseSummary, RULE_GROUPS, ruleProblems } from "./rules";
import { groupsAt, searchGroups } from "./settingsLevels";

describe("regole delle fasi", () => {
  it("senza nulla di salvato valgono i predefiniti", () => {
    expect(mergeRules()).toEqual(DEFAULT_RULES);
    expect(mergeRules({})).toEqual(DEFAULT_RULES);
    expect(mergeRules("rotto")).toEqual(DEFAULT_RULES);
    expect(isDefault(mergeRules())).toBe(true);
  });

  it("ogni regola numerica ha il suo campo nella finestra, con il predefinito dentro i limiti e sul passo", () => {
    const fields = RULE_GROUPS.flatMap((g) => g.fields);
    const numeric = (Object.keys(DEFAULT_RULES) as (keyof typeof DEFAULT_RULES)[]).filter((k) => typeof DEFAULT_RULES[k] === "number");
    expect(fields.map((f) => f.key).sort()).toEqual([...numeric].sort());
    for (const f of fields) {
      const v = DEFAULT_RULES[f.key];
      expect(v, f.key).toBeGreaterThanOrEqual(f.min);
      expect(v, f.key).toBeLessThanOrEqual(f.max);
      expect(Math.abs(v / f.step - Math.round(v / f.step)), f.key).toBeLessThan(1e-6);
      expect(f.label, f.key).toBeTruthy();
    }
  });

  it("i predefiniti di gioco fermo, tiri, cross e gioco diretto tarati sui dati aperti (novembre 2026)", () => {
    const { stopPlayerMs, stopMinS, stopStillS, stopOutS, shotMs, shotRangeM, shotGapS, shotOutS, shotCloseM, crossDepthM, crossWideM, crossS, crossGapS, directFromM, directM, directToM, directS, directTailS } = DEFAULT_RULES;
    expect({ stopPlayerMs, stopMinS, stopStillS, stopOutS }).toEqual({ stopPlayerMs: 1.5, stopMinS: 4, stopStillS: 5, stopOutS: 3 });
    expect({ shotMs, shotRangeM, shotGapS, shotOutS, shotCloseM }).toEqual({ shotMs: 12, shotRangeM: 35, shotGapS: 1.5, shotOutS: 40, shotCloseM: 12 });
    expect({ crossDepthM, crossWideM, crossS, crossGapS }).toEqual({ crossDepthM: 30, crossWideM: 20, crossS: 1.6, crossGapS: 2.5 });
    expect({ directFromM, directM, directToM, directS, directTailS }).toEqual({ directFromM: 45, directM: 30, directToM: 60, directS: 4, directTailS: 6 });
  });

  it("le regole nuove si possono spegnere (0) e restano nei limiti", () => {
    const off = mergeRules({ stopStillS: 0, stopOutS: 0, shotGapS: 0, shotOutS: 0, shotCloseM: 0, crossGapS: 0, directS: 0 });
    expect([off.stopStillS, off.stopOutS, off.shotGapS, off.shotOutS, off.shotCloseM, off.crossGapS, off.directS]).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(changedRules(off)).toEqual({ stopStillS: 0, stopOutS: 0, shotGapS: 0, shotOutS: 0, shotCloseM: 0, crossGapS: 0, directS: 0 });
    const wild = mergeRules({ stopOutS: 99, crossS: 0.1, directM: 5, shotOutS: 37 });
    expect([wild.stopOutS, wild.crossS, wild.directM, wild.shotOutS]).toEqual([15, 0.8, 15, 35]);
  });

  it("le regole del 15 novembre 2026: ingresso in area col buco, niente tiro di chi difende, fase al limite", () => {
    const { entryGapS, shotHolderS, edgeMarginM } = DEFAULT_RULES;
    expect({ entryGapS, shotHolderS, edgeMarginM }).toEqual({ entryGapS: 2.5, shotHolderS: 3, edgeMarginM: 3 });
    const off = mergeRules({ entryGapS: 0, shotHolderS: 0, edgeMarginM: 0 });
    expect(changedRules(off)).toEqual({ entryGapS: 0, shotHolderS: 0, edgeMarginM: 0 });
    const wild = mergeRules({ entryGapS: 9, shotHolderS: 3.3, edgeMarginM: 20 });
    expect([wild.entryGapS, wild.shotHolderS, wild.edgeMarginM]).toEqual([5, 3.5, 8]);
    // Each is in the window of the rules, with its hint.
    const fields = RULE_GROUPS.flatMap((g) => g.fields);
    for (const key of ["entryGapS", "shotHolderS", "edgeMarginM"]) expect(fields.find((f) => f.key === key)?.hint, key).toContain("0 = ");
  });

  it("i predefiniti concordati: blocco basso sotto 28 m, alto da 45", () => {
    expect([DEFAULT_RULES.lineLowM, DEFAULT_RULES.lineHighM]).toEqual([28, 45]);
  });

  it("tiene le modifiche valide e scarta ciò che non è un numero", () => {
    const r = mergeRules({ lineLowM: 30, lineHighM: "alto", counterM: 25, fillLabels: false });
    expect(r.lineLowM).toBe(30);
    expect(r.lineHighM).toBe(DEFAULT_RULES.lineHighM);
    expect(r.counterM).toBe(25);
    expect(r.fillLabels).toBe(false);
    expect(isDefault(r)).toBe(false);
  });

  it("porta ogni valore dentro i suoi limiti e al suo passo", () => {
    const r = mergeRules({ pressPlayers: 99, minPhaseS: -5, minScore: 0.57, buildUpEndM: Number.NaN });
    expect(r.pressPlayers).toBe(10);
    expect(r.minPhaseS).toBe(3);
    expect(r.minScore).toBe(0.55);
    expect(r.buildUpEndM).toBe(DEFAULT_RULES.buildUpEndM);
    for (const f of RULE_GROUPS.flatMap((g) => g.fields)) expect(r[f.key]).toBeGreaterThanOrEqual(f.min);
  });

  it("le due scale restano in ordine", () => {
    expect(mergeRules({ lineLowM: 50, lineHighM: 40 }).lineLowM).toBeLessThan(40);
    expect(mergeRules({ buildUpEndM: 80, finalThirdStartM: 60 }).buildUpEndM).toBeLessThan(60);
    expect(ruleProblems({ ...DEFAULT_RULES, lineLowM: 50, lineHighM: 40 })).toHaveLength(1);
    expect(ruleProblems(DEFAULT_RULES)).toHaveLength(0);
  });

  it("salva solo ciò che la squadra ha cambiato", () => {
    expect(changedRules(DEFAULT_RULES)).toEqual({});
    expect(changedRules(mergeRules({ lineLowM: 30, fillLabels: false }))).toEqual({ lineLowM: 30, fillLabels: false });
    expect(mergeRules(changedRules(mergeRules({ lineLowM: 30 })))).toEqual(mergeRules({ lineLowM: 30 }));
  });

  it("riassume le proposte per fase, con i minuti", () => {
    const ev = (moment: string, attack: string, defense: string, start: number, end: number, labels = {}) =>
      ({ kind: "moment", moment, attack_phase: attack, defense_phase: defense, start, end, labels }) as unknown as TagEvent;
    const s = phaseSummary([
      ev("possesso", "costruzione_bassa", "blocco_basso", 0, 20, { pressione_avv: "libera" }),
      ev("possesso", "costruzione_bassa", "pressing_alto", 30, 50, { pressione_avv: "contrastata" }),
      ev("transizione", "contropiede", "ripiegamento", 60, 70),
      { kind: "event", moment: "", attack_phase: "", defense_phase: "", start: 5, end: 5, labels: {} } as unknown as TagEvent,
    ]);
    expect(s.total).toBe(3);
    expect(s.attack.costruzione_bassa).toEqual({ n: 2, seconds: 40 });
    expect(s.defense.pressing_alto).toEqual({ n: 1, seconds: 20 });
    expect(s.transitions.contropiede.n).toBe(1);
    expect(s.events).toEqual({});
    const withCode = phaseSummary([{ kind: "event", code: "tiro" }, { kind: "event", code: "tiro" }, { kind: "event", code: "cross" }] as unknown as TagEvent[]);
    expect(withCode.events).toEqual({ tiro: 2, cross: 1 });
    expect(withCode.total).toBe(0);
    expect(s.pressure).toEqual({ libera: 1, contrastata: 1 });
  });
});

describe("regole su due livelli (essenziali e Avanzate)", () => {
  const fields = RULE_GROUPS.flatMap((g) => g.fields);

  it("ogni regola ha un livello; le essenziali sono 6–10, con spiegazione e titolo breve del gruppo", () => {
    for (const f of fields) expect(["essential", "advanced"], f.key).toContain(f.level);
    const essentials = fields.filter((f) => f.level === "essential");
    expect(essentials.length).toBeGreaterThanOrEqual(6);
    expect(essentials.length).toBeLessThanOrEqual(10);
    expect(essentials.map((f) => f.key).sort()).toEqual(
      ["buildUpEndM", "counterM", "counterS", "finalThirdStartM", "lineHighM", "lineLowM", "minClipS", "pressPlayers", "pressZoneM"].sort(),
    );
    for (const f of essentials) expect(f.hint, f.key).toBeTruthy();
    for (const g of groupsAt(RULE_GROUPS, "essential")) expect(g.short, g.title).toBeTruthy();
    // Each rule is in exactly one of the two views.
    const shown = [...groupsAt(RULE_GROUPS, "essential"), ...groupsAt(RULE_GROUPS, "advanced")].flatMap((g) => g.fields.map((f) => f.key));
    expect(shown.sort()).toEqual(fields.map((f) => f.key).sort());
  });

  it("i livelli non cambiano i predefiniti (istantanea)", () => {
    expect(DEFAULT_RULES).toEqual({
      lineLowM: 28, lineHighM: 45, pressPlayers: 3, pressZoneM: 40, buildUpEndM: 35, finalThirdStartM: 70, minPhaseS: 10, minClipS: 8,
      minScore: 0.5, edgeMarginM: 3, possessionReachM: 2.5, counterM: 20, counterS: 9, transitionS: 10, transitionLeadS: 3,
      counterpressPlayers: 2, counterpressM: 6, fillLabels: true, pressurePlayers: 2, pressureM: 10, stopPlayerMs: 1.5, stopMinS: 4,
      stopStillS: 5, stopOutS: 3, shotMs: 12, shotRangeM: 35, shotGapS: 1.5, shotOutS: 40, shotCloseM: 12, shotHolderS: 3, crossDepthM: 30,
      crossWideM: 20, crossS: 1.6, crossGapS: 2.5, entryGapS: 2.5, directFromM: 45, directM: 30, directToM: 60, directS: 4, directTailS: 6,
    });
    expect(mergeRules()).toEqual(DEFAULT_RULES);
  });

  it("la ricerca nelle Avanzate filtra per etichetta, senza accenti né maiuscole", () => {
    const advanced = groupsAt(RULE_GROUPS, "advanced");
    const keys = (q: string) => searchGroups(advanced, q).flatMap((g) => g.fields.map((f) => f.key));
    expect(keys("")).toHaveLength(advanced.flatMap((g) => g.fields).length);
    expect(keys("CROSS")).toEqual(expect.arrayContaining(["crossDepthM", "crossGapS"]));
    expect(keys("cross")).not.toContain("shotMs");
    expect(keys("affidabilita")).toContain("minScore");
    expect(keys("riaggressione")).toEqual(["counterpressPlayers"]);
    // A short label («entro») is found through its group.
    expect(keys("diretto entro")).toContain("directS");
    expect(keys("nessuna regola così")).toEqual([]);
    // The essentials are not under «Avanzate».
    expect(keys("blocco basso")).not.toContain("lineLowM");
  });
});
