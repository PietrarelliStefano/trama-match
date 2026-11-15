/**
 * Tag proposals from the AI pre-analysis: possession, transitions and the
 * phase of play by pitch zone (docs/PROGETTAZIONE.md §6.6, rules).
 *
 * Proposals are ordinary neutral moments with origin "ai" and status
 * "proposed": they count as tags only once the analyst accepts them.
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "/home/user/matchmind/app/src/api/types";
import { newId } from "/home/user/matchmind/app/src/analysis/tagging";
import { formatTime } from "/home/user/matchmind/app/src/lib/format";
import { attackDirection, PITCH_LENGTH, PITCH_WIDTH, sideOf } from "/home/user/matchmind/app/src/ai/ai";
import { DEFAULT_RULES, mergeRules, type PhaseRules } from "/home/user/matchmind/app/src/ai/rules";
import type { LabelMap } from "/home/user/matchmind/app/src/api/types";

/** Ball within this distance of a player's feet: that player has it. */
export const TOUCH_M = 1.5;
/** Touches by the other team needed (within SWITCH_WINDOW_S) to change possession. */
export const SWITCH_TOUCHES = 2;
export const SWITCH_WINDOW_S = 1.2;
/** Stretches of non-play (replays, close-ups, other shots) longer than this break possession. */
export const GAP_S = 2;
/** Ball out of sight for longer than this: a change of possession then is not a recovery. */
export const BALL_LOST_S = 3;
/** Ball out of sight for longer than this: nothing is known, the possession ends there. */
export const BALL_GONE_S = 8;
/** A ball faster than this is travelling (pass, shot, clearance): passing near a player is not a touch. */
export const FLIGHT_MS = 12;
/**
 * Clip of a transition: from TRANSITION_LEAD_S before the recovery (how the ball was won)
 * to TRANSITION_S after it; a counter-attack runs until COUNTER_TAIL_S after the ball
 * reaches the final third, up to COUNTER_MAX_S. Shorter clips did not show the action.
 */
export const TRANSITION_LEAD_S = DEFAULT_RULES.transitionLeadS;
export const TRANSITION_S = DEFAULT_RULES.transitionS;
const COUNTER_TAIL_S = 4;
const COUNTER_MAX_S = 15;
/** A tactical clip shorter than this cannot be read: a shorter remainder joins the transition before it, or is not proposed. */
export const MIN_CLIP_S = DEFAULT_RULES.minClipS;
/** A transition never grows past this by taking in the rest of the possession. */
const TRANSITION_MAX_S = 18;
/** Kept for less than this and with no counter-attack, a recovery says nothing: no proposal. */
export const CONSOLIDATE_MIN_S = 6;
/** A second recovery by the same team this soon is the same action, not a new transition. */
export const SAME_ACTION_S = 15;
/** Most advanced players of a team, followed when the ball is not seen. */
const FRONT_PLAYERS = 3;
export const MIN_POSSESSION_S = 3;
/** A change of zone counts only if the ball stays there this long: no possession cut into short pieces. */
export const MIN_PHASE_S = DEFAULT_RULES.minPhaseS;
/** Proposals less sure than this (ball rarely seen, poor calibration, contested ball) are not shown. */
export const MIN_SCORE = DEFAULT_RULES.minScore;
/**
 * Counter-attack: from a recovery outside the final third, the ball advances
 * COUNTER_M towards goal and reaches the final third within COUNTER_S (tuned on
 * a whole match against ESPN's "fast break" shots: ~30 a match, not ~120).
 */
export const COUNTER_M = DEFAULT_RULES.counterM;
export const COUNTER_S = DEFAULT_RULES.counterS;
/** Without the ball in sight, the front line must get this much further forward. */
const COUNTER_FRONT_M = 25;
/** A ball "faster" than this from one sample to the next is a wrong detection, not a kick. */
const BALL_JUMP_MS = 35;
/** Players of the team that lost the ball, near it in the first seconds, for a counter-press. */
export const COUNTERPRESS_PLAYERS = DEFAULT_RULES.counterpressPlayers;
export const COUNTERPRESS_M = DEFAULT_RULES.counterpressM;
/** Defenders in the opponent's first 40 m for a high press. */
export const HIGH_PRESS_PLAYERS = DEFAULT_RULES.pressPlayers;

const PLAY = new Set(["campo_largo", "campo_medio"]);
const NAMES = ["terzo difensivo", "terzo centrale", "terzo offensivo"];

interface Touch {
  t: number;
  side: TeamSide;
}

export interface Possession {
  side: TeamSide;
  start: number;
  end: number;
  /** Won straight from the opponent (not after a stoppage). */
  won: boolean;
}

export interface ProposalContext {
  data: AnalysisData;
  map: AnalysisInfo["team_map"];
  videoId: string;
  names: Record<TeamSide, string>;
  /** Existing items: proposals are not made where the analyst already tagged, or rejected one. */
  existing?: TagEvent[];
  /** The club's own rules (Regole); what is missing is the default. */
  rules?: Partial<PhaseRules>;
}

const other = (s: TeamSide): TeamSide => (s === "home" ? "away" : "home");

/** Distance from the own goal line of the team attacking in direction `dir`. */
const depth = (x: number, dir: "left" | "right") => (dir === "right" ? x : PITCH_LENGTH - x);

/** First index of a list sorted by `t` whose t is >= a (or > a with `after`). */
function lowerBound(list: readonly { t: number }[], a: number, after = false): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (after ? list[mid].t <= a : list[mid].t < a) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index range [from, to) of the items with a <= t <= b, in a list sorted by `t` (samples, touches, ball path). */
export function span(list: readonly { t: number }[], a: number, b: number): [number, number] {
  return [lowerBound(list, a), lowerBound(list, b, true)];
}

/** The items with a <= t <= b of a list sorted by `t`, in order (as `filter` would give them). */
function within<T extends { t: number }>(list: readonly T[], a: number, b: number): T[] {
  const [i, j] = span(list, a, b);
  return list.slice(i, j);
}

function touches(ctx: ProposalContext): Touch[] {
  const out: Touch[] = [];
  let prev: { t: number; x: number; y: number } | null = null;
  for (const s of ctx.data.samples) {
    const ball = s.ball?.[3];
    if (!ball || !PLAY.has(s.shot)) continue;
    const last = prev;
    prev = { t: s.t, x: ball[0], y: ball[1] };
    if (last && s.t - last.t <= 0.5 && Math.hypot(ball[0] - last.x, ball[1] - last.y) / (s.t - last.t) > FLIGHT_MS) continue;
    let best: { d: number; side: TeamSide } | null = null;
    for (const obj of s.objs) {
      const pos = obj[7];
      const side = pos ? sideOf(obj, ctx.map) : null;
      if (!pos || !side) continue;
      const d = Math.hypot(pos[0] - ball[0], pos[1] - ball[1]);
      if (!best || d < best.d) best = { d, side };
    }
    if (best && best.d <= TOUCH_M) out.push({ t: s.t, side: best.side });
  }
  return out;
}

/**
 * Play stopped (foul, ball out, substitution, goal, injury): the players walk
 * (median speed under stopPlayerMs) and the ball stays put or is not seen,
 * for at least stopMinS. Tuned on a whole Serie A match against ESPN's
 * commentary: 54 of its 58 stoppages caught, 2 of its 35 shots inside a pause.
 * That finds the heart of each stoppage, not all of it (about a fifth of the match,
 * against some 40% of real dead time). The rest comes from the ball, when the club's
 * rules say so (docs/STATO.md, measured on open tracking made to look like a video):
 * - stopStillS: the ball lying still that long is a stoppage, whatever the players do;
 * - stopOutS: the ball last seen by a line (or heading over it) and then not seen
 *   that long went out: play is stopped from then until it is seen again (the ball is
 *   never detected beyond the lines, so these are the first seconds of the stoppage).
 */
export const STOP_PLAYER_MS = DEFAULT_RULES.stopPlayerMs;
export const STOP_BALL_M = 2;
export const STOP_MIN_S = DEFAULT_RULES.stopMinS;
/** A pause starts this much before the players slow down (the whistle comes first). */
const STOP_LEAD_S = 1;
/** "By a line": this close to it (m). Heading over it: there within OUT_AHEAD_S at the pace of the last step. */
const OUT_M = 3;
const OUT_AHEAD_S = 1.5;
const stopCache = new WeakMap<AnalysisData, Map<string, [number, number][]>>();

