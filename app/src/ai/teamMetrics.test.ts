import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, AnalysisSample } from "../api/types";
import { handle } from "./analysisTasks";
import { syntheticMatch } from "./synthetic";
import { MIN_PLAYERS, meanOf, perSample, quantile, shapeOf, summarise, teamMetrics, type PerSample, type TeamMetrics } from "./teamMetrics";

/** A 4-4-2 seen from its own goal: back line at `line` m, midfield 20 m higher, forwards 40 m higher. */
function formation(line: number, width = 50): [number, number][] {
  const ys4 = [34 - width / 2, 34 - width / 6, 34 + width / 6, 34 + width / 2];
  return [
    ...ys4.map((y) => [line, y] as [number, number]),
    ...ys4.map((y) => [line + 20, y] as [number, number]),
    [line + 40, 28],
    [line + 40, 40],
  ];
}

interface Opts {
  seconds?: number;
  /** Outfield players of each team placed on the pitch (10 = all). */
  visible?: number;
  /** Who has the ball at time t ("home" | "away"). */
  ball?: (t: number) => "home" | "away";
  homeLine?: (t: number) => number;
  awayLine?: (t: number) => number;
  keepers?: boolean;
}

/**
 * Home (cluster 0) attacks right, away (cluster 1) left. Everybody sways sideways together (so play is never seen as
 * stopped), which leaves every measure unchanged; the ball sits at the feet of a forward of the team that has it.
 */
function match(o: Opts = {}): AnalysisData {
  const seconds = o.seconds ?? 600;
  const visible = o.visible ?? 10;
  const samples: AnalysisSample[] = [];
  for (let i = 0; i < seconds * 5; i++) {
    const t = i / 5;
    const sway = 6 * Math.sin(t / 2);
    const objs: AnalysisObject[] = [];
    const home = formation(o.homeLine?.(t) ?? 30).map(([d, y]) => [d, y + sway] as [number, number]);
    const away = formation(o.awayLine?.(t) ?? 40).map(([d, y]) => [105 - d, 68 - y - sway] as [number, number]);
    home.slice(0, visible).forEach((p, k) => objs.push([k, 0, 0, 0, 0, 0, 0, p]));
    away.slice(0, visible).forEach((p, k) => objs.push([100 + k, 0, 1, 0, 0, 0, 0, p]));
    if (o.keepers !== false) {
      objs.push([50, 1, 0, 0, 0, 0, 0, [3, 34]]);
      objs.push([150, 1, 1, 0, 0, 0, 0, [102, 34]]);
    }
    const owner = o.ball?.(t) ?? "home";
    const at = owner === "home" ? home[8] : away[8];
    samples.push({ t, shot: "campo_largo", cut: i === 0, q: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: [0.5, 0.5, 1, [at[0] + 0.5, at[1]]] });
  }
  return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
}

const MAP = { "0": "home", "1": "away" } as const;

function value(m: TeamMetrics, side: "home" | "away", phase: "in" | "out" | "all", metric: "line" | "length" | "width" | "compact" | "gap", half = 0) {
  return m.halves[half].teams[side][phase].values[metric];
}

describe("shapeOf", () => {
  it("measures a known 4-4-2", () => {
    const f = formation(30, 50);
    const out = shapeOf(f.map((p) => p[0]), f.map((p) => p[1]))!;
    expect(out[0]).toBeCloseTo(30); // back line
    expect(out[1]).toBeCloseTo(40); // length
    // y: 9, 9, 25.67, 25.67, 28, 40, 42.33, 42.33, 59, 59 → 10th–90th percentile.
    const ys = f.map((p) => p[1]).sort((a, b) => a - b);
    expect(out[2]).toBeCloseTo(quantile(ys, 0.9) - quantile(ys, 0.1));
    expect(out[4]).toBeCloseTo(20); // defence to midfield
    expect(out[3]).toBeGreaterThan(10);
  });

  it("gives nothing with fewer than the minimum of players", () => {
    const f = formation(30).slice(0, MIN_PLAYERS - 1);
    expect(shapeOf(f.map((p) => p[0]), f.map((p) => p[1]))).toBeNull();
  });

  it("is more compact for a team closer together", () => {
    const wide = formation(30, 60);
    const narrow = formation(30, 30);
    const a = shapeOf(wide.map((p) => p[0]), wide.map((p) => p[1]))!;
    const b = shapeOf(narrow.map((p) => p[0]), narrow.map((p) => p[1]))!;
    expect(b[3]).toBeLessThan(a[3]);
    expect(b[2]).toBeLessThan(a[2]);
  });
});

