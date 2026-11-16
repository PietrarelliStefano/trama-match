import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, AnalysisSample } from "../api/types";
import { alignHalves, attackDirection, buildTopDown, dedupe, dropBadPositions, heatGrid, reliability, sampleAt, sideOf, smooth, topDownAt, type TopDownItem } from "./ai";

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
    // A goalkeeper near the left goal belongs to whoever defends it.
    const keeper: AnalysisObject = [7, 1, 0, 0, 0, 0, 0, [3, 34]];
    expect(sideOf(keeper, { "0": "home", "1": "away", home_attacks: "left" })).toBe("away");
    expect(sideOf(keeper, { "0": "home", "1": "away", home_attacks: "right" })).toBe("home");
    expect(sideOf(keeper, { "0": "home", "1": "away" })).toBe("home");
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

  it("compares the two teams, not each with the halfway line", () => {
    // A whole match: both teams average left of the middle (calibration offset), home nearer the right goal.
    const players = (team: number, xs: number[]) => xs.map((x, i): AnalysisObject => [team * 10 + i, 0, team, 0, 0, 0, 0, [x, 34]]);
    const d: AnalysisData = {
      version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null },
      samples: Array.from({ length: 20 }, (_, i) => ({
        t: i * 0.2, shot: "campo_largo" as const, cut: false, q: 1, ball: null,
        // One sample in twenty the other way round (a counter-attack).
        objs: [...players(1, i === 5 ? [30, 35, 40] : [45, 50, 55]), ...players(0, i === 5 ? [50, 55, 60] : [35, 40, 45])],
      })),
    };
    const map = { "0": "away", "1": "home" } as const;
    expect(attackDirection(d, map, "home")).toBe("left");
    expect(attackDirection(d, map, "away")).toBe("right");
  });
});

describe("duplicate dots", () => {
  const item = (id: number, team: number, x: number, ghost = false, trail = 3): TopDownItem => ({
    id, team, kind: 0, x, y: 30, ghost, trail: Array.from({ length: trail }, () => [x, 30] as [number, number]),
  });
  it("keeps one dot per player", () => {
    const items = [item(1, 0, 10), item(2, 0, 10.5, false, 1), item(3, 1, 10.2), item(4, 0, 13, true), item(5, 0, 40, true)];
    dedupe(items);
    // 2 is the same player as 1 (shorter track), 4 is 1 seen before leaving the picture; 3 is an opponent.
    expect(items.map((i) => i.id)).toEqual([1, 3, 5]);
  });
});

describe("top-down replay", () => {
  const track = (id: number, x: number): AnalysisObject => [id, 0, 0, 0, 0, 0, 0, [x, 30]];
  function moving(): AnalysisData {
    // Player 1 runs 1 m per sample, then leaves the picture after t = 0.8; player 2 appears after a cut.
    const samples = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 6, 6.2].map((t, i) => ({
      t, shot: "campo_largo" as const, cut: t === 6, q: 0.8,
      ball: t <= 0.4 ? ([0.5, 0.5, 0.9, [50 + i, 34]] as [number, number, number, [number, number]]) : null,
      objs: t <= 0.8 ? [track(1, 10 + i), [9, 2, -3, 0, 0, 0, 0, [50, 30]] as AnalysisObject] : t >= 6 ? [track(2, 70)] : [],
    }));
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }

  it("interpolates between samples and draws a trail", () => {
    const idx = buildTopDown(moving());
    const { items, ball } = topDownAt(idx, 0.3);
    expect(items).toHaveLength(1);
    expect(items[0].x).toBeCloseTo(11.5);
    expect(items[0].ghost).toBe(false);
    expect(items[0].trail[0][0]).toBe(10);
    expect(items[0].trail.at(-1)![0]).toBeCloseTo(11.5);
    expect(ball?.x).toBeCloseTo(51.5);
  });

  it("does not draw a trail across an impossible jump", () => {
    const data = moving();
    data.samples[3].objs[0][7] = [40, 30]; // 30 m in 0.2 s: a tracking error
    const idx = buildTopDown(data);
    const at = topDownAt(idx, 0.7).items[0];
    expect(at.trail.every(([x]) => x > 20)).toBe(true);
    expect(topDownAt(idx, 0.5).items[0].x).toBeLessThan(35); // no slide towards the jump either
  });

  it("keeps an unseen player faded for a while, never across a cut", () => {
    const idx = buildTopDown(moving());
    const later = topDownAt(idx, 2.5).items;
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ id: 1, x: 14, ghost: true });
    expect(topDownAt(idx, 5).items).toHaveLength(0);
    const afterCut = topDownAt(idx, 6.1).items;
    expect(afterCut.map((i) => i.id)).toEqual([2]);
    expect(topDownAt(idx, 1.5).ball).toBeNull();
  });
});