export function stoppages(data: AnalysisData, rules?: Partial<PhaseRules>): [number, number][] {
  const R = mergeRules(rules);
  const key = `${R.stopPlayerMs}|${R.stopMinS}|${R.stopStillS}|${R.stopOutS}|${PROTO.speed}|${PROTO.halfS}`;
  let cache = stopCache.get(data);
  if (!cache) stopCache.set(data, (cache = new Map()));
  const cached = cache.get(key);
  if (cached) return cached;
  const samples = data.samples;
  // Median speed of the outfield players, from each track's position about 1 s earlier.
  const speed: (number | null)[] = PROTO.speed !== "old" ? protoSpeed(data) : samples.map((s, i) => {
    let j = i - 1;
    while (j >= 0 && s.t - samples[j].t < 0.9) j--;
    const prev = samples[j];
    if (!prev || s.t - prev.t > 1.5) return null;
    const before = new Map<number, [number, number]>();
    for (const o of prev.objs) if (o[7] && o[1] === 0) before.set(o[0], o[7]);
    const v: number[] = [];
    for (const o of s.objs) {
      const p = o[7] && o[1] === 0 ? before.get(o[0]) : undefined;
      if (p) v.push(Math.hypot(o[7]![0] - p[0], o[7]![1] - p[1]) / (s.t - prev.t));
    }
    return v.length >= 6 ? median(v) : null;
  });
  const ball = plausible(samples.flatMap((s) => (s.ball?.[3] && PLAY.has(s.shot) ? [{ t: s.t, x: s.ball[3][0], y: s.ball[3][1] }] : [])));
  const dead: boolean[] = [];
  let bi = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = samples[i].t;
    const near: number[] = [];
    for (let j = i; j >= 0 && t - samples[j].t <= 1.5; j--) if (speed[j] != null) near.push(speed[j]!);
    for (let j = i + 1; j < samples.length && samples[j].t - t <= 1.5; j++) if (speed[j] != null) near.push(speed[j]!);
    const slow = near.length >= 3 && median(near) < R.stopPlayerMs;
    while (bi < ball.length && ball[bi].t < t - 1) bi++;
    let still = true;
    let n = 0;
    for (let j = bi; j < ball.length && ball[j].t <= t + 1; j++, n++) {
      if (Math.hypot(ball[j].x - ball[bi].x, ball[j].y - ball[bi].y) >= STOP_BALL_M) still = false;
    }
    dead.push(slow && (still || n < 3));
  }
  let runs: [number, number][] = [];
  samples.forEach((s, i) => {
    if (!dead[i]) return;
    const last = runs[runs.length - 1];
    if (last && s.t - last[1] <= GAP_S) last[1] = s.t;
    else runs.push([s.t, s.t]);
  });
  runs = runs.filter(([a, b]) => b - a >= R.stopMinS).map(([a, b]): [number, number] => [a - STOP_LEAD_S, b]);
  if (R.stopStillS > 0) runs.push(...stillBall(ball, R.stopStillS));
  if (R.stopOutS > 0) runs.push(...ballOut(ball, R.stopOutS));
  // One list, in order, the pauses that touch or nearly touch joined.
  runs.sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of runs) {
    const last = out[out.length - 1];
    if (last && a - last[1] <= GAP_S) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  cache.set(key, out);
  return out;
}

/** Stretches where the ball lies within STOP_BALL_M of where it was, for at least `min` seconds. */
function stillBall(ball: { t: number; x: number; y: number }[], min: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < ball.length; ) {
    let x = ball[i].x;
    let y = ball[i].y;
    let n = 1;
    let j = i + 1;
    // Against the mean so far: a detection that wobbles around a still ball does not end the stretch.
    while (j < ball.length && ball[j].t - ball[j - 1].t <= GAP_S && Math.hypot(ball[j].x - x / n, ball[j].y - y / n) < STOP_BALL_M) {
      x += ball[j].x;
      y += ball[j].y;
      n++;
      j++;
    }
    if (ball[j - 1].t - ball[i].t >= min) {
      // Rolling slowly to the spot is not yet lying on it: the stretch starts and ends within reach of where it lay.
      let from = i;
      let to = j - 1;
      while (from < to && Math.hypot(ball[from].x - x / n, ball[from].y - y / n) >= STOP_BALL_M) from++;
      while (to > from && Math.hypot(ball[to].x - x / n, ball[to].y - y / n) >= STOP_BALL_M) to--;
      if (ball[to].t - ball[from].t >= min) out.push([ball[from].t, ball[to].t]);
      i = j;
    } else i++;
  }
  return out;
}

/** The ball last seen by a line, or heading over it, then not seen for `min` seconds: out, until it is seen again. */
function ballOut(ball: { t: number; x: number; y: number }[], min: number): [number, number][] {
  const out: [number, number][] = [];
  const outside = (x: number, y: number) => x < OUT_M || x > PITCH_LENGTH - OUT_M || y < OUT_M || y > PITCH_WIDTH - OUT_M;
  for (let i = 0; i + 1 < ball.length; i++) {
    const a = ball[i];
    const next = ball[i + 1];
    if (next.t - a.t < min) continue;
    const prev = ball[i - 1];
    const dt = prev ? a.t - prev.t : 0;
    const heading = dt > 0 && dt <= 0.5 && outside(a.x + ((a.x - prev.x) / dt) * OUT_AHEAD_S, a.y + ((a.y - prev.y) / dt) * OUT_AHEAD_S);
    if (outside(a.x, a.y) || heading) out.push([a.t, next.t]);
  }
  return out;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/** Stretches of play: broken at cuts, at stoppages and where the picture shows no play for more than GAP_S. */
function playStretches(data: AnalysisData, rules?: Partial<PhaseRules>): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  let last = 0;
  const stops = stoppages(data, rules);
  let k = 0;
  for (const s of data.samples) {
    while (k < stops.length && stops[k][1] < s.t) k++;
    const stopped = k < stops.length && s.t >= stops[k][0];
    if (start !== null && stopped) {
      out.push([start, last]);
      start = null;
    }
    const play = PLAY.has(s.shot) && !stopped;
    if (start !== null && (s.cut || (play && s.t - last > GAP_S))) {
      out.push([start, last]);
      start = null;
    }
    if (play) {
      if (start === null) start = s.t;
      last = s.t;
    }
  }
  if (start !== null) out.push([start, last]);
  return out.filter(([a, b]) => b > a);
}

/**
 * Team possession: kept until the other team touches the ball SWITCH_TOUCHES
 * times close together.
 * - A short spell between two of the other team (a deflection, a wrong touch)
 *   is dropped, so one action is not proposed twice with a fake recovery.
 * - A change seen only after the ball was out of sight for BALL_LOST_S is not
 *   a recovery (the ball may have gone out), and a possession whose ball is
 *   then lost for good ends shortly after it was last seen.
 */
export function possessionsOld(ctx: ProposalContext): Possession[] {
  const all = touches(ctx);
  const seen = ctx.data.samples.filter((s) => s.ball?.[3] && PLAY.has(s.shot)).map((s) => ({ t: s.t }));
  // Samples are in time order: the last sighting at or before t is found by binary search.
  const lastSeen = (t: number) => {
    const i = lowerBound(seen, t, true) - 1;
    return i >= 0 ? seen[i].t : -Infinity;
  };
  const out: Possession[] = [];
  for (const [from, to] of playStretches(ctx.data, ctx.rules)) {
    const list = within(all, from, to);
    const raw: Possession[] = [];
    let current: Possession | null = null;
    for (let i = 0; i < list.length; i++) {
      const { t, side } = list[i];
      const before = lastSeen(t - 0.01);
      if (current && t - before > BALL_GONE_S) {
        current.end = Math.max(current.end, before + 1);
        raw.push(current);
        current = null;
      }
      if (current && side === current.side) {
        current.end = t;
        continue;
      }
      // A change needs a few touches by the same team, with none by the other in between.
      let n = 0;
      for (let j = i; j < list.length && list[j].t - t <= SWITCH_WINDOW_S; j++) {
        if (list[j].side !== side) break;
        n++;
      }
      if (n < SWITCH_TOUCHES) continue;
      const visible = t - before <= BALL_LOST_S;
      if (current) {
        current.end = visible ? t : Math.min(t, Math.max(current.end, before + 1));
        raw.push(current);
      }
      current = { side, start: current || raw.length ? t : Math.max(from, t), end: t, won: !!current && visible };
    }
    if (current) {
      const last = lastSeen(to);
      current.end = to - last > BALL_LOST_S ? Math.max(current.end, last + 1) : to;
      raw.push(current);
    }
    const kept: Possession[] = [];
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i];
      const prev = kept[kept.length - 1];
      const flicker = p.end - p.start < MIN_POSSESSION_S && prev && raw[i + 1]?.side === prev.side;
      if (flicker) continue;
      if (prev && prev.side === p.side) prev.end = p.end;
      else kept.push({ ...p });
    }
    out.push(...kept);
  }
  return out;
}

interface Window {
  ball: { t: number; x: number; y: number }[];
  q: number;
  seen: number;
}

