import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { buildCodebook } from "../analysis/codebook";
import { withOriginal } from "./proposals";
import { benchmark, benchmarkEspn, changedTo, coverage, matchPairs, precision, quality, reviewedMinutes, timeShifts, verdict } from "./quality";

const book = buildCodebook();
const base = (over: Partial<TagEvent>): TagEvent => ({
  id: Math.random().toString(36).slice(2), video_id: "v1", kind: "moment", moment: "transizione", owner: "home",
  attack_phase: "contropiede", defense_phase: "", code: "", at: null, start: 10, end: 18, labels: {}, players: [],
  note: "", origin: "ai", status: "proposed", ...over,
});
const ai = (over: Partial<TagEvent> = {}, after: Partial<TagEvent> = {}) => ({ ...withOriginal(base(over)), ...after });

describe("AI quality", () => {
  it("judges each proposal by what the analyst did with it", () => {
    expect(verdict(ai())).toBe("attesa");
    expect(verdict(ai({}, { status: "rejected" }))).toBe("scartata");
    expect(verdict(ai({}, { status: "confirmed", start: 11 }))).toBe("giusta");
    expect(verdict(ai({}, { status: "confirmed", end: 25 }))).toBe("tempi");
    expect(verdict(ai({}, { status: "confirmed", attack_phase: "consolidamento" }))).toBe("corretta");
  });

  it("sums by type, counts what the AI missed and gives the share of right proposals", () => {
    const events = [
      ai({}, { status: "confirmed" }),
      ai({ start: 40, end: 48 }, { status: "confirmed", end: 52 }),
      ai({ start: 60, end: 68 }, { status: "rejected" }),
      ai({ start: 80, end: 88 }, { status: "confirmed", attack_phase: "consolidamento" }),
      base({ origin: "manual", status: "confirmed", start: 100, end: 108 }), // a counter-attack the AI did not see
      base({ origin: "manual", status: "confirmed", start: 81, end: 88, attack_phase: "consolidamento" }), // covered
      base({ origin: "manual", status: "confirmed", moment: "palla_inattiva", attack_phase: "corner", start: 120, end: 130 }), // never proposed
    ];
    const q = quality(events, "home", book);
    const counter = q.rows.find((r) => r.name === "Contropiede")!;
    expect(counter).toMatchObject({ giusta: 1, tempi: 1, scartata: 1, corretta: 1, mancata: 1 });
    expect(precision(counter)).toBeCloseTo(0.5);
    expect(q.rows.some((r) => r.name.startsWith("Corner"))).toBe(false);
    expect(q.total.giusta).toBe(1);
  });
});

describe("confronto con eventi esterni, uno a uno", () => {
  const shot = (at: number, over: Partial<TagEvent> = {}) => base({ kind: "event", moment: "", attack_phase: "", code: "tiro", at, start: at - 8, end: at + 3, ...over });

  it("abbina le coppie più vicine, ognuna una volta sola", () => {
    const pairs = matchPairs([10, 11, 30], [10.5, 31, 50], (a, b) => (Math.abs(a - b) <= 3 ? Math.abs(a - b) : null));
    expect(pairs).toEqual([[0, 0], [2, 1]]);
    // The closest pair wins, not the first in the list.
    expect(matchPairs([10, 12], [12.5], (a, b) => Math.abs(a - b))).toEqual([[1, 0]]);
    expect(matchPairs([], [1], () => 0)).toEqual([]);
  });

  it("due proposte attorno a un tiro vero: una sola è giusta", () => {
    const mine = [shot(100), shot(102.5), shot(200), shot(300, { owner: "away" })];
    const real = [shot(101, { origin: "import" }), shot(201, { origin: "import" }), shot(202, { origin: "import" }), shot(300, { origin: "import" }), base({ kind: "event", code: "cross", at: 5, origin: "import" })];
    const [row] = benchmark(mine, real, ["tiro", "cross", "ingresso_area"].slice(0, 1), book);
    // Counted many to many this was 3 right of 4 and 3 caught of 4: one to one, 2 and 2 (the away shot is another team's).
    expect(row).toMatchObject({ code: "tiro", real: 4, found: 4, right: 2, caught: 2 });
    // A code with nothing real is left out; another video is another match.
    expect(benchmark(mine, real, ["ingresso_area"], book)).toEqual([]);
    expect(benchmark([shot(101, { video_id: "v2" })], real, ["tiro"], book)[0]).toMatchObject({ right: 0, caught: 0 });
  });

  it("cronaca ESPN: un tiro della cronaca vale per una sola proposta", () => {
    const mine = [shot(100), shot(110), shot(118), shot(400)];
    const espn = [{ kind: "tiro_porta", side: "home", t: 105 }, { kind: "gol", side: "home", t: 420 }, { kind: "tiro_fuori", side: "away", t: 110 }, { kind: "cambio", side: "home", t: 100 }];
    expect(benchmarkEspn(mine, espn, "v1")).toMatchObject({ real: 3, found: 4, right: 2, caught: 2 });
    expect(benchmarkEspn(mine, [{ kind: "cambio", side: "home", t: 1 }], "v1")).toBeNull();
  });
});

describe("decisioni nel dettaglio (scripts/eval/decisions.ts)", () => {
  const events = [
    ai({}, { status: "confirmed", start: 12, end: 18 }),                                   // +2 s at the start
    ai({ start: 40, end: 48 }, { status: "confirmed", start: 44, end: 52 }),               // +4 / +4
    ai({ start: 60, end: 68 }, { status: "confirmed", start: 60, end: 66 }),               // 0 / −2
    ai({ start: 80, end: 88 }, { status: "confirmed", attack_phase: "consolidamento" }),
    ai({ start: 90, end: 98 }, { status: "confirmed", attack_phase: "consolidamento" }),
    ai({ start: 300, end: 308 }, { status: "rejected" }),
    ai({ start: 900, end: 908 }),                                                           // still waiting
    ai({ video_id: "v2", start: 5, end: 13 }),
  ];

  it("dice in cosa sono state cambiate le proposte", () => {
    expect(changedTo(events, "home", book)).toEqual([{ from: "Contropiede", to: expect.any(String), n: 2 }]);
    expect(changedTo(events, "home", book)[0].to).not.toBe("Contropiede");
  });

  it("dà la mediana degli spostamenti con il segno", () => {
    expect(timeShifts(events, "home", book)).toEqual([{ name: "Contropiede", n: 3, start: 2, end: 0 }]);
  });

  it("dice quanto della partita è stato rivisto", () => {
    const r = reviewedMinutes(events);
    expect(r.find((x) => x.video_id === "v1")).toEqual({ video_id: "v1", decided: 6, waiting: 1, minutes: (308 - 10) / 60 });
    expect(r.find((x) => x.video_id === "v2")).toEqual({ video_id: "v2", decided: 0, waiting: 1, minutes: 0 });
  });

  it("calcola la copertura", () => {
    expect(coverage({ giusta: 2, tempi: 1, mancata: 1 })).toBeCloseTo(0.75);
    expect(coverage({ giusta: 0, tempi: 0, mancata: 0 })).toBeNull();
  });
});
