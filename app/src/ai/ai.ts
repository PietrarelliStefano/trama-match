/** Reading the AI pre-analysis: samples by time, teams, heat maps. */
import type { AnalysisData, AnalysisInfo, AnalysisObject, AnalysisSample, TeamSide } from "../api/types";

export const PITCH_LENGTH = 105;
export const PITCH_WIDTH = 68;

/** The sample shown at video time t (nearest, if not further than one sample away). */
export function sampleAt(data: AnalysisData, t: number): AnalysisSample | null {
  const s = data.samples;
  if (!s.length) return null;
  let lo = 0;
  let hi = s.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const best = lo > 0 && Math.abs(s[lo - 1].t - t) < Math.abs(s[lo].t - t) ? s[lo - 1] : s[lo];
  return Math.abs(best.t - t) <= 1.5 / data.fps ? best : null;
}

/** Team of a detected object, or null for referees / unknown shirts. */
export function sideOf(obj: AnalysisObject, map: AnalysisInfo["team_map"]): TeamSide | null {
  const team = obj[2];
  if (team !== 0 && team !== 1) return null;
  return map[String(team) as "0" | "1"] ?? (team === 0 ? "home" : "away");
}

export function clusterColor(data: AnalysisData, cluster: 0 | 1): string {
  const bgr = data.teams.colors_bgr?.[cluster];
  if (!bgr) return cluster === 0 ? "#8fb8ff" : "#333333";
  const [b, g, r] = bgr;
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
}

export interface HeatOptions {
  side: TeamSide;
  from?: number;
  to?: number;
  /** Mirror so that the chosen team always attacks to the right. */
  attackRight?: boolean;
}

/** Seconds spent per 1×1 m cell. */
export function heatGrid(data: AnalysisData, map: AnalysisInfo["team_map"], opts: HeatOptions): Float32Array {
  const grid = new Float32Array(PITCH_LENGTH * PITCH_WIDTH);
  const dt = 1 / data.fps;
  const mirror = opts.attackRight ? attackDirection(data, map, opts.side) === "left" : false;
  for (const s of data.samples) {
    if ((opts.from != null && s.t < opts.from) || (opts.to != null && s.t > opts.to)) continue;
    for (const obj of s.objs) {
      const pos = obj[7];
      if (!pos || sideOf(obj, map) !== opts.side) continue;
      let x = pos[0];
      let y = pos[1];
      if (mirror) {
        x = PITCH_LENGTH - x;
        y = PITCH_WIDTH - y;
      }
      const cx = Math.min(PITCH_LENGTH - 1, Math.max(0, Math.floor(x)));
      const cy = Math.min(PITCH_WIDTH - 1, Math.max(0, Math.floor(y)));
      grid[cy * PITCH_LENGTH + cx] += dt;
    }
  }
  return grid;
}

/**
 * Which goal a team attacks in this video: as confirmed by the analyst, or
 * guessed from where its players stand on average (over a whole half a team
 * spends more time in its own half; short clips can fool it).
 */
export function attackDirection(data: AnalysisData, map: AnalysisInfo["team_map"], side: TeamSide): "left" | "right" {
  if (map.home_attacks) return side === "home" ? map.home_attacks : map.home_attacks === "left" ? "right" : "left";
  let sum = 0;
  let n = 0;
  for (const s of data.samples) {
    for (const obj of s.objs) {
      if (obj[7] && sideOf(obj, map) === side) {
        sum += obj[7][0];
        n += 1;
      }
    }
  }
  return n && sum / n > PITCH_LENGTH / 2 ? "left" : "right";
}

/** Separable box blur repeated three times ≈ gaussian, on the 105×68 grid. */
export function smooth(grid: Float32Array, radius = 2): Float32Array {
  let a = Float32Array.from(grid);
  let b = new Float32Array(a.length);
  const W = PITCH_LENGTH;
  const H = PITCH_WIDTH;
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let acc = 0;
        let n = 0;
        for (let k = -radius; k <= radius; k++) {
          const xx = x + k;
          if (xx >= 0 && xx < W) {
            acc += a[y * W + xx];
            n++;
          }
        }
        b[y * W + x] = acc / n;
      }
    }
    [a, b] = [b, a];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let acc = 0;
        let n = 0;
        for (let k = -radius; k <= radius; k++) {
          const yy = y + k;
          if (yy >= 0 && yy < H) {
            acc += a[yy * W + x];
            n++;
          }
        }
        b[y * W + x] = acc / n;
      }
    }
    [a, b] = [b, a];
  }
  return a;
}

/** Share of the analysable video with a usable result, for the reliability summary. */
export function reliability(info: AnalysisInfo): { calibrated: number; ball: number; positioned: number } | null {
  const s = info.stats;
  if (!s.analysable || !s.detections) return null;
  return {
    calibrated: (s.calibrated ?? 0) / s.analysable,
    ball: (s.with_ball ?? 0) / s.analysable,
    positioned: (s.positions ?? 0) / s.detections,
  };
}