function window(data: AnalysisData, a: number, b: number): Window {
  const ball: Window["ball"] = [];
  let q = 0;
  let n = 0;
  const [from, to] = span(data.samples, a, b);
  for (let i = from; i < to; i++) {
    const s = data.samples[i];
    n++;
    q += s.q;
    const p = s.ball?.[3];
    if (p && PLAY.has(s.shot)) ball.push({ t: s.t, x: p[0], y: p[1] });
  }
  return { ball, q: n ? q / n : 0, seen: n ? ball.length / n : 0 };
}

/** The ball's path without the jumps of wrong detections. */
export function plausible<T extends { t: number; x: number; y: number }>(ball: T[]): T[] {
  const out: T[] = [];
  for (const b of ball) {
    const last = out[out.length - 1];
    if (last && b.t - last.t < 1 && Math.hypot(b.x - last.x, b.y - last.y) / (b.t - last.t) > BALL_JUMP_MS) continue;
    out.push(b);
  }
  return out;
}

function score(w: Window, clarity: number): number {
  return Math.round(Math.min(1, Math.max(0, 0.4 * w.seen + 0.3 * Math.min(1, w.q) + 0.3 * clarity)) * 100) / 100;
}

/** Players of `side` within `radius` m of the ball, averaged over the samples of [a, b]. */
function playersNearBall(ctx: ProposalContext, side: TeamSide, a: number, b: number, radius: number): number {
  let total = 0;
  let n = 0;
  const [from, to] = span(ctx.data.samples, a, b);
  for (let i = from; i < to; i++) {
    const s = ctx.data.samples[i];
    const ball = s.ball?.[3];
    if (!ball) continue;
    n++;
    for (const obj of s.objs) {
      const pos = obj[7];
      if (pos && sideOf(obj, ctx.map) === side && Math.hypot(pos[0] - ball[0], pos[1] - ball[1]) <= radius) total++;
    }
  }
  return n ? total / n : 0;
}

/** Average number of `side` players deeper than `limit` m into the opponent's half (from their goal line). */
function playersHigh(ctx: ProposalContext, side: TeamSide, a: number, b: number, opponentDir: "left" | "right", limit: number): number {
  let total = 0;
  let n = 0;
  const [from, to] = span(ctx.data.samples, a, b);
  for (let i = from; i < to; i++) {
    const s = ctx.data.samples[i];
    if (!s.H) continue;
    n++;
    for (const obj of s.objs) {
      const pos = obj[7];
      if (pos && sideOf(obj, ctx.map) === side && depth(pos[0], opponentDir) < limit) total++;
    }
  }
  return n ? total / n : 0;
}

/**
 * Height of the block of `side` in [a, b]: the mean distance from its own goal of its 4 deepest outfield players,
 * as the median of the samples. Null when too few players are seen for it to mean anything.
 */
export function blockLine(ctx: ProposalContext, side: TeamSide, a: number, b: number, ownDir: "left" | "right"): number | null {
  const means: number[] = [];
  const [from, to] = span(ctx.data.samples, a, b);
  for (let i = from; i < to; i++) {
    const s = ctx.data.samples[i];
    if (!PLAY.has(s.shot)) continue;
    const depths: number[] = [];
    for (const obj of s.objs) {
      const pos = obj[7];
      if (pos && obj[1] === 0 && sideOf(obj, ctx.map) === side) depths.push(depth(pos[0], ownDir));
    }
    if (depths.length < 6) continue;
    depths.sort((x, y) => x - y);
    means.push((depths[0] + depths[1] + depths[2] + depths[3]) / 4);
  }
  return means.length >= 3 ? median(means) : null;
}

/** Start of the stretch of play containing t. */
function stretchStart(stretches: [number, number][], t: number): number {
  return stretches.find(([a, b]) => t >= a && t <= b)?.[0] ?? t;
}

/** End of the stretch of play containing t. */
function stretchEnd(stretches: [number, number][], t: number): number {
  return stretches.find(([a, b]) => t >= a && t <= b)?.[1] ?? t;
}

/**
 * How far forward (m) the team's FRONT_PLAYERS most advanced players got
 * within [a, b], from where they were in the first second.
 */
function frontGain(ctx: ProposalContext, side: TeamSide, a: number, b: number, dir: "left" | "right"): number {
  let first: number | null = null;
  let best = -Infinity;
  const [from, to] = span(ctx.data.samples, a, b);
  for (let i = from; i < to; i++) {
    const s = ctx.data.samples[i];
    if (!PLAY.has(s.shot)) continue;
    const depths = s.objs
      .filter((o) => o[7] && sideOf(o, ctx.map) === side)
      .map((o) => depth(o[7]![0], dir))
      .sort((x, y) => y - x);
    if (!depths.length) continue;
    const top = depths.slice(0, FRONT_PLAYERS);
    const front = top.reduce((x, y) => x + y, 0) / top.length;
    if (first === null && s.t <= a + 1) first = front;
    best = Math.max(best, front);
  }
  return first === null || best === -Infinity ? 0 : best - first;
}

function moment(ctx: ProposalContext, fields: Partial<TagEvent> & Pick<TagEvent, "moment" | "owner" | "start" | "end">): TagEvent {
  return withOriginal({
    id: newId(), video_id: ctx.videoId, kind: "moment", attack_phase: "", defense_phase: "", code: "", at: null,
    labels: {}, players: [], note: "", origin: "ai", status: "proposed", ai_score: null, ai_reason: "",
    ...fields,
    start: Math.round(fields.start * 1000) / 1000,
    end: Math.round(fields.end * 1000) / 1000,
  });
}

/** Keeps a copy of what the AI proposed, so its quality can be measured after the analyst's edits. */
export function withOriginal(e: TagEvent): TagEvent {
  const { kind, moment: m, owner, attack_phase, defense_phase, code, start, end } = e;
  return { ...e, ai_original: { kind, moment: m, owner, attack_phase, defense_phase, code, start, end } };
}

/** Zone (0 own third, 1 middle, 2 final third) of the ball for the team attacking `dir`, smoothed over ~2 s. */
function zones(w: Window, dir: "left" | "right", R: PhaseRules): { t: number; zone: number }[] {
  const raw = w.ball.map((b) => {
    const d = depth(b.x, dir);
    return { t: b.t, zone: d < R.buildUpEndM ? 0 : d < R.finalThirdStartM ? 1 : 2 };
  });
  // The ball's samples are in time order: the ±1 s neighbourhood is a window sliding along them.
  const counts = [0, 0, 0];
  let lo = 0;
  let hi = 0;
  return raw.map((r) => {
    while (hi < raw.length && raw[hi].t - r.t <= 1) counts[raw[hi++].zone]++;
    while (lo < hi && r.t - raw[lo].t > 1) counts[raw[lo++].zone]--;
    return { t: r.t, zone: counts.indexOf(Math.max(...counts)) };
  });
}

/** Runs of the same zone, the short ones merged into their neighbour. */
function zoneRuns(z: { t: number; zone: number }[], a: number, b: number, R: PhaseRules): { start: number; end: number; zone: number }[] {
  const runs: { start: number; end: number; zone: number }[] = [];
  for (const p of z) {
    const last = runs[runs.length - 1];
    if (last && last.zone === p.zone) last.end = p.t;
    else {
      if (last) last.end = p.t;
      runs.push({ start: p.t, end: p.t, zone: p.zone });
    }
  }
  if (!runs.length) return [];
  runs[0].start = a;
  runs[runs.length - 1].end = b;
  for (let i = 0; i < runs.length; ) {
    if (runs.length > 1 && runs[i].end - runs[i].start < R.minPhaseS) {
      const into = i > 0 ? i - 1 : i + 1;
      runs[into].start = Math.min(runs[into].start, runs[i].start);
      runs[into].end = Math.max(runs[into].end, runs[i].end);
      runs.splice(i, 1);
      i = 0;
    } else i++;
  }
  // Neighbours with the same zone after merging.
  for (let i = runs.length - 1; i > 0; i--) {
    if (runs[i].zone === runs[i - 1].zone) {
      runs[i - 1].end = runs[i].end;
      runs.splice(i, 1);
    }
  }
  return runs;
}

const ATTACK = ["costruzione_bassa", "sviluppo_medio", "sviluppo_alto"];

function covered(existing: TagEvent[], videoId: string, a: number, b: number): boolean {
  let overlap = 0;
  for (const e of existing) {
    if (e.video_id !== videoId || e.kind !== "moment" || e.end <= e.start) continue;
    if (e.status === "proposed") continue;
    overlap += Math.max(0, Math.min(b, e.end) - Math.max(a, e.start));
  }
  return overlap > 0.5 * (b - a);
}

