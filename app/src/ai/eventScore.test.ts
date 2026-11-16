import { describe, expect, it } from "vitest";
import { eventScore, SCORE_MODELS, type ScoreType } from "./eventScore";
import { propose, scoreInputs } from "./proposals";
import { syntheticMatch } from "./synthetic";

const TYPES: ScoreType[] = ["tiro", "cross", "ingresso_area", "gioco_diretto", "transizione"];

describe("punteggio delle proposte di evento: probabilità di essere giuste", () => {
  it("è una probabilità a due decimali tra 0,01 e 0,99, e senza ingressi è la quota del tipo", () => {
    for (const type of TYPES) {
      const base = eventScore(type, {});
      expect(base).toBeGreaterThanOrEqual(0.01);
      expect(base).toBeLessThanOrEqual(0.99);
      expect(Math.round(base * 100)).toBeCloseTo(base * 100, 6);
      expect(base).toBeCloseTo(1 / (1 + Math.exp(-SCORE_MODELS[type].bias)), 2);
    }
    expect(eventScore("tiro", { over: 1e6 })).toBe(0.99);
    expect(eventScore("tiro", { central: 1e6 })).toBe(0.01);
  });

  it("tiro: più sicuro dal centro, dai piedi di un giocatore e più veloce; cross: più sicuro se la palla viaggia", () => {
    const shot = { central: 6, near: 0.5, over: 8 };
    const p = eventScore("tiro", shot);
    expect(p).toBeGreaterThan(0.85);
    expect(eventScore("tiro", { ...shot, central: 24 })).toBeLessThan(0.5);
    expect(eventScore("tiro", { ...shot, near: 4 })).toBeLessThan(p);
    expect(eventScore("tiro", { ...shot, over: 0 })).toBeLessThan(p);
    expect(eventScore("cross", { pace: 25 })).toBeGreaterThan(eventScore("cross", { pace: 9 }));
    // Inputs a model does not name, or that are not numbers, change nothing.
    expect(eventScore("tiro", { ...shot, seen: 1, sure: 0.2 })).toBe(p);
    expect(eventScore("tiro", { ...shot, over: NaN })).toBe(eventScore("tiro", { central: 6, near: 0.5 }));
  });

  it("i tipi senza ingressi che reggono hanno lo stesso punteggio per tutte le proposte", () => {
    for (const type of ["ingresso_area", "gioco_diretto", "transizione"] as const) {
      expect(SCORE_MODELS[type].weights).toEqual({});
      expect(eventScore(type, { seen: 0.1, sure: 0.2 })).toBe(eventScore(type, { seen: 1, sure: 1 }));
      expect(eventScore(type, {})).toBeGreaterThanOrEqual(0.85);
    }
  });

  it("ogni proposta di evento porta ciò su cui è stata valutata, e il punteggio è quello del modello", () => {
    const out = propose({ data: syntheticMatch(6000, 3), map: { "0": "home", "1": "away", home_attacks: "right" }, videoId: "v", names: { home: "A", away: "B" } });
    const typeOf = (e: (typeof out)[number]): ScoreType | null =>
      e.kind === "event" ? (e.code as ScoreType) : e.moment === "transizione" ? "transizione" : e.attack_phase === "gioco_diretto" ? "gioco_diretto" : null;
    let scoredEvents = 0;
    for (const e of out) {
      const type = typeOf(e);
      const inputs = scoreInputs(e);
      if (!type) {
        // Phases keep the score of before and carry no inputs.
        expect(inputs).toBeUndefined();
        continue;
      }
      scoredEvents++;
      expect(inputs!.type).toBe(type);
      expect(e.ai_score).toBe(eventScore(type, inputs!.x));
      expect(Object.values(inputs!.x).every((v) => Number.isFinite(v))).toBe(true);
      // Shown as before: by how well it was seen (minScore 0.5), whatever the probability.
      expect(inputs!.visibility).toBeGreaterThanOrEqual(0.5);
    }
    expect(scoredEvents).toBeGreaterThan(10);
  });
});
