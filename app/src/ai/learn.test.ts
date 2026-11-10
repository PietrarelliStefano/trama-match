import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { auc, examplesOf, fitLogistic, isChosen, learn, MIN_POSITIVES, probability, SIGNALS, tagsInSequences, type ClipSignals, type Example } from "./learn";
import type { CodeRanking } from "./patterns";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The analyst chooses clips with a good outcome from patterns that recur, and does not care about the rest.
const TRUE: ClipSignals = { outcome: 3, progression: 0, bypassed: 0, typicality: 0, recurrence: 4, patternEffectiveness: 0, residual: -2 };
const TRUE_BIAS = -3;

function synthetic(n: number, matches: number, seed = 11): Example[] {
  const r = rng(seed);
  const out: Example[] = [];
  for (let i = 0; i < n; i++) {
    const signals = Object.fromEntries(SIGNALS.map((k) => [k, k === "residual" ? r() - 0.5 : r()])) as ClipSignals;
    out.push({ matchId: `m${i % matches}`, key: "mo:possesso:costruzione_bassa:o", signals, chosen: r() < probability({ weights: TRUE, bias: TRUE_BIAS }, signals) });
  }
  return out;
}

describe("regressione logistica", () => {
  it("ritrova i pesi messi nei dati", () => {
    const ex = synthetic(4000, 5);
    const fit = fitLogistic(ex.map((e) => SIGNALS.map((k) => e.signals[k])), ex.map((e) => e.chosen), 0.0005, 1500);
    SIGNALS.forEach((k, j) => expect(Math.abs(fit.weights[j] - TRUE[k]), k).toBeLessThan(0.45));
    expect(Math.abs(fit.bias - TRUE_BIAS)).toBeLessThan(0.6);
  });

  it("AUC: 1 se separa, 0,5 a caso, pari merito a metà", () => {
    expect(auc([0.1, 0.2, 0.8, 0.9], [false, false, true, true])).toBe(1);
    expect(auc([0.9, 0.8, 0.2, 0.1], [false, false, true, true])).toBe(0);
    expect(auc([0.5, 0.5, 0.5, 0.5], [false, true, false, true])).toBe(0.5);
    expect(Number.isNaN(auc([0.1, 0.2], [true, true]))).toBe(true);
  });
});

describe("imparare dalle scelte dell'analista", () => {
  it("con abbastanza scelte: pesi nel verso giusto e AUC misurata lasciando fuori una partita alla volta", () => {
    const res = learn(synthetic(600, 4));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { model } = res;
    expect(model.examples).toBe(600);
    expect(model.positives).toBeGreaterThanOrEqual(MIN_POSITIVES);
    expect(model.validation).toBe("partita");
    expect(model.auc!).toBeGreaterThan(0.7);
    expect(model.weights.outcome).toBeGreaterThan(1);
    expect(model.weights.recurrence).toBeGreaterThan(1.5);
    expect(model.weights.residual).toBeLessThan(-0.5);
    expect(Math.abs(model.weights.bypassed)).toBeLessThan(1);
    const good: ClipSignals = { outcome: 1, progression: 0.5, bypassed: 0.5, typicality: 0.5, recurrence: 0.9, patternEffectiveness: 0.5, residual: 0 };
    const bad: ClipSignals = { ...good, outcome: 0, recurrence: 0 };
    expect(probability(model, good)).toBeGreaterThan(probability(model, bad) + 0.4);
    expect(res.message).toMatch(/^600 esempi, \d+ scelte · AUC 0,\d\d \(una partita fuori alla volta/);
  });

  it("due partite sole: 5 gruppi", () => {
    const res = learn(synthetic(500, 2));
    expect(res.ok && res.model.validation).toBe("k-fold");
  });

  it("con poche scelte si rifiuta e dice quante ne servono", () => {
    const few = synthetic(60, 3).map((e, i) => ({ ...e, chosen: i < 12 }));
    expect(learn(few)).toEqual({ ok: false, message: "Servono più scelte (12 su 30)", examples: 60, positives: 12 });
    expect(learn([])).toMatchObject({ ok: false, message: "Servono più scelte (0 su 30)" });
  });

  it("contano solo i codici dove qualcosa è stato scelto", () => {
    const ex = synthetic(300, 3);
    const untouched = synthetic(200, 3, 5).map((e) => ({ ...e, key: "mo:possesso:sviluppo_alto:o", chosen: false }));
    const res = learn([...ex, ...untouched]);
    expect(res.ok && res.model.examples).toBe(300);
  });

  it("scelte = segnalate «chiave» / «staff» o usate in un montaggio; esempi = importate accettate", () => {
    const ev = (id: string, extra: Partial<TagEvent> = {}): TagEvent => ({
      id, video_id: "v", kind: "moment", moment: "possesso", owner: "home", attack_phase: "costruzione_bassa", defense_phase: "", code: "", at: null,
      start: 0, end: 5, labels: {}, players: [], note: "", origin: "import", status: "confirmed", ...extra,
    });
    const used = tagsInSequences([{ items: [{ kind: "clip", event_id: "c" }, { kind: "card" }, { kind: "freeze", event_id: "" }] }, null, { items: "x" }]);
    expect([...used]).toEqual(["c"]);
    expect(isChosen(ev("a", { labels: { flag: ["chiave"] } }), used)).toBe(true);
    expect(isChosen(ev("b", { labels: { flag: ["staff"] } }), used)).toBe(true);
    expect(isChosen(ev("c"), used)).toBe(true);
    expect(isChosen(ev("d"), used)).toBe(false);
    const signals = Object.fromEntries(SIGNALS.map((k) => [k, 0.5])) as ClipSignals;
    const ranking = { key: "k", signals: { a: signals, d: signals, p: signals, m: signals, gone: signals } } as unknown as CodeRanking;
    const events = [ev("a", { labels: { flag: ["chiave"] } }), ev("d"), ev("p", { status: "proposed" }), ev("m", { origin: "manual", labels: { flag: ["chiave"] } })];
    expect(examplesOf("m1", [ranking], events, used).map((e) => [e.matchId, e.key, e.chosen])).toEqual([["m1", "k", true], ["m1", "k", false]]);
  });
});