export function propose(ctx: ProposalContext): TagEvent[] {
  const R = mergeRules(ctx.rules);
  const dir = { home: attackDirection(ctx.data, ctx.map, "home"), away: attackDirection(ctx.data, ctx.map, "away") };
  const out: TagEvent[] = [];
  const all = touches(ctx);
  const list = possessions(ctx);
  const stretches = playStretches(ctx.data, ctx.rules);
  const lastTransition: Partial<Record<TeamSide, number>> = {};
  /** The recovery behind each transition (its index in `out`): the clip starts before it. */
  const recoveries: { t: number; at: number }[] = [];
  for (const p of list) {
    if (p.end - p.start < MIN_POSSESSION_S && !p.won) continue;
    const owner = p.side;
    const them = other(owner);
    const mine = within(all, p.start, p.end);
    const clarity = mine.length ? mine.filter((x) => x.side === owner).length / mine.length : 0;
    let from = p.start;

    if (p.won) {
      // The transition is read over a fixed window, not up to where the ball was last
      // seen: in a counter-attack the camera often loses the ball.
      const next = list.find((q) => q.start > p.start && q.side !== owner);
      const limit = Math.min(next ? next.start : Infinity, stretchEnd(stretches, p.start));
      let end = Math.min(p.start + R.transitionS, limit);
      const lastSame = lastTransition[owner];
      if (end - p.start >= 1 && !(lastSame !== undefined && p.start - lastSame < SAME_ACTION_S)) {
        // A counter-attack is quick: the ball must reach the final third within its first seconds,
        // read on the ball's plausible path (jumps of wrong detections dropped).
        const quick = Math.min(p.start + R.counterS, limit);
        const path = plausible(window(ctx.data, p.start, quick).ball);
        const start = path.length ? depth(path[0].x, dir[owner]) : 0;
        const reach = path.find((b) => depth(b.x, dir[owner]) >= R.finalThirdStartM);
        const ballAdvance = path.length ? Math.max(...path.map((b) => depth(b.x, dir[owner]))) - start : 0;
        const frontAdvance = frontGain(ctx, owner, p.start, quick, dir[owner]);
        const counter = path.length >= 3
          ? start < R.finalThirdStartM - 10 && ballAdvance >= R.counterM && !!reach
          : frontAdvance >= COUNTER_FRONT_M;
        const near = playersNearBall(ctx, them, p.start, p.start + 2, R.counterpressM);
        const press = near >= R.counterpressPlayers;
        // Consolidation means keeping the ball: a recovery lost again at once is neither.
        if (counter || end - p.start >= CONSOLIDATE_MIN_S) {
          if (counter && reach) end = Math.min(Math.max(end, reach.t + COUNTER_TAIL_S), p.start + COUNTER_MAX_S, limit);
          // The rest of a short possession is part of the same action.
          // The lead never runs into a moment the analyst already tagged.
          const clipStart = Math.max(p.start - R.transitionLeadS, stretchStart(stretches, p.start),
            ...(ctx.existing ?? []).filter((e) => e.video_id === ctx.videoId && e.kind === "moment" && e.status !== "proposed" && e.end <= p.start + 0.5).map((e) => Math.min(e.end, p.start)));
          if (p.end > end && p.end - end < R.minClipS && p.end - clipStart <= TRANSITION_MAX_S) end = p.end;
          const w = window(ctx.data, p.start, end);
          lastTransition[owner] = p.start;
          recoveries.push({ t: p.start, at: out.length });
          out.push(moment(ctx, {
            moment: "transizione", owner, start: clipStart, end,
            attack_phase: counter ? "contropiede" : "consolidamento",
            defense_phase: press ? "riaggressione" : "ripiegamento",
            ai_score: score(w, 1),
            ai_reason: `Recupero di ${ctx.names[owner]} a ${formatTime(p.start)} (la clip parte ${Math.round(p.start - clipStart)} s prima): in ${Math.round(quick - p.start)} s ` +
              `palla avanzata di ${Math.max(0, Math.round(ballAdvance))} m` +
              (reach ? `, nell'ultimo terzo dopo ${Math.round(reach.t - p.start)} s` : ", senza arrivare all'ultimo terzo") +
              `; giocatori più avanzati di ${Math.max(0, Math.round(frontAdvance))} m; ` +
              `${near.toFixed(1).replace(".", ",")} giocatori di ${ctx.names[them]} entro ${R.counterpressM} m dalla palla nei primi 2 s`,
          }));
        }
      }
      from = Math.max(from, end);
    }

    if (p.end - from < R.minClipS) continue;
    const w = window(ctx.data, from, p.end);
    for (const run of zoneRuns(zones(w, dir[owner], R), from, p.end, R)) {
      const rw = window(ctx.data, run.start, run.end);
      // The block of the team without the ball: by the height of its line, not by where the ball is.
      const high = playersHigh(ctx, them, run.start, run.end, dir[owner], R.pressZoneM);
      const line = blockLine(ctx, them, run.start, run.end, dir[them]);
      let defense: string;
      let detail: string;
      if (line !== null) {
        defense = line >= R.lineHighM ? (high >= R.pressPlayers ? "pressing_alto" : "blocco_medio") : line >= R.lineLowM ? "blocco_medio" : "blocco_basso";
        detail = `; linea di ${ctx.names[them]} a ${Math.round(line)} m dalla propria porta, ${high.toFixed(1).replace(".", ",")} giocatori nei primi ${R.pressZoneM} m avversari`;
      } else {
        // Too few players seen to measure the line: where the ball is says it roughly, as before.
        defense = run.zone === 0 && high >= R.pressPlayers ? "pressing_alto" : ["blocco_medio", "blocco_medio", "blocco_basso"][run.zone];
        detail = "; linea difensiva non misurabile (pochi giocatori visti), fase dedotta dalla zona della palla";
      }
      const labels: LabelMap = {};
      if (R.fillLabels && run.zone < 2) {
        const near = playersNearBall(ctx, them, run.start, run.end, R.pressureM);
        labels.pressione_avv = near >= R.pressurePlayers ? "contrastata" : "libera";
        detail += `; pressione sul portatore: ${near.toFixed(1).replace(".", ",")} avversari entro ${R.pressureM} m (${labels.pressione_avv})`;
      }
      out.push(moment(ctx, {
        moment: "possesso", owner, start: run.start, end: run.end,
        attack_phase: ATTACK[run.zone], defense_phase: defense, labels,
        ai_score: score(rw, clarity),
        ai_reason: `Palla a ${ctx.names[owner]} (${Math.round(clarity * 100)}% dei tocchi), nel ${NAMES[run.zone]} per ${Math.round(run.end - run.start)} s; ` +
          `palla vista nel ${Math.round(rw.seen * 100)}% del tempo${detail}`,
      }));
    }
  }
  if (R.directS > 0) {
    for (const d of longBalls(ctx, dir, list, R)) {
      // A long ball inside a counter-attack is that counter-attack: not proposed twice.
      if (out.some((e) => e.attack_phase === "contropiede" && d.kick.t >= e.start && d.kick.t <= e.end)) continue;
      const start = Math.max(d.kick.t - DIRECT_LEAD_S, stretchStart(stretches, d.kick.t));
      let end = Math.min(d.land.t + R.directTailS, stretchEnd(stretches, d.kick.t));
      // The other team wins it: the long ball's clip runs up to the recovery and the transition starts there,
      // without its lead (how the ball was won is this clip).
      for (const r of recoveries) {
        const tr = out[r.at];
        if (tr.start <= start || tr.start >= end) continue;
        end = Math.min(end, Math.max(r.t, d.land.t));
        if (tr.start < end) {
          tr.start = Math.round(Math.min(end, tr.end) * 1000) / 1000;
          if (tr.ai_original) tr.ai_original = { ...tr.ai_original, start: tr.start };
        }
      }
      if (end - start < R.minClipS / 2) continue;
      // The phases around it make room: the long ball is its own moment.
      for (const e of [...out]) {
        if (e.moment !== "possesso" || e.end <= start || e.start >= end) continue;
        if (e.start < start) {
          if (e.end - end >= R.minClipS) out.push(moment(ctx, { ...e, id: newId(), start: end, end: e.end }));
          e.end = Math.round(start * 1000) / 1000;
        } else e.start = Math.round(Math.min(end, e.end) * 1000) / 1000;
        if (e.ai_original) e.ai_original = { ...e.ai_original, start: e.start, end: e.end };
      }
      const labels: LabelMap = {};
      const first = all[lowerBound(all, d.land.t - 0.2)];
      const duel = first && first.t <= d.land.t + DIRECT_DUEL_S ? first.side : null;
      const later = within(all, (duel ? first.t : d.land.t) + 1, d.land.t + R.directTailS);
      const mine = later.filter((x) => x.side === d.side).length;
      const second = later.length >= 3 ? (mine * 2 > later.length ? d.side : mine * 2 < later.length ? other(d.side) : null) : null;
      if (R.fillLabels) {
        // The same fact for the two teams: the groups of gioco diretto and of difesa palla lunga.
        if (duel) [labels.duello, labels.duello_d] = duel === d.side ? ["vinto", "perso"] : ["perso", "vinto"];
        if (second) [labels.seconda_palla, labels.seconda_d] = second === d.side ? ["nostra", "loro"] : ["loro", "nostra"];
      }
      const flight = d.land.t - d.kick.t;
      out.push(moment(ctx, {
        moment: "possesso", owner: d.side, start, end, attack_phase: "gioco_diretto", defense_phase: "difesa_palla_lunga", labels,
        ai_score: Math.round(Math.min(1, 0.45 + 0.3 * seenAround(ctx, d.path, d.kick.t) + (d.seen ? 0.25 : 0.1)) * 100) / 100,
        ai_reason: `Palla lunga di ${ctx.names[d.side]} a ${formatTime(d.kick.t)}: da ${Math.round(d.from)} a ${Math.round(d.to)} m dalla propria porta in ${flight.toFixed(1).replace(".", ",")} s` +
          (d.seen ? "" : ", senza vederne il volo") +
          (duel ? `; primo tocco di ${ctx.names[duel]}` : "; primo tocco non letto") +
          (second ? `, poi palla a ${ctx.names[second]}` : ""),
      }));
    }
  }
  // Exclusive segments: a transition's lead takes the end of the possession before it.
  out.sort((a, b) => a.start - b.start);
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    if (out[i].start < prev.end) {
      prev.end = Math.round(out[i].start * 1000) / 1000;
      if (prev.ai_original) prev.ai_original = { ...prev.ai_original, end: prev.end };
    }
  }
  const existing = ctx.existing ?? [];
  const moments = out.filter((e) => e.end - e.start >= R.minClipS / 2).filter((e) => e.end - e.start >= 1 && (e.ai_score ?? 0) >= R.minScore && !covered(existing, ctx.videoId, e.start, e.end));
  const events = ballEvents(ctx, dir, list, R).filter(
    (e) => (e.ai_score ?? 0) >= R.minScore && !existing.some((x) => x.video_id === ctx.videoId && x.kind === "event" && x.code === e.code && x.status !== "proposed" && Math.abs((x.at ?? x.start) - (e.at ?? e.start)) <= EVENT_SAME_S),
  );
  return [...moments, ...events];
}

