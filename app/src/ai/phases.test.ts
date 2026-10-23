import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { buildCodebook } from "../analysis/codebook";
import { inRanges, phaseOptions, phaseRanges, rangesLength } from "./phases";

const book = buildCodebook();
let n = 0;
const moment = (start: number, end: number, owner: "home" | "away", attack: string, defense = "", video = "v1"): TagEvent => ({
  id: `e${n++}`, video_id: video, kind: "moment", moment: "possesso", owner, attack_phase: attack, defense_phase: defense,
  code: "", at: null, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
});

const attackCodes = [...book.byId.values()].filter((c) => c.kind === "moment").map((c) => c.id);

describe("phase ranges", () => {
  const [a, b] = attackCodes;
  const events = [
    moment(0, 10, "home", a),
    moment(10, 20, "away", "", ""),
    moment(20, 30, "home", b),
    moment(30, 35, "home", a),
    moment(40, 40, "home", a), // still being recorded
    moment(50, 60, "home", a, "", "v2"),
  ];

  it("reads the phase from the analysed team's side", () => {
    expect(phaseRanges(events, "v1", "home", book, { momento: "FP", rowKey: null })).toEqual([[0, 10], [20, 35]]);
    expect(phaseRanges(events, "v1", "home", book, { momento: "FNP", rowKey: null })).toEqual([[10, 20]]);
    // Same tags, seen by the other team.
    expect(phaseRanges(events, "v1", "away", book, { momento: "FP", rowKey: null })).toEqual([[10, 20]]);
    expect(phaseRanges(events, "v1", "home", book, { momento: null, rowKey: null })).toBeNull();
  });

  it("narrows to one moment type", () => {
    const opts = phaseOptions(events, "v1", "home", book, "FP");
    expect(opts[0].count).toBe(2);
    const only = phaseRanges(events, "v1", "home", book, { momento: "FP", rowKey: opts[0].rowKey })!;
    expect(only).toEqual([[0, 10], [30, 35]]);
    expect(rangesLength(only)).toBe(15);
  });

  it("finds times inside ranges", () => {
    const r: [number, number][] = [[0, 10], [20, 35]];
    expect([5, 15, 20, 35, 36].map((t) => inRanges(r, t))).toEqual([true, false, true, true, false]);
  });
});
