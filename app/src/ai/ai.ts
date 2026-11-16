/** Reading the AI pre-analysis: samples by time, teams, heat maps. */
import type { AnalysisData, AnalysisInfo, AnalysisObject, AnalysisSample, TeamSide } from "../api/types";
import { inRanges } from "./phases";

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

const GOALKEEPER = 1;

/**
 * Team of a detected object, or null for referees / unknown shirts. A
 * goalkeeper belongs to the team defending the goal in his half, as soon as
 * the analyst has confirmed which way the teams attack.
 */
export function sideOf(obj: AnalysisObject, map: AnalysisInfo["team_map"]): TeamSide | null {
  const team = obj[2];
  if (team !== 0 && team !== 1) return null;
  const pos = obj[7];
  if (obj[1] === GOALKEEPER && pos && map.home_attacks) {
    const inLeftHalf = pos[0] < PITCH_LENGTH / 2;
    const homeDefendsLeft = map.home_attacks === "right";
    return inLeftHalf === homeDefendsLeft ? "home" : "away";
  }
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
  /** Only these sorted time ranges (e.g. the tagged FP moments). */
  ranges?: [number, number][] | null;
}

/** Seconds spent per 1×1 m cell. */
export function heatGrid(data: AnalysisData, map: AnalysisInfo["team_map"], opts: HeatOptions): Float32Array {
  const grid = new Float32Array(PITCH_LENGTH * PITCH_WIDTH);
  const dt = 1 / data.fps;
  const mirror = opts.attackRight ? attackDirection(data, map, opts.side) === "left" : false;
  for (const s of data.samples) {
    if ((opts.from != null && s.t < opts.from) || (opts.to != null && s.t > opts.to)) continue;
    if (opts.ranges && !inRanges(opts.ranges, s.t)) continue;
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
const directions = new WeakMap<AnalysisData, Map<string, "left" | "right">>();

/**
 * The goal `side` attacks (in the first half; alignHalves turns the second).
 * Confirmed by the analyst (`home_attacks`), else voted sample by sample: the
 * team whose outfield players stand nearer a goal defends it. Comparing the
 * two teams, not each with the halfway line: over a whole match both teams
 * average around the middle, and a small offset of the calibration put both
 * on the same side.
 */
export function attackDirection(data: AnalysisData, map: AnalysisInfo["team_map"], side: TeamSide): "left" | "right" {
  if (map.home_attacks) return side === "home" ? map.home_attacks : map.home_attacks === "left" ? "right" : "left";
  const key = `${map["0"]}|${map["1"]}`;
  let cache = directions.get(data);
  if (!cache) directions.set(data, (cache = new Map()));
  let home = cache.get(key);
  if (!home) {
    let votes = 0;
    let n = 0;
    let sum = 0;
    let count = 0;
    for (const s of data.samples) {
      const acc = { home: [0, 0], away: [0, 0] };
      for (const obj of s.objs) {
        const pos = obj[7];
        const team = pos && obj[1] === 0 ? sideOf(obj, map) : null;
        if (!team) continue;
        acc[team][0] += pos![0];
        acc[team][1] += 1;
        if (team === "home") {
          sum += pos![0];
          count += 1;
        }
      }
      if (acc.home[1] < 3 || acc.away[1] < 3) continue;
      n++;
      if (acc.home[0] / acc.home[1] > acc.away[0] / acc.away[1]) votes++;
    }
    // Home deeper on the right: it defends the right goal and attacks left.
    home = n ? (votes > n / 2 ? "left" : "right") : count && sum / count > PITCH_LENGTH / 2 ? "left" : "right";
    cache.set(key, home);
  }
  return side === "home" ? home : home === "left" ? "right" : "left";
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

/**
 * Drops the pitch positions of samples whose calibration is impossible:
 * players all squeezed into one spot, or most of them off the pitch. Analyses
 * made before the engine rejected such calibrations are full of them, and
 * wrong positions are worse than none for the 2D view, heat maps and proposals.
 * Returns how many samples were cleared.
 */
export function dropBadPositions(data: AnalysisData): number {
  let cleared = 0;
  for (const s of data.samples) {
    const players = s.objs.filter((o) => o[1] === 0 || o[1] === GOALKEEPER);
    if (players.length < 4) continue;
    const pos = players.map((o) => o[7]).filter((p): p is [number, number] => !!p);
    const spread = (v: number[]) => {
      const m = v.reduce((a, b) => a + b, 0) / v.length;
      return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
    };
    const collapsed = pos.length >= 4 && spread(pos.map((p) => p[0])) < 3 && spread(pos.map((p) => p[1])) < 3;
    const lost = pos.length < 0.5 * players.length;
    if (!collapsed && !lost) continue;
    cleared++;
    s.q = 0;
    for (const o of s.objs) {
      o[7] = null;
      if (o.length > 9) o[9] = null;
    }
    if (s.ball) s.ball[3] = null;
    delete s.ball_est;
    for (const b of s.ball_mid ?? []) b[4] = null;
  }
  return cleared;
}

/**
 * A whole match in one video: from the second half on the teams play the other
 * way, so their positions are turned round (x, y → 105 − x, 68 − y) as if they
 * had not changed ends. Attack direction, zones, proposals and heat maps then
 * hold for the whole match; the 2D view turns them back to match the picture.
 */
export function alignHalves(data: AnalysisData, secondHalf: number | null | undefined): AnalysisData {
  if (secondHalf == null) return data;
  const turn = (p: [number, number] | null): [number, number] | null => (p ? [PITCH_LENGTH - p[0], PITCH_WIDTH - p[1]] : null);
  return {
    ...data,
    samples: data.samples.map((s) =>
      s.t < secondHalf
        ? s
        : {
            ...s,
            // Objects of newer analyses also carry the confidence and the raw position ([8], [9]).
            objs: s.objs.map((o) =>
              (o.length > 8
                ? [o[0], o[1], o[2], o[3], o[4], o[5], o[6], turn(o[7]), o[8], turn(o[9] ?? null)]
                : [o[0], o[1], o[2], o[3], o[4], o[5], o[6], turn(o[7])]) as AnalysisObject,
            ),
            ball: s.ball ? [s.ball[0], s.ball[1], s.ball[2], turn(s.ball[3])] : null,
            ...(s.ball_est ? { ball_est: turn(s.ball_est)! } : {}),
            ...(s.ball_mid ? { ball_mid: s.ball_mid.map((b) => [b[0], b[1], b[2], b[3], turn(b[4])] as typeof b) } : {}),
          },
    ),
  };
}

/**
 * An analysis document as every view of it wants it: impossible positions dropped (`dropBadPositions`, in place)
 * and the second half of a whole-match video turned round (`alignHalves`). Used by Analisi and the report alike.
 */
export function prepareAnalysis(data: AnalysisData, secondHalf: number | null | undefined): AnalysisData {
  dropBadPositions(data);
  return alignHalves(data, secondHalf);
}

// ---------------------------------------------------------------------------
// Top-down replay: smooth positions between samples (5 per second).

interface TrackPoint {
  t: number;
  x: number;
  y: number;
  /** Continues the previous point: close in time, no cut, and a speed a player (or ball) can reach. */
  joined: boolean;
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
/** Faster than this between two samples is a tracking error (identity swap, projection jump), not a run. */
export const PLAYER_MAX_MS = 11;
export const BALL_MAX_MS = 40;

/** Marks which points continue the previous one, then evens out the jitter of the joined ones. */
function link(pts: TrackPoint[], cuts: number[], maxSpeed: number, smoothing: boolean): void {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dt = b.t - a.t;
    b.joined = dt > 0 && dt <= BRIDGE_S && !cutBetween(cuts, a.t, b.t) && Math.hypot(b.x - a.x, b.y - a.y) / dt <= maxSpeed;
  }
  if (!smoothing) return;
  // Weights 1-2-1 over three joined points; ends of a stretch stay where they were seen.
  const raw = pts.map((p) => [p.x, p.y]);
  for (let i = 1; i < pts.length - 1; i++) {
    if (!pts[i].joined || !pts[i + 1].joined) continue;
    pts[i].x = (raw[i - 1][0] + 2 * raw[i][0] + raw[i + 1][0]) / 4;
    pts[i].y = (raw[i - 1][1] + 2 * raw[i][1] + raw[i + 1][1]) / 4;
  }
}

/** Referees and assistants are left out: the view is about the two teams. */
export function buildTopDown(data: AnalysisData): TopDownIndex {
  const tracks: TopDownIndex["tracks"] = new Map();
  const ball: TrackPoint[] = [];
  const cuts: number[] = [];
  for (const s of data.samples) {
    if (s.cut) cuts.push(s.t);
    for (const [id, kind, team, , , , , pos] of s.objs) {
      if (!pos || !id || team === -3) continue;
      let tr = tracks.get(id);
      if (!tr) tracks.set(id, (tr = { team, kind, pts: [] }));
      tr.pts.push({ t: s.t, x: pos[0], y: pos[1], joined: false });
    }
    const b = s.ball?.[3];
    if (b) ball.push({ t: s.t, x: b[0], y: b[1], joined: false });
  }
  for (const tr of tracks.values()) link(tr.pts, cuts, PLAYER_MAX_MS, true);
  link(ball, cuts, BALL_MAX_MS, false);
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
  if (b?.joined) {
    const k = (time - a.t) / (b.t - a.t || 1);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, ghost: false, i };
  }
  const age = time - a.t;
  const seen = age <= 0.6; // still within the sample it was seen in
  if (seen) return { x: a.x, y: a.y, ghost: false, i };
  if (age <= ghostFor && !cutBetween(cuts, a.t, time)) return { x: a.x, y: a.y, ghost: true, i };
  return null;
}

/** Same team closer than this: one player seen twice (two detections, or a new track after leaving the picture). */
export const SAME_PLAYER_M = 1.0;
export const GHOST_NEAR_M = 4.0;

/** Drops duplicate dots in place: a faded dot near a live teammate, or two dots on top of each other. */
export function dedupe(items: TopDownItem[]): void {
  const drop = new Set<TopDownItem>();
  const score = (i: TopDownItem) => (i.ghost ? 0 : 1000) + i.trail.length;
  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) {
      const p = items[a];
      const q = items[b];
      if (p.team !== q.team || drop.has(p) || drop.has(q)) continue;
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      const limit = p.ghost !== q.ghost ? GHOST_NEAR_M : SAME_PLAYER_M;
      if (d < limit) drop.add(score(p) >= score(q) ? q : p);
    }
  }
  for (let i = items.length - 1; i >= 0; i--) if (drop.has(items[i])) items.splice(i, 1);
}

/** Players and ball at time t, with the trail of the last `trail` seconds. */
export function topDownAt(index: TopDownIndex, time: number, trail = 2): { items: TopDownItem[]; ball: TopDownItem | null } {
  const items: TopDownItem[] = [];
  const trailOf = (pts: TrackPoint[], i: number, now: { x: number; y: number }): [number, number][] => {
    const out: [number, number][] = [];
    for (let j = i; j >= 0 && time - pts[j].t <= trail; j--) {
      if (j < i && !pts[j + 1].joined) break;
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
  dedupe(items);
  const bp = pointAt(index.ball, index.cuts, time, 0.6);
  const ball = bp ? { id: 0, team: -2, kind: 3, x: bp.x, y: bp.y, ghost: bp.ghost, trail: trailOf(index.ball, bp.i, bp) } : null;
  return { items, ball };
}
