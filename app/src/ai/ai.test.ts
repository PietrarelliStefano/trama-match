import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject } from "../api/types";
import { attackDirection, heatGrid, reliability, sampleAt, sideOf, smooth } from "./ai";

const obj = (team: number, pos: [number, number] | null): AnalysisObject => [1, 0, team, 0.1, 0.1, 0.2, 0.3, pos];

function data(): AnalysisData {
  return {
    version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: [[200, 150, 90], [30, 30, 30]] },
    samples: [0, 0.2, 0.4, 0.6].map((t) => ({
      t, shot: "campo_largo", cut: t === 0, q: 0.8, ball: null,
      objs: [obj(0, [80, 30]), obj(1, [20, 40]), obj(-3, [50, 34])],
    })),
  };
}

describe("ai helpers", () => {
  it("finds the sample for a video time", () => {
    const d = data();
    expect(sampleAt(d, 0.31)?.t).toBe(0.4);
    expect(sampleAt(d, 0.29)?.t).toBe(0.2);
    expect(sampleAt(d, 5)).toBeNull();
  });

  it("maps shirt clusters to teams", () => {
    expect(sideOf(obj(0, null), { "0": "away", "1": "home" })).toBe("away");
    expect(sideOf(obj(1, null), {})).toBe("away");
    expect(sideOf(obj(-3, null), {})).toBeNull();
  });

  it("builds heat maps in seconds and mirrors by attack direction", () => {
    const d = data();
    const map = { "0": "home", "1": "away" } as const;
    const g = heatGrid(d, map, { side: "home" });
    expect(g[30 * 105 + 80]).toBeCloseTo(0.8);
    // Home players stand on the right: they attack to the left.
    expect(attackDirection(d, map, "home")).toBe("left");
    const mirrored = heatGrid(d, map, { side: "home", attackRight: true });
    expect(mirrored[(68 - 30 - 1) * 105 + (105 - 80 - 1)] + mirrored[(68 - 30) * 105 + (105 - 80)]).toBeGreaterThan(0);
    const away = heatGrid(d, map, { side: "away", from: 0.3 });
    expect(away[40 * 105 + 20]).toBeCloseTo(0.4);
  });

  it("smooths without losing mass in the middle", () => {
    const g = new Float32Array(105 * 68);
    g[34 * 105 + 52] = 9;
    const s = smooth(g, 1);
    expect(s[34 * 105 + 52]).toBeGreaterThan(0);
    expect(s[34 * 105 + 52]).toBeLessThan(9);
    expect(s.reduce((a, b) => a + b, 0)).toBeCloseTo(9, 0);
  });

  it("summarises reliability", () => {
    const info = { stats: { analysable: 200, calibrated: 180, with_ball: 120, detections: 1000, positions: 900 } } as never;
    expect(reliability(info)).toEqual({ calibrated: 0.9, ball: 0.6, positioned: 0.9 });
  });
});

describe("attack direction", () => {
  it("uses the direction confirmed by the analyst", () => {
    const d = data();
    expect(attackDirection(d, { "0": "home", "1": "away", home_attacks: "right" }, "home")).toBe("right");
    expect(attackDirection(d, { "0": "home", "1": "away", home_attacks: "right" }, "away")).toBe("left");
  });
});