// ---------------------------------------------------------------------------
// Events read from the ball's path: shots, crosses, entries into the box.

/** Lead and lag (s) of the clip around each event, as the codebook's buttons. */
const EVENT_CLIP: Record<string, [number, number]> = { tiro: [8, 3], cross: [5, 3], ingresso_area: [5, 3] };
/** An existing tag of the same code this close (s) is the same event. */
export const EVENT_SAME_S = 3;
/**
 * Faster than this (m/s) towards goal, from within SHOT_RANGE_M of it: a shot (tuned on open tracking + event data,
 * then on a whole Serie A match against ESPN's shots: 63% of the proposals right, 43% of the shots found).
 */
export const SHOT_MS = DEFAULT_RULES.shotMs;
export const SHOT_RANGE_M = DEFAULT_RULES.shotRangeM;
/** A cross: from a wide channel in the last CROSS_DEPTH_M into the box within CROSS_S. */
export const CROSS_DEPTH_M = DEFAULT_RULES.crossDepthM;
export const CROSS_S = DEFAULT_RULES.crossS;
/** With its flight not seen, a ball from the wing to the box is a cross only at the pace of a pass, not of a dribble (m/s). */
const CROSS_GAP_MS = 7;
/** With its flight not seen, a shot is a ball found in front of goal (this far either side of its middle), at this pace at least. */
const GOAL_MOUTH_HALF = 11;
const SHOT_GAP_MS = 8;
const SHOT_GAP_WIDE_M = 20.16;
/** Without a settled possession, the ball is of the team that had it at its feet no longer ago than this (s). */
const LAST_TOUCH_S = 2;
/** Gone for at least this long before the goal kick: sooner than that the ball is still in play. */
const SHOT_OUT_MIN_S = 2;
/** A first-time finish: the ball this close (m) to the attacker, leaving him at this pace (m/s) at least. */
const FIRST_TIME_M = 1.5;
const FIRST_TIME_MS = 7;
/** Faster than this the "ball" did not fly there: a wrong detection elsewhere. */
export const CROSS_MAX_MS = 45;
const BOX_DEPTH = 16.5;
const BOX_HALF = 20.16;
const GOAL_HALF = 3.66;
const MID_Y = 34;
/** Two events of the same kind closer than this (s) are one. */
const EVENT_GAP_S = 4;

interface BallPoint {
  t: number;
  x: number;
  y: number;
  /** Distance (m) of the nearest player, any team, and his team. */
  near: number;
  side: TeamSide | null;
  /** Close to the left or right edge of the picture, where wrong detections gather. */
  edge: boolean;
}

/** A player this close to the ball when it is kicked: someone kicked it. */
const KICKER_M = 3;
/** Before a kick the ball moves at a dribbling pace from where it was: no jump from a wrong detection. */
const CONTROL_MS = 12;
/** The fastest step can come a moment after the kick: the kicker is looked for this far back (s). */
const KICK_BACK_S = 0.6;
/** Shots off target are wide: how far (m) beyond the posts the ball may be heading, from within WIDE_RANGE_M. */
const WIDE_M = 6;
const WIDE_RANGE_M = 20;
/** A shot reaches the last GOAL_LINE_M before the goal line within SHOT_FLIGHT_S. */
const GOAL_LINE_M = 8;
const SHOT_FLIGHT_S = 1.5;

function ballPath(ctx: ProposalContext): BallPoint[] {
  const out: BallPoint[] = [];
  for (const s of ctx.data.samples) {
    const b = s.ball?.[3];
    if (!b || !PLAY.has(s.shot)) continue;
    let near = Infinity;
    let side: TeamSide | null = null;
    for (const o of s.objs) {
      if (!o[7] || (o[2] !== 0 && o[2] !== 1)) continue;
      const d = Math.hypot(o[7][0] - b[0], o[7][1] - b[1]);
      if (d < near) {
        near = d;
        side = sideOf(o, ctx.map);
      }
    }
    out.push({ t: s.t, x: b[0], y: b[1], near, side, edge: s.ball![0] < 0.03 || s.ball![0] > 0.97 });
  }
  // Wrong detections (spare balls by the touchline, shirts, heads) make jumps that look like shots.
  return plausible(out);
}

/** The ball left a player's feet at path[i] or just before it (see kicked). */
function kickedBefore(path: BallPoint[], i: number): boolean {
  for (let j = i; j >= 1 && path[i].t - path[j].t <= KICK_BACK_S; j--) if (kicked(path, j)) return true;
  return false;
}

/** The ball at path[i] is at a player's feet and got there from the previous sample at a plausible pace. */
function kicked(path: BallPoint[], i: number): boolean {
  const a = path[i];
  const before = path[i - 1];
  if (!a || !before || a.near > KICKER_M) return false;
  const dt = a.t - before.t;
  return dt > 0 && dt <= 0.5 && Math.hypot(a.x - before.x, a.y - before.y) / dt <= CONTROL_MS;
}

/** Distance (m) from the goal line that `side` attacks. */
const toGoal = (x: number, dir: "left" | "right") => (dir === "right" ? PITCH_LENGTH - x : x);
const inBox = (p: BallPoint, dir: "left" | "right") => toGoal(p.x, dir) <= BOX_DEPTH && Math.abs(p.y - MID_Y) <= BOX_HALF;

function ballEvent(ctx: ProposalContext, code: string, owner: TeamSide, t: number, score: number, reason: string): TagEvent {
  const [lead, lag] = EVENT_CLIP[code];
  return withOriginal({
    id: newId(), video_id: ctx.videoId, kind: "event", moment: "", owner, attack_phase: "", defense_phase: "", code,
    at: Math.round(t * 1000) / 1000, start: Math.round(Math.max(0, t - lead) * 1000) / 1000, end: Math.round((t + lag) * 1000) / 1000,
    labels: {}, players: [], note: "", origin: "ai", status: "proposed", ai_score: Math.round(score * 100) / 100, ai_reason: reason,
  });
}

/** After path[i], before a.t + SHOT_FLIGHT_S, the ball gets within GOAL_LINE_M of the goal line. */
function flightReaches(path: BallPoint[], i: number, kickT: number, d: "left" | "right"): boolean {
  const bt = path[i].t;
  for (let j = i + 1; j < path.length && path[j].t - kickT <= SHOT_FLIGHT_S; j++) {
    if (path[j].t > bt && toGoal(path[j].x, d) <= GOAL_LINE_M) return true;
  }
  return false;
}

/** The ball is seen again within `s` seconds after path[i]. */
function seenWithin(path: BallPoint[], i: number, s: number): boolean {
  const bt = path[i].t;
  for (let j = i + 1; j < path.length && path[j].t - bt <= s; j++) if (path[j].t > bt) return true;
  return false;
}

