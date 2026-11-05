/**
 * Tag proposals from the AI pre-analysis: possession, transitions and the
 * phase of play by pitch zone (docs/PROGETTAZIONE.md §6.6, rules).
 *
 * Proposals are ordinary neutral moments with origin "ai" and status
 * "proposed": they count as tags only once the analyst accepts them.
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { newId } from "../analysis/tagging";
import { formatTime } from "../lib/format";
import { attackDirection, PITCH_LENGTH, sideOf } from "./ai";
import { DEFAULT_RULES, mergeRules, type PhaseRules } from "./rules";
import type { LabelMap } from "../api/types";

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
 * (median speed under STOP_PLAYER_MS) and the ball stays put or is not seen,
 * for at least STOP_MIN_S. Tuned on a whole Serie A match against ESPN's
 * commentary: 54 of its 58 stoppages caught, 2 of its 35 shots inside a pause.
 * It finds the heart of each stoppage, not all of it (the ball is never seen
 * beyond the lines): about a fifth of the match, against some 40% of real dead time.
 */
export const STOP_PLAYER_MS = 1.5;
export const STOP_BALL_M = 2;
export const STOP_MIN_S = 4;
/** A pause starts this much before the players slow down (the whistle comes first). */
const STOP_LEAD_S = 1;
const stopCache = new WeakMap<AnalysisData, [number, number][]>();

export function stoppages(data: AnalysisData): [number, number][] {
  const cached = stopCache.get(data);
  if (cached) return cached;
  const samples = data.samples;
  // Median speed of the outfield players, from each track's position about 1 s earlier.
  const speed: (number | null)[] = samples.map((s, i) => {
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
    const slow = near.length >= 3 && median(near) < STOP_PLAYER_MS;
    while (bi < ball.length && ball[bi].t < t - 1) bi++;
    let still = true;
    let n = 0;
    for (let j = bi; j < ball.length && ball[j].t <= t + 1; j++, n++) {
      if (Math.hypot(ball[j].x - ball[bi].x, ball[j].y - ball[bi].y) >= STOP_BALL_M) still = false;
    }
    dead.push(slow && (still || n < 3));
  }
  const runs: [number, number][] = [];
  samples.forEach((s, i) => {
    if (!dead[i]) return;
    const last = runs[runs.length - 1];
    if (last && s.t - last[1] <= GAP_S) last[1] = s.t;
    else runs.push([s.t, s.t]);
  });
  const out = runs.filter(([a, b]) => b - a >= STOP_MIN_S).map(([a, b]): [number, number] => [a - STOP_LEAD_S, b]);
  stopCache.set(data, out);
  return out;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/** Stretches of play: broken at cuts, at stoppages and where the picture shows no play for more than GAP_S. */
function playStretches(data: AnalysisData): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  let last = 0;
  const stops = stoppages(data);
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
export function possessions(ctx: ProposalContext): Possession[] {
  const all = touches(ctx);
  const seen = ctx.data.samples.filter((s) => s.ball?.[3] && PLAY.has(s.shot)).map((s) => ({ t: s.t }));
  // Samples are in time order: the last sighting at or before t is found by binary search.
  const lastSeen = (t: number) => {
    const i = lowerBound(seen, t, true) - 1;
    return i >= 0 ? seen[i].t : -Infinity;
  };
  const out: Possession[] = [];
  for (const [from, to] of playStretches(ctx.data)) {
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
  const stretches = playStretches(ctx.data);
  const lastTransition: Partial<Record<TeamSide, number>> = {};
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
  const events = ballEvents(ctx, dir, list).filter(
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
export const SHOT_MS = 12;
export const SHOT_RANGE_M = 35;
/** A cross: from a wide channel in the last CROSS_DEPTH_M into the box within CROSS_S. */
export const CROSS_DEPTH_M = 30;
export const CROSS_S = 1.6;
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
  /** Distance (m) of the nearest player, any team. */
  near: number;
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

function ballPath(data: AnalysisData): BallPoint[] {
  const out: BallPoint[] = [];
  for (const s of data.samples) {
    const b = s.ball?.[3];
    if (!b || !PLAY.has(s.shot)) continue;
    let near = Infinity;
    for (const o of s.objs) if (o[7] && (o[2] === 0 || o[2] === 1)) near = Math.min(near, Math.hypot(o[7][0] - b[0], o[7][1] - b[1]));
    out.push({ t: s.t, x: b[0], y: b[1], near, edge: s.ball![0] < 0.03 || s.ball![0] > 0.97 });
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

export function ballEvents(ctx: ProposalContext, dir: Record<TeamSide, "left" | "right">, list: Possession[]): TagEvent[] {
  const path = ballPath(ctx.data);
  const out: TagEvent[] = [];
  const last: Record<string, number> = {};
  const add = (e: TagEvent) => {
    const key = `${e.code}:${e.owner}`;
    if (last[key] !== undefined && e.at! - last[key] < EVENT_GAP_S) return;
    last[key] = e.at!;
    out.push(e);
  };
  const holder = (t: number) => list.find((p) => t >= p.start - 0.5 && t <= p.end + 0.5)?.side ?? null;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dt = b.t - a.t;
    if (dt <= 0 || dt > 0.5) continue;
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
      if (ga <= SHOT_RANGE_M && gb < ga && speed >= SHOT_MS && !b.edge && lands && reaches && kickedBefore(path, i - 1)) {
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
            `Palla ${speed <= 40 ? `a ${Math.round(speed)} m/s` : "molto veloce"} verso la porta da ${Math.round(ga)} m, diretta ${onTarget ? "nello specchio" : "vicino al palo"}`));
        }
      }
    }
  }
  // Crosses and entries into the box: the side in possession, attacking its goal.
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    const side = holder(a.t);
    if (!side) continue;
    const d = dir[side];
    // The cross starts where the ball leaves the wing towards the middle.
    const next = path[i + 1];
    const leaves = !!next && next.t - a.t <= 0.5 && Math.abs(a.y - MID_Y) - Math.abs(next.y - MID_Y) >= 2;
    const wide = leaves && kicked(path, i) && toGoal(a.x, d) <= CROSS_DEPTH_M && Math.abs(a.y - MID_Y) > BOX_HALF;
    for (let j = i + 1; j < path.length && path[j].t - a.t <= CROSS_S; j++) {
      const b = path[j];
      if (!inBox(b, d)) continue;
      const flight = Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t);
      if (wide && Math.abs(b.y - a.y) >= 8 && !b.edge && flight <= CROSS_MAX_MS) {
        add(ballEvent(ctx, "cross", side, a.t, 0.5 + 0.5 * seenAround(ctx, path, a.t),
          `Palla dalla fascia (${Math.round(Math.abs(a.y - MID_Y) - BOX_HALF)} m fuori dall'area) dentro l'area in ${(b.t - a.t).toFixed(1).replace(".", ",")} s`));
      }
      break;
    }
    const prev = path[i - 1];
    if (prev && a.t - prev.t <= 0.5 && !inBox(prev, d) && inBox(a, d)) {
      // Stays in the box for a moment: not a ball flying through it.
      let inside = 0;
      for (let j = lowerBound(path, a.t, true); j < path.length && path[j].t <= a.t + 0.8; j++) if (inBox(path[j], d)) inside++;
      const stays = inside >= 2;
      if (stays) add(ballEvent(ctx, "ingresso_area", side, a.t, 0.45 + 0.55 * seenAround(ctx, path, a.t), `Palla di ${ctx.names[side]} entrata nell'area avversaria`));
    }
  }
  return out.sort((x, y) => x.at! - y.at!);
}