describe("teamMetrics", () => {
  it("reads line, length, width and gap of both teams, each from its own goal", () => {
    const m = teamMetrics(match(), MAP);
    expect(value(m, "home", "all", "line")).toBeCloseTo(30, 0);
    expect(value(m, "away", "all", "line")).toBeCloseTo(40, 0);
    expect(value(m, "home", "all", "length")).toBeCloseTo(40, 0);
    expect(value(m, "away", "all", "gap")).toBeCloseTo(20, 0);
    // The sideways sway moves everybody together: the width does not change.
    const f = formation(30);
    const ys = f.map((p) => p[1]).sort((a, b) => a - b);
    expect(value(m, "home", "all", "width")).toBeCloseTo(quantile(ys, 0.9) - quantile(ys, 0.1), 0);
    expect(m.coverage.home).toBeCloseTo(1);
  });

  it("leaves the goalkeepers out", () => {
    const withKeepers = teamMetrics(match(), MAP);
    const without = teamMetrics(match({ keepers: false }), MAP);
    expect(value(withKeepers, "home", "all", "line")).toBeCloseTo(value(without, "home", "all", "line")!, 1);
  });

  it("splits in and out of possession by who has the ball", () => {
    // Home has the ball in the first 5 minutes with a high line (45 m), then away has it and home drops to 25 m.
    const ball = (t: number) => (t < 300 ? "home" : "away");
    const m = teamMetrics(match({ ball, homeLine: (t) => (t < 300 ? 45 : 25) }), MAP);
    expect(value(m, "home", "in", "line")).toBeCloseTo(45, 0);
    expect(value(m, "home", "out", "line")).toBeCloseTo(25, 0);
    expect(value(m, "away", "out", "line")).toBeCloseTo(40, 0);
    expect(value(m, "away", "in", "line")).toBeCloseTo(40, 0);
  });

  it("gives no value where too few players are seen, and says the coverage", () => {
    const m = teamMetrics(match({ visible: MIN_PLAYERS - 1 }), MAP);
    expect(value(m, "home", "all", "line")).toBeNull();
    expect(m.coverage.home).toBe(0);
    expect(m.series.home.all.line.every((p) => p.value === null && p.scarce)).toBe(true);
    const ok = teamMetrics(match({ visible: MIN_PLAYERS }), MAP);
    expect(value(ok, "home", "all", "line")).toBeCloseTo(30, 0);
  });

  it("keeps the halves apart and follows the change over time", () => {
    // Whole match in one video, second half from 600 s; the line goes up from 30 to 50 m after the break.
    const data = match({ seconds: 1200, homeLine: (t) => (t < 600 ? 30 : 50) });
    const m = teamMetrics(data, MAP, { secondHalf: 600 });
    expect(m.halves.map((h) => h.label)).toEqual(["1° tempo", "2° tempo"]);
    expect(value(m, "home", "all", "line", 0)).toBeCloseTo(30, 0);
    expect(value(m, "home", "all", "line", 1)).toBeCloseTo(50, 0);
    // The rolling window never mixes the halves: the minute right after the break is already 50.
    const after = m.series.home.all.line.find((p) => p.t > 600)!;
    expect(after.value).toBeCloseTo(50, 0);
    const before = [...m.series.home.all.line].reverse().find((p) => p.t < 600)!;
    expect(before.value).toBeCloseTo(30, 0);
  });

  it("marks points with few seconds behind them as scarce", () => {
    const per: PerSample = {
      t: Float64Array.from({ length: 600 }, (_, i) => i / 5),
      values: { home: new Float64Array(600 * 5).fill(NaN), away: new Float64Array(600 * 5).fill(NaN) },
      phase: { home: new Int8Array(600), away: new Int8Array(600) },
      play: new Uint8Array(600).fill(1),
    };
    // Only 10 s measured (50 samples), in the first minute.
    for (let i = 0; i < 50; i++) per.values.home.set([30, 40, 35, 15, 20], i * 5);
    const m = summarise(per, 0.2, { windowS: 60, stepS: 60 });
    expect(m.series.home.all.line[0]).toMatchObject({ value: 30, seconds: 10, scarce: true });
    expect(m.series.home.all.line[1].value).toBeNull();
  });

  it("averages several halves weighted by the seconds measured", () => {
    const m = teamMetrics(match({ seconds: 1200, homeLine: (t) => (t < 600 ? 30 : 50) }), MAP, { secondHalf: 600 });
    expect(meanOf(m.halves, "home").all.values.line).toBeCloseTo(40, 0);
  });

  it("computes a whole match quickly, in the worker as on the page", () => {
    const data = syntheticMatch();
    teamMetrics(data, MAP, { secondHalf: 2800 }); // warm-up (the worker computes once per analysis)
    const started = performance.now();
    const m = teamMetrics(data, MAP, { secondHalf: 2800 });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(m.halves).toHaveLength(2);
    expect(value(m, "home", "in", "line")).not.toBeNull();
    expect(value(m, "home", "out", "line")).not.toBeNull();
    const out = handle({ type: "data", data, map: MAP, names: { home: "A", away: "B" } }, { type: "metrics", id: 3, secondHalf: 2800 });
    expect("metrics" in out && out.metrics.halves[0].teams.home.in.values.line).toBe(value(m, "home", "in", "line"));
    // Per sample: the possession phase is the same for the two teams, with opposite signs.
    const per = perSample(data, MAP);
    for (let i = 0; i < per.t.length; i += 97) expect(per.phase.home[i]).toBe(-per.phase.away[i] || 0);
  });
});

describe("phaseAverages (per il report)", async () => {
  const { phaseAverages } = await import("./teamMetrics");
  it("gives per-phase averages per half and for the match, limited to the intervals", () => {
    const ball = (t: number) => (t < 600 ? "home" : "away");
    const data = match({ seconds: 1200, ball, homeLine: (t) => (t < 600 ? 45 : 25) });
    const a = phaseAverages(data, MAP, "home", { secondHalf: 600 });
    expect(a.halves.map((h) => h.label)).toEqual(["1° tempo", "2° tempo"]);
    expect(a.halves[0].phases.in.values.line).toBeCloseTo(45, 0);
    expect(a.halves[1].phases.out.values.line).toBeCloseTo(25, 0);
    expect(a.match.in.values.line).toBeCloseTo(45, 0);
    expect(a.match.out.reliable).toBe(true);
    expect(a.coverage).toBeCloseTo(1);
    const part = phaseAverages(data, MAP, "home", { secondHalf: 600, intervals: [[700, 730]] });
    expect(part.match.in.samples).toBe(0);
    expect(part.match.out.seconds).toBe(30);
    expect(part.match.out.reliable).toBe(false);
    expect(phaseAverages(match({ visible: 7 }), MAP, "home").match.all.values.line).toBeNull();
  });
});