/** Share of the samples around t (±1 s, in play) where the ball was seen. */
function seenAround(ctx: ProposalContext, path: BallPoint[], t: number): number {
  const [a, b] = span(ctx.data.samples, t - 1, t + 1);
  let n = 0;
  for (let i = a; i < b; i++) if (Math.abs(ctx.data.samples[i].t - t) <= 1 && PLAY.has(ctx.data.samples[i].shot)) n++;
  if (!n) return 0;
  const [c, d] = span(path, t - 1, t + 1);
  let seen = 0;
  for (let i = c; i < d; i++) if (Math.abs(path[i].t - t) <= 1) seen++;
  return Math.min(1, seen / n);
}

/** The clip of a long ball starts this long before the kick; the first touch after it lands is looked for this long. */
const DIRECT_LEAD_S = 3;
const DIRECT_DUEL_S = 2.5;
/** Two long balls of a team closer than this (s) are one action. */
const DIRECT_GAP_S = 8;
/** A flight is a ball no slower than this on average (m/s): slower, it was carried or passed along. */
const DIRECT_MIN_MS = 9;
/** Past the distance asked, the flight is followed to its end for this much longer at most (s). */
const DIRECT_LAND_S = 2;
/** Slower than this from one sample to the next (m/s), the ball is no longer flying. */
const DIRECT_SLOW_MS = 6;

interface LongBall {
  side: TeamSide;
  kick: BallPoint;
  land: BallPoint;
  /** Distance from the own goal line of the team that plays it, at the kick and where it lands. */
  from: number;
  to: number;
  /** The flight was seen (at least in part). */
  seen: boolean;
  path: BallPoint[];
}

/**
 * Long balls: from a player's feet in the first directFromM of his team's pitch to at least directM further forward,
 * past directToM, within directS and in one flight (nobody has the ball at his feet on the way). When the flight is
 * not seen, where the ball is found again says the same.
 */
function longBalls(ctx: ProposalContext, dir: Record<TeamSide, "left" | "right">, list: Possession[], R: PhaseRules): LongBall[] {
  const path = ballPath(ctx);
  const out: LongBall[] = [];
  const last: Partial<Record<TeamSide, number>> = {};
  const holder = (t: number) => list.find((p) => t >= p.start - 0.5 && t <= p.end + 0.5)?.side ?? null;
  for (let i = 1; i < path.length; i++) {
    const a = path[i];
    if (!kicked(path, i)) continue;
    const side = a.near <= TOUCH_M && a.side ? a.side : holder(a.t);
    if (!side || (last[side] !== undefined && a.t - last[side]! < DIRECT_GAP_S)) continue;
    const d = dir[side];
    const from = depth(a.x, d);
    if (from > R.directFromM) continue;
    const next = path[i + 1];
    if (!next) break;
    // It leaves now: half a second later it is already well away (a lofted ball is not fast on the ground), or out of sight.
    let away = next;
    for (let j = i + 1; j < path.length && path[j].t - a.t <= 0.7; j++) away = path[j];
    const leaves = next.t - a.t > 0.5 || Math.hypot(away.x - a.x, away.y - a.y) / (away.t - a.t) >= DIRECT_MIN_MS;
    if (!leaves) continue;
    let seen = next.t - a.t <= 0.5;
    for (let j = i + 1; j < path.length && path[j].t - a.t <= R.directS; j++) {
      const b = path[j];
      const prev = path[j - 1];
      const to = depth(b.x, d);
      const pace = Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t);
      if (to - from >= R.directM && to >= R.directToM && pace >= DIRECT_MIN_MS && pace <= BALL_JUMP_MS && !b.edge) {
        // Far enough: it lands where it stops flying (or where it is last seen doing so).
        let k = j;
        while (k + 1 < path.length && path[k + 1].t - path[k].t <= 0.5 && path[k + 1].t - a.t <= R.directS + DIRECT_LAND_S &&
          depth(path[k + 1].x, d) > depth(path[k].x, d) && Math.hypot(path[k + 1].x - path[k].x, path[k + 1].y - path[k].y) / (path[k + 1].t - path[k].t) >= DIRECT_SLOW_MS) k++;
        out.push({ side, kick: a, land: path[k], from, to: depth(path[k].x, d), seen, path });
        last[side] = a.t;
        break;
      }
      // Slowed down before getting that far: somebody has it, it was a pass and not a long ball.
      const step = b.t - prev.t <= 0.5 ? Math.hypot(b.x - prev.x, b.y - prev.y) / (b.t - prev.t) : Infinity;
      if (j > i + 1 && step < DIRECT_SLOW_MS) break;
      if (b.t - prev.t <= 0.5) seen = true;
    }
  }
  return out;
}

