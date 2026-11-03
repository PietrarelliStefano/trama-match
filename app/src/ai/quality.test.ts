import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { buildCodebook } from "../analysis/codebook";
import { withOriginal } from "./proposals";
import { precision, quality, verdict } from "./quality";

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
