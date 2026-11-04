import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { changedRules, DEFAULT_RULES, isDefault, mergeRules, phaseSummary, RULE_GROUPS, ruleProblems } from "./rules";

describe("regole delle fasi", () => {
  it("senza nulla di salvato valgono i predefiniti", () => {
    expect(mergeRules()).toEqual(DEFAULT_RULES);
    expect(mergeRules({})).toEqual(DEFAULT_RULES);
    expect(mergeRules("rotto")).toEqual(DEFAULT_RULES);
    expect(isDefault(mergeRules())).toBe(true);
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
    expect(s.pressure).toEqual({ libera: 1, contrastata: 1 });
  });
});