export const DEBUG: { shots: any[]; path: BallPoint[]; holder: ((t: number) => TeamSide | null) | null } = { shots: [], path: [], holder: null };
export function ballEvents(ctx: ProposalContext, dir: Record<TeamSide, "left" | "right">, list: Possession[], rules?: Partial<PhaseRules>): TagEvent[] {
  const R = mergeRules(rules ?? ctx.rules);
  const path = ballPath(ctx);
  DEBUG.shots = [];
  DEBUG.path = path;
  const out: TagEvent[] = [];
  const last: Record<string, number> = {};
  const add = (e: TagEvent) => {
    const key = `${e.code}:${e.owner}`;
    if (last[key] !== undefined && Math.abs(e.at! - last[key]) < EVENT_GAP_S) return;
    last[key] = e.at!;
    out.push(e);
  };
  const holder = (t: number) => list.find((p) => t >= p.start - 0.5 && t <= p.end + 0.5)?.side ?? null;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dt = b.t - a.t;
    if (dt <= 0) continue;
    if (dt > 0.5) {
      // The flight was not seen: the ball left an attacker's feet and is next found in front of goal.
      if (R.shotOutS > 0 && dt > Math.max(R.shotGapS, SHOT_OUT_MIN_S) && dt <= R.shotOutS && kicked(path, i - 1) && a.side) {
        // Gone from shooting range and next found lying where the goal kick is taken: it went wide or over.
        const d = dir[a.side];
        const ga = toGoal(a.x, d);
        const next = path[i + 1];
        const still = !!next && next.t - b.t <= 1 && Math.hypot(next.x - b.x, next.y - b.y) < 1.5;
        const goalKick = toGoal(b.x, d) <= GOAL_LINE_M && Math.abs(b.y - MID_Y) <= GOAL_MOUTH_HALF;
        if (ga <= R.shotRangeM && ga > GOAL_LINE_M && Math.abs(a.y - MID_Y) <= SHOT_GAP_WIDE_M && still && goalKick) {
          add(ballEvent(ctx, "tiro", a.side, a.t, 0.45 + 0.2 * seenAround(ctx, path, a.t) + (holder(a.t) === a.side ? 0.2 : 0),
            `Palla dai piedi di ${ctx.names[a.side]} a ${Math.round(ga)} m dalla porta, poi non vista e ritrovata ferma per la rimessa dal fondo`));
        }
      }
      if (R.shotGapS <= 0 || dt > R.shotGapS || !kicked(path, i - 1) || !a.side) continue;
      const d = dir[a.side];
      const ga = toGoal(a.x, d);
      const gb = toGoal(b.x, d);
      const mouth = gb <= GOAL_LINE_M && Math.abs(b.y - MID_Y) <= GOAL_MOUTH_HALF;
      if (ga <= R.shotRangeM && ga > GOAL_LINE_M && Math.abs(a.y - MID_Y) <= SHOT_GAP_WIDE_M && mouth && !b.edge && (ga - gb) / dt >= SHOT_GAP_MS) {
        add(ballEvent(ctx, "tiro", a.side, a.t, 0.45 + 0.35 * seenAround(ctx, path, a.t) + (holder(a.t) === a.side ? 0.2 : 0) - 0.1,
          `Palla dai piedi di ${ctx.names[a.side]} a ${Math.round(ga)} m dalla porta, non vista per ${dt.toFixed(1).replace(".", ",")} s e ritrovata davanti alla porta`));
      }
      continue;
    }
    for (const side of ["home", "away"] as const) {
      const d = dir[side];
      // Shot: fast, from shooting range, heading for the goal mouth.
      const ga = toGoal(a.x, d);
      const gb = toGoal(b.x, d);
      const speed = Math.hypot(b.x - a.x, b.y - a.y) / dt;
      // After the shot the ball stays where it went (the next sample agrees), or vanishes by the goal.
      const after = path[i + 1];
      const lands = after && after.t - b.t <= 0.6 ? Math.hypot(after.x - b.x, after.y - b.y) <= 8 : gb <= 6;
      // A shot gets to the goal line (or out of sight on its way there); a pass stops at a player first.
      // The path is in time order: only the next SHOT_FLIGHT_S after the kick are looked at.
      const reaches = flightReaches(path, i, a.t, d) || (!seenWithin(path, i, 0.6) && gb <= 2 * GOAL_LINE_M) || gb <= GOAL_LINE_M;
      // A header or a first-time finish: the ball comes flying to an attacker close to goal and leaves him towards it.
      // No kick from a ball under control, and less pace than a shot from afar.
      let firstTime = false;
      if (ga <= R.shotCloseM && Math.abs(a.y - MID_Y) <= GOAL_MOUTH_HALF && a.near <= FIRST_TIME_M && a.side === side && speed >= FIRST_TIME_MS && gb < ga - 1) {
        const before = path[i - 2];
        const arrived = before && a.t - before.t <= 0.5 ? Math.hypot(a.x - before.x, a.y - before.y) / (a.t - before.t) : 0;
        firstTime = arrived >= FLIGHT_MS && (reaches || !seenWithin(path, i, 0.6) || gb <= 3);
      }
      if (ga <= 45 && gb < ga && speed >= 6) {
        const k0 = gb / (ga - gb);
        const y0 = b.y + (b.y - a.y) * k0;
        DEBUG.shots.push({ t: a.t, side, speed, ga, gb, range: ga <= R.shotRangeM, edge: b.edge, fast: speed >= R.shotMs, lands: !!lands, reaches: !!reaches, kb: kickedBefore(path, i - 1), firstTime,
          dirOk: Math.abs(y0 - MID_Y) <= GOAL_HALF || (Math.abs(y0 - MID_Y) <= GOAL_HALF + WIDE_M && ga <= WIDE_RANGE_M), off: Math.abs(y0 - MID_Y), near: a.near });
      }
      let kb = kickedBefore(path, i - 1);
      if (kb && PROTO.shotKickerM > 0) {
        // who kicked it: the nearest player where the ball left; a ball from a defender's feet towards his own goal is no shot
        for (let j = i - 1; j >= 1 && path[i - 1].t - path[j].t <= KICK_BACK_S; j--) if (kicked(path, j)) { if (path[j].near <= PROTO.shotKickerM && path[j].side && path[j].side !== side) kb = false; break; }
      }
      if (!kb && PROTO.shotVolleyDv > 0 && a.near <= 2 && a.side === side) {
        const before = path[i - 2];
        if (before && a.t - before.t <= 0.5) {
          const vx0 = (a.x - before.x) / (a.t - before.t), vy0 = (a.y - before.y) / (a.t - before.t);
          const vx1 = (b.x - a.x) / dt, vy1 = (b.y - a.y) / dt;
          if (Math.hypot(vx1 - vx0, vy1 - vy0) >= PROTO.shotVolleyDv) kb = true;
        }
      }
      if (firstTime && PROTO.shotKickerM > 0 && a.side !== side) firstTime = false;
      if (PROTO.shotHolderS > 0) {
        // the team defending that goal has had the ball for a while: a back-pass or a clearance, not a shot
        const hp = list.find((p) => a.t >= p.start && a.t <= p.end + 0.5);
        if (hp && hp.side !== side && a.t - hp.start >= PROTO.shotHolderS) { kb = false; firstTime = false; }
      }
      if (ga <= R.shotRangeM && gb < ga && !b.edge && ((speed >= R.shotMs && lands && reaches && kb) || firstTime)) {
        const k = gb / (ga - gb); // steps left to the goal line at this pace
        const yAtLine = b.y + (b.y - a.y) * k;
        const possessor = holder(a.t);
        const onTarget = Math.abs(yAtLine - MID_Y) <= GOAL_HALF;
        // Wide of the posts only counts from close in: from afar it is a pass across the box.
        // Possession is not required: it is read a moment late, and a shot often follows a loose ball.
        if ((onTarget || (Math.abs(yAtLine - MID_Y) <= GOAL_HALF + WIDE_M && ga <= WIDE_RANGE_M)) ) {
          const seen = seenAround(ctx, path, a.t);
          add(ballEvent(ctx, "tiro", side, a.t, 0.45 + 0.35 * seen + (possessor === side ? 0.2 : 0),
            // A ball in the air, seen on the ground, looks faster than it is: only plausible speeds are quoted.
            `Palla ${speed <= 40 ? `a ${Math.round(speed)} m/s` : "molto veloce"} verso la porta da ${Math.round(ga)} m, diretta ${onTarget ? "nello specchio" : "vicino al palo"}` +
              (firstTime && !(speed >= R.shotMs && kickedBefore(path, i - 1)) ? " (di prima o di testa)" : "")));
        }
      }
    }
  }
  // Crosses and entries into the box: the side in possession, attacking its goal. Where possession is not settled
  // yet (a free kick or a corner just taken, the ball seen on and off), the team of whoever had it at his feet last.
  let toucher: { t: number; side: TeamSide } | null = null;
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    if (a.near <= TOUCH_M && a.side) toucher = { t: a.t, side: a.side };
    const side = holder(a.t) ?? (toucher && a.t - toucher.t <= LAST_TOUCH_S ? toucher.side : null);
    if (!side) continue;
    const d = dir[side];
    // The cross starts where the ball leaves the wing towards the middle, or is lost from sight there.
    const next = path[i + 1];
    const leaves = !!next && next.t - a.t <= 0.5 && Math.abs(a.y - MID_Y) - Math.abs(next.y - MID_Y) >= 2;
    const lost = R.crossGapS > 0 && !!next && next.t - a.t > 0.5;
    const wide = (leaves || lost) && kicked(path, i) && toGoal(a.x, d) <= R.crossDepthM && Math.abs(a.y - MID_Y) > R.crossWideM;
    const within = lost ? R.crossGapS : R.crossS;
    for (let j = i + 1; wide && j < path.length && path[j].t - a.t <= within; j++) {
      const b = path[j];
      // The first metres inside the box are not yet the cross: it is one once the ball has gone across.
      if (!inBox(b, d)) continue;
      const flight = Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t);
      const outside = Math.round(Math.abs(a.y - MID_Y) - BOX_HALF);
      if (Math.abs(b.y - a.y) >= 8 && !b.edge && flight <= CROSS_MAX_MS && (!lost || flight >= CROSS_GAP_MS)) {
        add(ballEvent(ctx, "cross", side, a.t, 0.5 + 0.5 * seenAround(ctx, path, a.t) - (lost ? 0.1 : 0),
          `Palla dalla fascia (${outside > 0 ? `${outside} m fuori dall'area` : `${Math.round(Math.abs(a.y - MID_Y))} m dal centro`}) dentro l'area in ${(b.t - a.t).toFixed(1).replace(".", ",")} s` + (lost ? ", senza vederne il volo" : "")));
        break;
      }
    }
    const prev = path[i - 1];
    const entryGap = PROTO.entryGapS > 0 && !!prev && a.t - prev.t > 0.5 && a.t - prev.t <= PROTO.entryGapS && Math.hypot(a.x - prev.x, a.y - prev.y) / (a.t - prev.t) <= 30 && !a.edge && toGoal(prev.x, d) <= 45;
    if (prev && (a.t - prev.t <= 0.5 || entryGap) && !inBox(prev, d) && inBox(a, d)) {
      // Stays in the box for a moment: not a ball flying through it.
      let inside = 0;
      for (let j = lowerBound(path, a.t, true); j < path.length && path[j].t <= a.t + 0.8; j++) if (inBox(path[j], d)) inside++;
      const stays = inside >= 2 || (PROTO.entryGapS > 0 && inside >= 1 && a.near <= 3);
      if (stays) add(ballEvent(ctx, "ingresso_area", side, a.t, 0.45 + 0.55 * seenAround(ctx, path, a.t), `Palla di ${ctx.names[side]} entrata nell'area avversaria`));
    }
  }
  return out.sort((x, y) => x.at! - y.at!);
}


// ===========================================================================
// PROTOTYPES (scratch only)
export const PROTO: { poss: string; sigma: number; dmax: number; pSwitch: number; kickBonus: number; kickDv: number; speed: string; halfS: number; flight: number; entryGapS: number; shotKickerM: number; shotHolderS: number; shotVolleyDv: number } =
  ((globalThis as any).__PROTO ??= { poss: process.env.POSS ?? "old", sigma: Number(process.env.SIGMA ?? 1.5), dmax: Number(process.env.DMAX ?? 6), pSwitch: Number(process.env.PSWITCH ?? 0.03),
    kickBonus: Number(process.env.KICKB ?? 0), kickDv: 6, speed: process.env.SPEED ?? "old", entryGapS: Number(process.env.ENTRYGAP ?? 0), shotKickerM: Number(process.env.SHOTKICKER ?? 0), shotHolderS: Number(process.env.SHOTHOLDER ?? 0), shotVolleyDv: Number(process.env.SHOTVOLLEY ?? 0), halfS: Number(process.env.HALFS ?? 1), flight: Number(process.env.FLIGHT ?? 12) });