describe("bad calibrations", () => {
  it("clears the positions of samples with players squeezed into one spot or off the pitch", () => {
    const at = (id: number, p: [number, number] | null): AnalysisObject => [id, 0, 0, 0, 0, 0, 0, p];
    const good = [at(1, [10, 10]), at(2, [30, 40]), at(3, [50, 20]), at(4, [70, 60])];
    const squeezed = [1, 2, 3, 4, 5].map((i) => at(i, [13.85, 34.58]));
    const off = [at(1, [10, 10]), at(2, null), at(3, null), at(4, null)];
    const sample = (objs: AnalysisObject[]) => ({ t: 0, shot: "campo_largo" as const, cut: false, q: 1, objs, ball: [0.5, 0.5, 0.9, [13.85, 34.58]] as AnalysisSample["ball"] });
    const data: AnalysisData = { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples: [sample(good), sample(squeezed), sample(off)] };
    expect(dropBadPositions(data)).toBe(2);
    expect(data.samples[0].objs[0][7]).toEqual([10, 10]);
    expect(data.samples[1].objs.every((o) => o[7] === null)).toBe(true);
    expect(data.samples[1].ball![3]).toBeNull();
    expect(data.samples[2].q).toBe(0);
  });
});

describe("whole match in one video", () => {
  it("turns the second half round so the teams keep their ends", () => {
    const at = (t: number, x: number): AnalysisSample => ({
      t, shot: "campo_largo", cut: false, q: 1, objs: [[1, 0, 0, 0, 0, 0, 0, [x, 20]]], ball: [0.5, 0.5, 0.9, [x, 20]],
    });
    const data: AnalysisData = { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples: [at(10, 30), at(3000, 75)] };
    const out = alignHalves(data, 2950);
    expect(out.samples[0]).toBe(data.samples[0]);
    expect(out.samples[1].objs[0][7]).toEqual([30, 48]);
    expect(out.samples[1].ball![3]).toEqual([30, 48]);
    expect(data.samples[1].objs[0][7]).toEqual([75, 20]); // the original is left as it was
    expect(alignHalves(data, null)).toBe(data);
  });
});

describe("analyses with the fields added in November 2026", () => {
  // Objects with confidence and raw position, samples with calibration source, estimated ball and balls between samples.
  const sample = (t: number): AnalysisSample => ({
    t, shot: "campo_largo", cut: false, q: 1, cs: "l", al: 0.45,
    objs: [[1, 0, 0, 0.1, 0.1, 0.2, 0.3, [75, 20], 0.82, [75.6, 19.5]], [0, 0, 1, 0.3, 0.1, 0.4, 0.3, [40, 30], 0.4]],
    ball: null, ball_est: [70, 22], ball_mid: [[0.1, 0.5, 0.5, 0.6, [71, 23]]],
  });
  const doc = (): AnalysisData => ({ version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples: [sample(10), sample(3000)] });

  it("turns every position of the second half, the new ones too", () => {
    const data = doc();
    const out = alignHalves(data, 2950);
    const o = out.samples[1].objs[0];
    expect(o[7]).toEqual([30, 48]);
    expect(o[8]).toBe(0.82);
    expect(o[9]![0]).toBeCloseTo(29.4);
    expect(o[9]![1]).toBeCloseTo(48.5);
    expect(out.samples[1].objs[1]).toEqual([0, 0, 1, 0.3, 0.1, 0.4, 0.3, [65, 38], 0.4, null]);
    expect(out.samples[1].ball_est).toEqual([35, 46]);
    expect(out.samples[1].ball_mid![0]).toEqual([0.1, 0.5, 0.5, 0.6, [34, 45]]);
    expect(out.samples[1].cs).toBe("l");
    expect(data.samples[1].ball_est).toEqual([70, 22]); // the original is left as it was
  });

  it("reads them like the old ones in the views, and clears them with the bad positions", () => {
    const data = doc();
    expect(sideOf(data.samples[0].objs[0], { "0": "home", "1": "away" })).toBe("home");
    expect(dropBadPositions(data)).toBe(0);
    const squeezed: AnalysisSample = { ...sample(20), objs: [1, 2, 3, 4].map((i) => [i, 0, 0, 0, 0, 0, 0, [50, 30], 0.9, [50.2, 30.1]] as AnalysisObject) };
    const bad: AnalysisData = { ...data, samples: [squeezed] };
    expect(dropBadPositions(bad)).toBe(1);
    expect(squeezed.objs.every((o) => o[7] === null && o[9] === null)).toBe(true);
    expect(squeezed.ball_est).toBeUndefined();
    expect(squeezed.ball_mid![0][4]).toBeNull();
  });
});
