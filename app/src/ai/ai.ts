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

// ---------------------------------------------------------------------------
// Top-down replay: smooth positions between samples (5 per second).

interface TrackPoint {
  t: number;
  x: number;
  y: number;
}

export interface TopDownIndex {
  tracks: Map<number, { team: number; kind: number; pts: TrackPoint[] }>;
  ball: TrackPoint[];
  cuts: number[];
  fps: number;
}

export interface TopDownItem {
  id: number;
  team: number;
  kind: number;
  x: number;
  y: number;
  /** Out of the picture: last place it was seen. */
  ghost: boolean;
  trail: [number, number][];
}

/** Longest gap bridged by interpolation, and how long an unseen player is still shown. */
export const BRIDGE_S = 1.2;
export const GHOST_S = 4;

export function buildTopDown(data: AnalysisData): TopDownIndex {
  const tracks: TopDownIndex["tracks"] = new Map();
  const ball: TrackPoint[] = [];
  const cuts: number[] = [];
  for (const s of data.samples) {
    if (s.cut) cuts.push(s.t);
    for (const [id, kind, team, , , , , pos] of s.objs) {
      if (!pos || !id) continue;
      let tr = tracks.get(id);
      if (!tr) tracks.set(id, (tr = { team, kind, pts: [] }));
      tr.pts.push({ t: s.t, x: pos[0], y: pos[1] });
    }
    const b = s.ball?.[3];
    if (b) ball.push({ t: s.t, x: b[0], y: b[1] });
  }
  return { tracks, ball, cuts, fps: data.fps };
}

function cutBetween(cuts: number[], a: number, b: number): boolean {
  return cuts.some((c) => c > a && c <= b);
}

/** Index of the last point with t <= time (-1 if none). */
function lastBefore(pts: TrackPoint[], time: number): number {
  let lo = 0;
  let hi = pts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

function pointAt(pts: TrackPoint[], cuts: number[], time: number, ghostFor: number): { x: number; y: number; ghost: boolean; i: number } | null {
  const i = lastBefore(pts, time);
  if (i < 0) return null;
  const a = pts[i];
  const b = pts[i + 1];
  if (b && b.t - a.t <= BRIDGE_S && !cutBetween(cuts, a.t, b.t)) {
    const k = (time - a.t) / (b.t - a.t || 1);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, ghost: false, i };
  }
  const age = time - a.t;
  const seen = age <= 0.6; // still within the sample it was seen in
  if (seen) return { x: a.x, y: a.y, ghost: false, i };
  if (age <= ghostFor && !cutBetween(cuts, a.t, time)) return { x: a.x, y: a.y, ghost: true, i };
  return null;
}

/** Players and ball at time t, with the trail of the last `trail` seconds. */
export function topDownAt(index: TopDownIndex, time: number, trail = 2): { items: TopDownItem[]; ball: TopDownItem | null } {
  const items: TopDownItem[] = [];
  const trailOf = (pts: TrackPoint[], i: number, now: { x: number; y: number }): [number, number][] => {
    const out: [number, number][] = [];
    for (let j = i; j >= 0 && time - pts[j].t <= trail; j--) {
      if (j < i && (pts[j + 1].t - pts[j].t > BRIDGE_S || cutBetween(index.cuts, pts[j].t, pts[j + 1].t))) break;
      out.push([pts[j].x, pts[j].y]);
    }
    out.reverse();
    out.push([now.x, now.y]);
    return out;
  };
  for (const [id, tr] of index.tracks) {
    const p = pointAt(tr.pts, index.cuts, time, GHOST_S);
    if (!p) continue;
    items.push({ id, team: tr.team, kind: tr.kind, x: p.x, y: p.y, ghost: p.ghost, trail: p.ghost ? [] : trailOf(tr.pts, p.i, p) });
  }
  const bp = pointAt(index.ball, index.cuts, time, 0.6);
  const ball = bp ? { id: 0, team: -2, kind: 3, x: bp.x, y: bp.y, ghost: bp.ghost, trail: trailOf(index.ball, bp.i, bp) } : null;
  return { items, ball };
}