export function possessions(ctx: ProposalContext): Possession[] {
  return PROTO.poss === "hmm" ? possessionsHmm(ctx) : possessionsOld(ctx);
}

/** Median speed of the outfield players per sample, each track's velocity from a straight-line fit over ±halfS. */
export function protoSpeed(data: AnalysisData): (number | null)[] {
  const samples = data.samples;
  const H = PROTO.halfS;
  const tracks = new Map<number, { i: number; t: number; x: number; y: number }[]>();
  samples.forEach((s, i) => {
    for (const o of s.objs) {
      if (!o[7] || o[1] !== 0) continue;
      let a = tracks.get(o[0]);
      if (!a) tracks.set(o[0], (a = []));
      a.push({ i, t: s.t, x: o[7][0], y: o[7][1] });
    }
  });
  const per: number[][] = samples.map(() => []);
  for (const pts of tracks.values()) {
    let lo = 0;
    let hi = 0;
    for (let k = 0; k < pts.length; k++) {
      const t = pts[k].t;
      while (pts[lo].t < t - H) lo++;
      while (hi < pts.length && pts[hi].t <= t + H) hi++;
      const n = hi - lo;
      if (n < 4 || pts[hi - 1].t - pts[lo].t < 0.7) continue;
      let st = 0, sx = 0, sy = 0;
      for (let j = lo; j < hi; j++) { st += pts[j].t; sx += pts[j].x; sy += pts[j].y; }
      st /= n; sx /= n; sy /= n;
      let stt = 0, stx = 0, sty = 0;
      for (let j = lo; j < hi; j++) { const d = pts[j].t - st; stt += d * d; stx += d * (pts[j].x - sx); sty += d * (pts[j].y - sy); }
      if (stt <= 0) continue;
      if (PROTO.speed === "med") {
        // Theil–Sen-like: robust to a wrong box; median of pairwise slopes at distance >= 0.6 s
        const vx: number[] = [], vy: number[] = [];
        for (let a = lo; a < hi; a++) for (let b = a + 1; b < hi; b++) { const d = pts[b].t - pts[a].t; if (d >= 0.6) { vx.push((pts[b].x - pts[a].x) / d); vy.push((pts[b].y - pts[a].y) / d); } }
        if (vx.length) per[pts[k].i].push(Math.hypot(median(vx), median(vy)));
      } else per[pts[k].i].push(Math.hypot(stx / stt, sty / stt));
    }
  }
  return per.map((v) => (v.length >= 6 ? median(v) : null));
}

/** Per-sample evidence of who has the ball, then the most likely sequence of the two states (Viterbi). */
export function possessionsHmm(ctx: ProposalContext): Possession[] {
  const S = ctx.data.samples;
  const n = S.length;
  const eH = new Float64Array(n);
  const eA = new Float64Array(n);
  const info = new Uint8Array(n);
  const seenT: { t: number }[] = [];
  let last: { t: number; x: number; y: number; v: number | null; near: number; side: TeamSide | null; i: number } | null = null;
  for (let i = 0; i < n; i++) {
    const s = S[i];
    const ball = s.ball?.[3];
    if (!ball || !PLAY.has(s.shot)) continue;
    // plausible(): a jump of a wrong detection is not the ball
    if (last && s.t - last.t < 1 && Math.hypot(ball[0] - last.x, ball[1] - last.y) / (s.t - last.t) > BALL_JUMP_MS) continue;
    seenT.push({ t: s.t });
    const v = last && s.t - last.t <= 0.5 ? Math.hypot(ball[0] - last.x, ball[1] - last.y) / (s.t - last.t) : null;
    let dH = Infinity, dA = Infinity;
    for (const o of s.objs) {
      const pos = o[7];
      const side = pos ? sideOf(o, ctx.map) : null;
      if (!pos || !side) continue;
      const d = Math.hypot(pos[0] - ball[0], pos[1] - ball[1]);
      if (side === "home") dH = Math.min(dH, d); else dA = Math.min(dA, d);
    }
    const near = Math.min(dH, dA);
    const side: TeamSide | null = near === Infinity ? null : dH <= dA ? "home" : "away";
    if (v === null || v <= PROTO.flight) {
      if (Math.min(dH, dA) < PROTO.dmax) {
        eH[i] = -Math.min(dH, PROTO.dmax) / PROTO.sigma;
        eA[i] = -Math.min(dA, PROTO.dmax) / PROTO.sigma;
        info[i] = 1;
      }
    }
    // A kick: the ball leaves much faster than it came, from a player's feet -> his team had it.
    if (PROTO.kickBonus > 0 && last && v !== null && last.v !== null && v - last.v >= PROTO.kickDv && last.near <= 2.5 && last.side) {
      if (last.side === "home") eH[last.i] += PROTO.kickBonus; else eA[last.i] += PROTO.kickBonus;
      info[last.i] = 1;
    }
    last = { t: s.t, x: ball[0], y: ball[1], v, near, side, i };
  }
  const lastSeen = (t: number) => {
    const i = lowerBound(seenT, t, true) - 1;
    return i >= 0 ? seenT[i].t : -Infinity;
  };
  const stay = Math.log(1 - PROTO.pSwitch);
  const sw = Math.log(PROTO.pSwitch);
  const out: Possession[] = [];
  for (const [from, to] of playStretches(ctx.data, ctx.rules)) {
    const [a, b] = span(S, from, to);
    // informative samples of the stretch, cut where the ball is out of sight for more than BALL_GONE_S
    const idx: number[] = [];
    for (let i = a; i < b; i++) if (info[i]) idx.push(i);
    const raw: Possession[] = [];
    let g0 = 0;
    for (let g = 1; g <= idx.length; g++) {
      if (g < idx.length && S[idx[g]].t - lastSeen(S[idx[g]].t - 0.01) <= BALL_GONE_S) continue;
      const seg = idx.slice(g0, g);
      g0 = g;
      if (!seg.length) continue;
      const m = seg.length;
      const back = new Uint8Array(m * 2);
      let cH = eH[seg[0]], cA = eA[seg[0]];
      for (let k = 1; k < m; k++) {
        // the chance of a change grows with the time between two informative samples (a flight, the ball unseen)
        const gap = Math.max(1, Math.round((S[seg[k]].t - S[seg[k - 1]].t) / 0.2));
        const pStay = 0.5 * (1 + Math.pow(1 - 2 * PROTO.pSwitch, gap));
        const ls = Math.log(pStay), lw = Math.log(1 - pStay);
        const hFromH = cH + ls, hFromA = cA + lw;
        const aFromA = cA + ls, aFromH = cH + lw;
        const nH = Math.max(hFromH, hFromA) + eH[seg[k]];
        const nA = Math.max(aFromA, aFromH) + eA[seg[k]];
        back[k * 2] = hFromH >= hFromA ? 0 : 1;
        back[k * 2 + 1] = aFromA >= aFromH ? 1 : 0;
        cH = nH; cA = nA;
      }
      void stay; void sw;
      const st = new Uint8Array(m);
      st[m - 1] = cH >= cA ? 0 : 1;
      for (let k = m - 1; k > 0; k--) st[k - 1] = back[k * 2 + st[k]];
      let cur: Possession | null = null;
      for (let k = 0; k < m; k++) {
        const t = S[seg[k]].t;
        const side: TeamSide = st[k] === 0 ? "home" : "away";
        if (cur && cur.side === side) { cur.end = t; continue; }
        const before = lastSeen(t - 0.01);
        const visible = t - before <= BALL_LOST_S;
        if (cur) { cur.end = visible ? t : Math.min(t, Math.max(cur.end, before + 1)); raw.push(cur); }
        cur = { side, start: cur || raw.length ? t : Math.max(from, t), end: t, won: (!!cur) && visible };
      }
      if (cur) {
        const isLastSeg = g === idx.length;
        const ls2 = lastSeen(to);
        cur.end = isLastSeg ? (to - ls2 > BALL_LOST_S ? Math.max(cur.end, ls2 + 1) : to) : Math.max(cur.end, lastSeen(S[seg[m - 1]].t + BALL_GONE_S) + 1);
        raw.push(cur);
      }
    }
    const kept: Possession[] = [];
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i];
      const prev = kept[kept.length - 1];
      const flicker = p.end - p.start < MIN_POSSESSION_S && prev && raw[i + 1]?.side === prev.side;
      if (flicker) continue;
      if (prev && prev.side === p.side) prev.end = p.end;
      else kept.push({ ...p });
    }
    out.push(...kept);
  }
  return out;
}

export { ballPath, kicked, kickedBefore, inBox, toGoal, playStretches };
export { playersHigh };
