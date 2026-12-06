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
import { attackDirection, PITCH_LENGTH, PITCH_WIDTH, sideOf } from "./ai";
import { eventScore, type ScoreInputs, type ScoreType } from "./eventScore";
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
/** Object kind of a goalkeeper in the pre-analysis (vision/pipeline: 0 player, 1 goalkeeper, 2 referee). */
const GOALKEEPER_KIND = 1;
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
 * (median speed under stopPlayerMs, see playerSpeeds) and the ball stays put or is not seen,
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

/**
 * Median speed (m/s) of the outfield players at each sample; null where fewer than 6 can be measured.
 * Each track's speed is the slope of the straight line fitted (least squares) to its positions within ±SPEED_HALF_S:
 * positions from a video are off by about a metre from one sample to the next, and the difference of two of them a
 * second apart made walking players look as if they ran (measured on open tracking made to look like a video:
 * error 0.54 → 0.27 m/s, slow players recognised 45% → 81%; scripts/eval/speed_eval.ts).
 */
export const SPEED_HALF_S = 1;
const SPEED_MIN_POINTS = 4;
/** The points of a fit must span at least this long (s): a line through a bunch of them says nothing. */
const SPEED_MIN_SPAN_S = 0.7;
const SPEED_MIN_PLAYERS = 6;
const speedCache = new WeakMap<AnalysisData, (number | null)[]>();

export function playerSpeeds(data: AnalysisData, half = SPEED_HALF_S): (number | null)[] {
  const cached = half === SPEED_HALF_S ? speedCache.get(data) : undefined;
  if (cached) return cached;
  const samples = data.samples;
  // The points of each track side by side in flat arrays (a whole match is some 600,000 of them).
  const slot = new Map<number, number>();
  const counts: number[] = [];
  let total = 0;
  for (const s of samples) {
    for (const o of s.objs) {
      if (!o[7] || o[1] !== 0) continue;
      const k = slot.get(o[0]);
      if (k === undefined) {
        slot.set(o[0], counts.length);
        counts.push(1);
      } else counts[k]++;
      total++;
    }
  }
  const first = new Int32Array(counts.length + 1);
  for (let k = 0; k < counts.length; k++) first[k + 1] = first[k] + counts[k];
  const fill = first.slice(0, counts.length);
  const at = new Int32Array(total);
  const T = new Float64Array(total);
  const X = new Float64Array(total);
  const Y = new Float64Array(total);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    for (const o of s.objs) {
      if (!o[7] || o[1] !== 0) continue;
      const p = fill[slot.get(o[0])!]++;
      at[p] = i;
      T[p] = s.t;
      X[p] = o[7][0];
      Y[p] = o[7][1];
    }
  }
  const speed = new Float64Array(total).fill(-1);
  const measured = new Int32Array(samples.length);
  for (let k = 0; k < counts.length; k++) {
    const end = first[k + 1];
    let lo = first[k];
    let hi = lo;
    for (let p = first[k]; p < end; p++) {
      const t = T[p];
      while (T[lo] < t - half) lo++;
      while (hi < end && T[hi] <= t + half) hi++;
      const n = hi - lo;
      if (n < SPEED_MIN_POINTS || T[hi - 1] - T[lo] < SPEED_MIN_SPAN_S) continue;
      let mt = 0;
      let mx = 0;
      let my = 0;
      for (let j = lo; j < hi; j++) {
        mt += T[j];
        mx += X[j];
        my += Y[j];
      }
      mt /= n;
      mx /= n;
      my /= n;
      let tt = 0;
      let tx = 0;
      let ty = 0;
      for (let j = lo; j < hi; j++) {
        const d = T[j] - mt;
        tt += d * d;
        tx += d * (X[j] - mx);
        ty += d * (Y[j] - my);
      }
      if (tt <= 0) continue;
      speed[p] = Math.hypot(tx / tt, ty / tt);
      measured[at[p]]++;
    }
  }
  // Per sample: the median of the speeds measured there.
  const from = new Int32Array(samples.length + 1);
  for (let i = 0; i < samples.length; i++) from[i + 1] = from[i] + measured[i];
  const put = from.slice(0, samples.length);
  const bySample = new Float64Array(from[samples.length]);
  for (let p = 0; p < total; p++) if (speed[p] >= 0) bySample[put[at[p]]++] = speed[p];
  const out: (number | null)[] = new Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const n = measured[i];
    out[i] = n >= SPEED_MIN_PLAYERS ? bySample.subarray(from[i], from[i + 1]).sort()[n >> 1] : null;
  }
  if (half === SPEED_HALF_S) speedCache.set(data, out);
  return out;
}

export function stoppages(data: AnalysisData, rules?: Partial<PhaseRules>): [number, number][] {
  const R = mergeRules(rules);
  const key = `${R.stopPlayerMs}|${R.stopMinS}|${R.stopStillS}|${R.stopOutS}`;
  let cache = stopCache.get(data);
  if (!cache) stopCache.set(data, (cache = new Map()));
  const cached = cache.get(key);
  if (cached) return cached;
  const samples = data.samples;
  const speed = playerSpeeds(data);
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
 * Team possession. Two ways of reading it, chosen by the rules (possessionReachM):
 * - the most likely sequence of "home has it / away has it" given how close each team's nearest player is to the
 *   ball at every sample (possessionsLikely, the default);
 * - the older one (possessionReachM = 0): kept until the other team touches the ball SWITCH_TOUCHES times close together.
 * In both:
 * - A short spell between two of the other team (a deflection, a wrong touch)
 *   is dropped, so one action is not proposed twice with a fake recovery.
 * - A change seen only after the ball was out of sight for BALL_LOST_S is not
 *   a recovery (the ball may have gone out), and a possession whose ball is
 *   then lost for good ends shortly after it was last seen.
 */
export function possessions(ctx: ProposalContext): Possession[] {
  const R = mergeRules(ctx.rules);
  return R.possessionReachM > 0 ? possessionsLikely(ctx, R) : possessionsByTouches(ctx);
}

/** The evidence falls by a factor e every this many metres between the ball and a team's nearest player. */
const POSSESSION_SIGMA_M = 0.7;
/** Chance that the ball changes team from one sample to the next (samples POSSESSION_STEP_S apart) with nothing else known. */
const POSSESSION_SWITCH = 0.01;
const POSSESSION_STEP_S = 0.2;

interface Posterior {
  /** Times of the samples that say something (ball seen, slow, a player within reach), in order. */
  t: Float64Array;
  /** Probability that home has the ball there, given the whole stretch. */
  home: Float64Array;
}
const posteriors = new WeakMap<Possession[], Posterior>();

/**
 * How sure the possession model is that `side` has the ball in [a, b]: the mean probability over the samples that
 * say something (0.5 = it cannot tell). Null with the older model, or where no sample says anything.
 */
export function possessionConfidence(list: Possession[], side: TeamSide, a: number, b: number): number | null {
  const post = posteriors.get(list);
  if (!post) return null;
  let lo = 0;
  let hi = post.t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (post.t[mid] < a) lo = mid + 1;
    else hi = mid;
  }
  let sum = 0;
  let n = 0;
  for (let i = lo; i < post.t.length && post.t[i] <= b; i++, n++) sum += side === "home" ? post.home[i] : 1 - post.home[i];
  return n ? sum / n : null;
}

const logAdd = (a: number, b: number) => (a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b)));

/**
 * Possession as the most likely sequence of two states (home / away has the ball; Viterbi on a two-state chain).
 * A sample says something when the ball is seen, not flying (FLIGHT_MS) and a player is within possessionReachM of
 * it: then each team is as likely as its nearest player is close (−distance / POSSESSION_SIGMA_M, the distance cut
 * at the reach). Between two such samples the ball changes team with probability POSSESSION_SWITCH per sample
 * (more across a flight or a stretch without the ball). One chain per stretch of play, broken where the ball is not
 * seen for BALL_GONE_S.
 * Against the two-touch rule (open tracking with events, tuned on match 1 and checked on 2 and 3, as from a video;
 * scripts/eval/poss_eval.ts): the right team for more of the time, above all in the seconds after a change.
 */
function possessionsLikely(ctx: ProposalContext, R: PhaseRules): Possession[] {
  const S = ctx.data.samples;
  const n = S.length;
  const reach = R.possessionReachM;
  const eH = new Float64Array(n);
  const eA = new Float64Array(n);
  const info = new Uint8Array(n);
  const seen: { t: number }[] = [];
  let last: { t: number; x: number; y: number } | null = null;
  for (let i = 0; i < n; i++) {
    const s = S[i];
    const ball = s.ball?.[3];
    if (!ball || !PLAY.has(s.shot)) continue;
    // As plausible(): a jump of a wrong detection is not the ball.
    if (last && s.t - last.t < 1 && Math.hypot(ball[0] - last.x, ball[1] - last.y) / (s.t - last.t) > BALL_JUMP_MS) continue;
    seen.push({ t: s.t });
    const v = last && s.t - last.t <= 0.5 ? Math.hypot(ball[0] - last.x, ball[1] - last.y) / (s.t - last.t) : null;
    last = { t: s.t, x: ball[0], y: ball[1] };
    if (v !== null && v > FLIGHT_MS) continue;
    let dH = Infinity;
    let dA = Infinity;
    for (const o of s.objs) {
      const pos = o[7];
      if (!pos) continue;
      // Only the players within reach count (further away, a team is as unlikely as at the reach itself).
      const d = Math.hypot(pos[0] - ball[0], pos[1] - ball[1]);
      if (d >= reach) continue;
      const side = sideOf(o, ctx.map);
      if (side === "home") dH = Math.min(dH, d);
      else if (side === "away") dA = Math.min(dA, d);
    }
    if (Math.min(dH, dA) >= reach) continue;
    eH[i] = -Math.min(dH, reach) / POSSESSION_SIGMA_M;
    eA[i] = -Math.min(dA, reach) / POSSESSION_SIGMA_M;
    info[i] = 1;
  }
  const lastSeen = (t: number) => {
    const i = lowerBound(seen, t, true) - 1;
    return i >= 0 ? seen[i].t : -Infinity;
  };
  const out: Possession[] = [];
  const postT: number[] = [];
  const postH: number[] = [];
  for (const [from, to] of playStretches(ctx.data, ctx.rules)) {
    const [a, b] = span(S, from, to);
    const idx: number[] = [];
    for (let i = a; i < b; i++) if (info[i]) idx.push(i);
    const raw: Possession[] = [];
    let g0 = 0;
    for (let g = 1; g <= idx.length; g++) {
      if (g < idx.length && S[idx[g]].t - lastSeen(S[idx[g]].t - 0.01) <= BALL_GONE_S) continue;
      const seg = idx.slice(g0, g);
      g0 = g;
      const m = seg.length;
      if (!m) continue;
      // Viterbi, and the forward pass of the posterior alongside it.
      const back = new Uint8Array(m * 2);
      const stayL = new Float64Array(m);
      const moveL = new Float64Array(m);
      const fH = new Float64Array(m);
      const fA = new Float64Array(m);
      let cH = eH[seg[0]];
      let cA = eA[seg[0]];
      fH[0] = cH;
      fA[0] = cA;
      for (let k = 1; k < m; k++) {
        const steps = Math.max(1, Math.round((S[seg[k]].t - S[seg[k - 1]].t) / POSSESSION_STEP_S));
        const pStay = 0.5 * (1 + Math.pow(1 - 2 * POSSESSION_SWITCH, steps));
        const ls = (stayL[k] = Math.log(pStay));
        const lw = (moveL[k] = Math.log(1 - pStay));
        const hh = cH + ls;
        const ha = cA + lw;
        const aa = cA + ls;
        const ah = cH + lw;
        back[k * 2] = hh >= ha ? 0 : 1;
        back[k * 2 + 1] = aa >= ah ? 1 : 0;
        cH = Math.max(hh, ha) + eH[seg[k]];
        cA = Math.max(aa, ah) + eA[seg[k]];
        fH[k] = logAdd(fH[k - 1] + ls, fA[k - 1] + lw) + eH[seg[k]];
        fA[k] = logAdd(fA[k - 1] + ls, fH[k - 1] + lw) + eA[seg[k]];
      }
      const st = new Uint8Array(m);
      st[m - 1] = cH >= cA ? 0 : 1;
      for (let k = m - 1; k > 0; k--) st[k - 1] = back[k * 2 + st[k]];
      let bH = 0;
      let bA = 0;
      for (let k = m - 1; k >= 0; k--) {
        postT.push(S[seg[k]].t);
        postH.push(1 / (1 + Math.exp(fA[k] + bA - fH[k] - bH)));
        if (k > 0) {
          const nH = logAdd(stayL[k] + eH[seg[k]] + bH, moveL[k] + eA[seg[k]] + bA);
          const nA = logAdd(stayL[k] + eA[seg[k]] + bA, moveL[k] + eH[seg[k]] + bH);
          bH = nH;
          bA = nA;
        }
      }
      let cur: Possession | null = null;
      for (let k = 0; k < m; k++) {
        const t = S[seg[k]].t;
        const side: TeamSide = st[k] === 0 ? "home" : "away";
        if (cur && cur.side === side) {
          cur.end = t;
          continue;
        }
        const before = lastSeen(t - 0.01);
        const visible = t - before <= BALL_LOST_S;
        if (cur) {
          cur.end = visible ? t : Math.min(t, Math.max(cur.end, before + 1));
          raw.push(cur);
        }
        cur = { side, start: cur || raw.length ? t : Math.max(from, t), end: t, won: !!cur && visible };
      }
      if (cur) {
        if (g === idx.length) {
          const seenLast = lastSeen(to);
          cur.end = to - seenLast > BALL_LOST_S ? Math.max(cur.end, seenLast + 1) : to;
        } else cur.end = Math.max(cur.end, lastSeen(S[seg[m - 1]].t + BALL_GONE_S) + 1);
        raw.push(cur);
      }
    }
    out.push(...withoutFlicker(raw));
  }
  const order = postT.map((_, i) => i).sort((x, y) => postT[x] - postT[y]);
  posteriors.set(out, { t: Float64Array.from(order, (i) => postT[i]), home: Float64Array.from(order, (i) => postH[i]) });
  return out;
}

/** A short spell between two of the other team is dropped; neighbours of the same team are one possession. */
function withoutFlicker(raw: Possession[]): Possession[] {
  const kept: Possession[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const prev = kept[kept.length - 1];
    const flicker = p.end - p.start < MIN_POSSESSION_S && prev && raw[i + 1]?.side === prev.side;
    if (flicker) continue;
    if (prev && prev.side === p.side) prev.end = p.end;
    else kept.push({ ...p });
  }
  return kept;
}

function possessionsByTouches(ctx: ProposalContext): Possession[] {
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
    out.push(...withoutFlicker(raw));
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

/** A score lowered by a doubt, never below the threshold that would hide a proposal otherwise shown. */
function lowered(value: number, doubt: number, floor: number): number {
  if (doubt <= 0 || value < floor) return value;
  return Math.round(Math.max(floor, value - doubt) * 100) / 100;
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

const scored = new WeakMap<TagEvent, ScoreInputs>();

/** What an event proposal just made by propose was scored on (eventScore.ts); undefined for phases and for tags from elsewhere. */
export function scoreInputs(e: TagEvent): ScoreInputs | undefined {
  return scored.get(e);
}

/** The proposal with its score: the chance of being right, from the margins of its rule (eventScore.ts). */
function withScore(e: TagEvent, type: ScoreType, visibility: number, x: Record<string, number>): TagEvent {
  e.ai_score = eventScore(type, x);
  scored.set(e, { type, x, visibility: Math.round(Math.min(1, Math.max(0, visibility)) * 100) / 100 });
  return e;
}

/** Shown or not (minScore): an event by how well it was seen, as before its score became a probability; a phase by its score. */
const shownScore = (e: TagEvent) => scored.get(e)?.visibility ?? e.ai_score ?? 0;

const cap = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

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
const BLOCK_NAMES: Record<string, string> = { blocco_basso: "blocco basso", blocco_medio: "blocco medio", pressing_alto: "pressing alto" };
/** A phase right on a threshold loses this much of its score, and less the further it is, down to EDGE_MIN at the margin. */
const EDGE_PENALTY = 0.15;
const EDGE_MIN = 0.05;

/** A phase that could as well be the one next to it: what was measured is within the rules' margin of a threshold. */
export interface PhaseEdge {
  /**
   * What was measured: the height of the defending line. (The depth of the ball against the zone thresholds was
   * tried too and dropped: on open tracking those phases changed hardly more often than the others.)
   */
  what: "linea";
  /** The phase proposed and the one on the other side of the threshold, as written in the reason. */
  between: [string, string];
  measured: number;
  threshold: number;
}

const metres = (v: number) => (Math.round(v * 10) / 10).toString().replace(".", ",");

/** «al limite tra blocco medio e blocco basso: linea a 29 m, soglia 28 m»: the fixed wording phaseEdges reads back. */
function edgeText(e: PhaseEdge): string {
  return `al limite tra ${e.between[0]} e ${e.between[1]}: ${e.what} a ${metres(e.measured)} m, soglia ${metres(e.threshold)} m`;
}

const EDGE_RE = /al limite tra (.+?) e (.+?): (linea) a (\d+(?:,\d+)?) m, soglia (\d+(?:,\d+)?) m/g;

/** The «al limite» notes of a proposal's ai_reason, as data (empty when the phase is clear of every threshold). */
export function phaseEdges(reason: string | null | undefined): PhaseEdge[] {
  const out: PhaseEdge[] = [];
  for (const m of (reason ?? "").matchAll(EDGE_RE)) {
    out.push({ what: m[3] as PhaseEdge["what"], between: [m[1], m[2]], measured: Number(m[4].replace(",", ".")), threshold: Number(m[5].replace(",", ".")) });
  }
  return out;
}

/** How much score a phase loses for a measure at `distance` m from a threshold (0 beyond the margin). */
function edgePenalty(distance: number, margin: number): number {
  return margin > 0 && distance < margin ? EDGE_MIN + (EDGE_PENALTY - EDGE_MIN) * (1 - distance / margin) : 0;
}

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
          out.push(withScore(moment(ctx, {
            moment: "transizione", owner, start: clipStart, end,
            attack_phase: counter ? "contropiede" : "consolidamento",
            defense_phase: press ? "riaggressione" : "ripiegamento",
            ai_reason: `Recupero di ${ctx.names[owner]} a ${formatTime(p.start)} (la clip parte ${Math.round(p.start - clipStart)} s prima): in ${Math.round(quick - p.start)} s ` +
              `palla avanzata di ${Math.max(0, Math.round(ballAdvance))} m` +
              (reach ? `, nell'ultimo terzo dopo ${Math.round(reach.t - p.start)} s` : ", senza arrivare all'ultimo terzo") +
              `; giocatori più avanzati di ${Math.max(0, Math.round(frontAdvance))} m; ` +
              `${near.toFixed(1).replace(".", ",")} giocatori di ${ctx.names[them]} entro ${R.counterpressM} m dalla palla nei primi 2 s`,
          }), "transizione", score(w, 1), {
            seen: w.seen, q: Math.min(1, w.q), counter: counter ? 1 : 0, held: cap(p.end - p.start, 0, 20), press: cap(near, 0, 5),
            sure: possessionConfidence(list, owner, p.start, p.start + 3) ?? 0.75,
            before: possessionConfidence(list, them, p.start - 3, p.start - 0.01) ?? 0.75,
            touches: cap(within(all, p.start, p.start + 3).filter((x) => x.side === owner).length, 0, 10),
            lead: cap(p.start - clipStart, 0, 3),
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
      // On a threshold the phase could as well be the one next to it (a metre of calibration decides): said, and scored lower.
      const edges: PhaseEdge[] = [];
      if (R.edgeMarginM > 0) {
        if (line !== null) {
          // The high threshold only splits pressing alto from blocco medio when enough players are forward.
          const steps: [number, string, string][] = [[R.lineLowM, "blocco_basso", "blocco_medio"]];
          if (high >= R.pressPlayers) steps.push([R.lineHighM, "blocco_medio", "pressing_alto"]);
          for (const [threshold, below, above] of steps) {
            if (Math.abs(line - threshold) >= R.edgeMarginM) continue;
            const [mine, next] = line >= threshold ? [above, below] : [below, above];
            edges.push({ what: "linea", between: [BLOCK_NAMES[mine], BLOCK_NAMES[next]], measured: line, threshold });
          }
        }
      }
      const doubt = edges.reduce((m, e) => Math.max(m, edgePenalty(Math.abs(e.measured - e.threshold), R.edgeMarginM)), 0);
      for (const e of edges) detail += `; ${edgeText(e)}`;
      const labels: LabelMap = {};
      if (R.fillLabels && run.zone < 2) {
        const near = playersNearBall(ctx, them, run.start, run.end, R.pressureM);
        labels.pressione_avv = near >= R.pressurePlayers ? "contrastata" : "libera";
        detail += `; pressione sul portatore: ${near.toFixed(1).replace(".", ",")} avversari entro ${R.pressureM} m (${labels.pressione_avv})`;
      }
      out.push(moment(ctx, {
        moment: "possesso", owner, start: run.start, end: run.end,
        attack_phase: ATTACK[run.zone], defense_phase: defense, labels,
        ai_score: lowered(score(rw, clarity), doubt, R.minScore),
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
      const around = seenAround(ctx, d.path, d.kick.t);
      out.push(withScore(moment(ctx, {
        moment: "possesso", owner: d.side, start, end, attack_phase: "gioco_diretto", defense_phase: "difesa_palla_lunga", labels,
        ai_reason: `Palla lunga di ${ctx.names[d.side]} a ${formatTime(d.kick.t)}: da ${Math.round(d.from)} a ${Math.round(d.to)} m dalla propria porta in ${flight.toFixed(1).replace(".", ",")} s` +
          (d.seen ? "" : ", senza vederne il volo") +
          (duel ? `; primo tocco di ${ctx.names[duel]}` : "; primo tocco non letto") +
          (second ? `, poi palla a ${ctx.names[second]}` : ""),
      }), "gioco_diretto", 0.45 + 0.3 * around + (d.seen ? 0.25 : 0.1), {
        seen: d.seen ? 1 : 0, around, from: d.from, gain: cap(d.to - d.from, 0, 70), to: d.to, flight: cap(flight, 0, 6),
        pace: cap((d.to - d.from) / Math.max(0.2, flight), 0, 35), near: cap(d.kick.near, 0, 3), duel: duel ? 1 : 0,
        mine: d.kick.near <= TOUCH_M && d.kick.side === d.side ? 1 : 0,
        sure: possessionConfidence(list, d.side, d.kick.t - 2, d.kick.t) ?? 0.75,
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
  const moments = out.filter((e) => e.end - e.start >= R.minClipS / 2).filter((e) => e.end - e.start >= 1 && shownScore(e) >= R.minScore && !covered(existing, ctx.videoId, e.start, e.end));
  const events = ballEvents(ctx, dir, list, R).filter(
    (e) => shownScore(e) >= R.minScore && !existing.some((x) => x.video_id === ctx.videoId && x.kind === "event" && x.code === e.code && x.status !== "proposed" && Math.abs((x.at ?? x.start) - (e.at ?? e.start)) <= EVENT_SAME_S),
  );
  // Penalties: not where the analyst already tagged a moment (as for the other moments).
  const pens = penalties(ctx, dir).filter((e) => !covered(existing, ctx.videoId, e.start, e.end));
  return [...moments, ...events, ...pens];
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
/**
 * A shot that went wide or over, seen by the goal kick that follows: the ball lying still in front of goal (this deep,
 * this far either side of the middle) for GOAL_KICK_STILL_S at least, within GOAL_KICK_STILL_M of where it stopped, and an
 * attacker's kick from shooting range towards that goal no longer than GOAL_KICK_BACK_S before. Unlike the branch
 * of shotOutS, the ball may be seen meanwhile (players chasing it, the camera on the goal line). A keeper holding
 * the ball after a save looks the same, and is a shot too.
 */
const GOAL_KICK_DEPTH_M = 7;
const GOAL_KICK_STILL_S = 3;
const GOAL_KICK_STILL_M = 3;
const GOAL_KICK_GAP_S = 2.5;
const GOAL_KICK_BACK_S = 20;
const GOAL_KICK_FAR_N = 5;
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

function ballEvent(ctx: ProposalContext, code: "tiro" | "cross" | "ingresso_area", owner: TeamSide, t: number, visibility: number, reason: string, x: Record<string, number>): TagEvent {
  const [lead, lag] = EVENT_CLIP[code];
  return withScore(withOriginal({
    id: newId(), video_id: ctx.videoId, kind: "event", moment: "", owner, attack_phase: "", defense_phase: "", code,
    at: Math.round(t * 1000) / 1000, start: Math.round(Math.max(0, t - lead) * 1000) / 1000, end: Math.round((t + lag) * 1000) / 1000,
    labels: {}, players: [], note: "", origin: "ai", status: "proposed", ai_score: null, ai_reason: reason,
  }), code, visibility, x);
}

// Penalties: the ball still on the spot, the goalkeeper on his line, then the kick.

/** The penalty spot is this far (m) from the goal line, in the middle of the pitch's width. */
const PENALTY_SPOT_M = 11;
/** How far from the spot (m) the ball may be read: calibration is good to a metre or so near the box. */
const PENALTY_SPOT_TOLERANCE_M = 1.5;
/** Still on the spot for at least this long (s): the referee's whistle, the run-up. A free kick there is rare and quicker. */
const PENALTY_STILL_S = 2;
/** Sightings on the spot this far apart (s) at most are one wait: in between there may be a spare ball or nothing. */
const PENALTY_GAP_S = 1.5;
/** The goalkeeper on his line: within this far (m) of it, and of the middle of the goal. */
const PENALTY_KEEPER_LINE_M = 2.5;
const PENALTY_KEEPER_MID_M = 4;
/** After the kick the ball is looked for this long (s), in front of goal (m from the line, from the middle). */
const PENALTY_AFTER_S = 3;
const PENALTY_GOAL_M = 5;
const PENALTY_GOAL_MID_M = 9;
const PENALTY_CLIP: [number, number] = [3, 8];
/**
 * A penalty is kicked after a long stoppage (whistle, protests, the ball placed, players lined up): a pause that began
 * at least this long (s) before the kick and lasts until this close to it. Without it, the painted spot read as the ball
 * while play goes on, keeper on his line, looks the same.
 */
const PENALTY_PAUSE_BEFORE_S = 6;
const PENALTY_PAUSE_END_S = 5;
/** While waiting only the taker is in the box (the others line up outside it): outfield players there at most. */
const PENALTY_BOX_PLAYERS = 4;

/**
 * Penalties as the codebook's «Rigore» (palla inattiva, one touch, 3 s before and 8 after the kick), for the team that
 * takes it. A penalty is a set piece in a stoppage, kicked from a still ball: the shot rules on the ball's path never see
 * it. Read from the raw sightings in play, not the plausible path: spare balls seen in between would make the spot look
 * like a jump and drop it. The kick is when the ball was last seen on the spot. Checked on the reference set (banco.ts):
 * the spot, the keeper and «towards goal» alone gave 7 penalties for 1 real one, the stoppage and the empty box remove
 * the others (December 2026).
 */
export function penalties(ctx: ProposalContext, dir: Record<TeamSide, "left" | "right">): TagEvent[] {
  const out: TagEvent[] = [];
  const pauses = stoppages(ctx.data, ctx.rules);
  for (const side of ["home", "away"] as const) {
    const d = dir[side];
    const inBox = (p: [number, number]) => toGoal(p[0], d) <= BOX_DEPTH && Math.abs(p[1] - MID_Y) <= BOX_HALF;
    const spotX = d === "right" ? PITCH_LENGTH - PENALTY_SPOT_M : PENALTY_SPOT_M;
    const lineX = d === "right" ? PITCH_LENGTH : 0;
    const onSpot = (p: [number, number]) => Math.hypot(p[0] - spotX, p[1] - MID_Y) <= PENALTY_SPOT_TOLERANCE_M;
    const samples = ctx.data.samples;
    let i = 0;
    while (i < samples.length) {
      const s = samples[i];
      const b = s.ball?.[3];
      if (!b || !PLAY.has(s.shot) || !onSpot(b)) {
        i++;
        continue;
      }
      // One wait on the spot: sightings there no more than PENALTY_GAP_S apart, whatever is seen in between.
      const first = i;
      let last = i;
      let keeper = false;
      for (let j = i; j < samples.length && samples[j].t - samples[last].t <= PENALTY_GAP_S; j++) {
        const q = samples[j];
        const qb = q.ball?.[3];
        if (qb && PLAY.has(q.shot) && onSpot(qb)) last = j;
        for (const o of q.objs) {
          if (o[1] === GOALKEEPER_KIND && o[7] && Math.abs(o[7][0] - lineX) <= PENALTY_KEEPER_LINE_M && Math.abs(o[7][1] - MID_Y) <= PENALTY_KEEPER_MID_M) keeper = true;
        }
      }
      i = last + 1;
      const kick = samples[last].t;
      if (kick - samples[first].t < PENALTY_STILL_S || !keeper) continue;
      if (!pauses.some(([a, b]) => a <= kick - PENALTY_PAUSE_BEFORE_S && b >= kick - PENALTY_PAUSE_END_S)) continue;
      // Outfield players in the box while waiting (not the last second: at the kick they run in).
      const crowd: number[] = [];
      for (let j = first; j <= last && samples[j].t <= kick - 1; j++) {
        crowd.push(samples[j].objs.filter((o) => o[1] !== GOALKEEPER_KIND && (o[2] === 0 || o[2] === 1) && o[7] && inBox(o[7])).length);
      }
      crowd.sort((a, b) => a - b);
      if (crowd.length && crowd[crowd.length >> 1] > PENALTY_BOX_PLAYERS) continue;
      // After the kick: the ball in front of goal, or not seen at all (in the net, behind the goal, a cut to a close-up).
      let toGoalSeen = false;
      let seenElsewhere = false;
      for (let j = last + 1; j < samples.length && samples[j].t - kick <= PENALTY_AFTER_S; j++) {
        const qb = samples[j].ball?.[3];
        if (!qb || !PLAY.has(samples[j].shot)) continue;
        if (Math.abs(qb[0] - lineX) <= PENALTY_GOAL_M && Math.abs(qb[1] - MID_Y) <= PENALTY_GOAL_MID_M) toGoalSeen = true;
        else if (!onSpot(qb)) seenElsewhere = true;
      }
      if (!toGoalSeen && seenElsewhere) continue;
      const wait = Math.round(kick - samples[first].t);
      const [lead, lag] = PENALTY_CLIP;
      out.push(withOriginal({
        id: newId(), video_id: ctx.videoId, kind: "moment", moment: "palla_inattiva", owner: side, attack_phase: "rigore",
        defense_phase: "", code: "", at: null,
        start: Math.round(Math.max(0, kick - lead) * 1000) / 1000, end: Math.round((kick + lag) * 1000) / 1000,
        labels: {}, players: [], note: "", origin: "ai", status: "proposed",
        ai_score: toGoalSeen ? 0.9 : 0.75,
        ai_reason: `Palla ferma sul dischetto per ${wait} s col portiere sulla linea, poi ${toGoalSeen ? "verso la porta" : "non più vista"}`,
      }));
    }
  }
  return out.sort((a, b) => a.start - b.start);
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

/** The possession running at t (up to half a second after its end), in a list in time order. */
function possessionAt(list: Possession[], t: number): Possession | null {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].start <= t) lo = mid + 1;
    else hi = mid;
  }
  // Possessions of different stretches of play never overlap: the last one started is the only candidate.
  const p = list[lo - 1];
  return p && t <= p.end + 0.5 ? p : null;
}

/** An entry into the box across a stretch without the ball: no faster than this (m/s), from this close to goal (m), found by a player (m). */
const ENTRY_GAP_MS = 30;
const ENTRY_FROM_M = 45;
const ENTRY_NEAR_M = 3;

export function ballEvents(ctx: ProposalContext, dir: Record<TeamSide, "left" | "right">, list: Possession[], rules?: Partial<PhaseRules>): TagEvent[] {
  const R = mergeRules(rules ?? ctx.rules);
  const path = ballPath(ctx);
  const out: TagEvent[] = [];
  const last: Record<string, number> = {};
  const add = (e: TagEvent) => {
    const key = `${e.code}:${e.owner}`;
    if (last[key] !== undefined && Math.abs(e.at! - last[key]) < EVENT_GAP_S) return;
    last[key] = e.at!;
    out.push(e);
  };
  const holder = (t: number) => list.find((p) => t >= p.start - 0.5 && t <= p.end + 0.5)?.side ?? null;
  // What every shot is scored on, whichever way it was read (the ball leaves `a` for the goal `side` attacks).
  const shotInputs = (a: BallPoint, side: TeamSide, ga: number): Record<string, number> => {
    const has = possessionAt(list, a.t);
    return {
      seen: seenAround(ctx, path, a.t), range: ga, central: Math.abs(a.y - MID_Y), holds: holder(a.t) === side ? 1 : 0,
      sure: possessionConfidence(list, side, a.t - 2, a.t) ?? 0.75,
      // The defending team has had the ball this long (s): a clearance or a back-pass looks like a shot at its own goal.
      theirs: has && has.side !== side ? cap(a.t - has.start, 0, 5) : 0,
      near: cap(a.near, 0, 5), mine: a.side === side ? 1 : 0,
    };
  };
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
            `Palla dai piedi di ${ctx.names[a.side]} a ${Math.round(ga)} m dalla porta, poi non vista e ritrovata ferma per la rimessa dal fondo`,
            { ...shotInputs(a, a.side, ga), out: 1, wait: cap(dt, 0, 40) }));
        }
      }
      if (R.shotGapS <= 0 || dt > R.shotGapS || !kicked(path, i - 1) || !a.side) continue;
      const d = dir[a.side];
      const ga = toGoal(a.x, d);
      const gb = toGoal(b.x, d);
      const mouth = gb <= GOAL_LINE_M && Math.abs(b.y - MID_Y) <= GOAL_MOUTH_HALF;
      if (ga <= R.shotRangeM && ga > GOAL_LINE_M && Math.abs(a.y - MID_Y) <= SHOT_GAP_WIDE_M && mouth && !b.edge && (ga - gb) / dt >= SHOT_GAP_MS) {
        add(ballEvent(ctx, "tiro", a.side, a.t, 0.45 + 0.35 * seenAround(ctx, path, a.t) + (holder(a.t) === a.side ? 0.2 : 0) - 0.1,
          `Palla dai piedi di ${ctx.names[a.side]} a ${Math.round(ga)} m dalla porta, non vista per ${dt.toFixed(1).replace(".", ",")} s e ritrovata davanti alla porta`,
          { ...shotInputs(a, a.side, ga), gap: 1, wait: cap(dt, 0, 3), v: cap((ga - gb) / dt, 0, 35), post: cap(GOAL_HALF - Math.abs(b.y - MID_Y), -8, GOAL_HALF) }));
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
      // The team defending that goal has had the ball for a while: a back-pass or a clearance, not a shot.
      if (R.shotHolderS > 0) {
        const has = possessionAt(list, a.t);
        if (has && has.side !== side && a.t - has.start >= R.shotHolderS) continue;
      }
      if (ga <= R.shotRangeM && gb < ga && !b.edge && ((speed >= R.shotMs && lands && reaches && kickedBefore(path, i - 1)) || firstTime)) {
        const k = gb / (ga - gb); // steps left to the goal line at this pace
        const yAtLine = b.y + (b.y - a.y) * k;
        const possessor = holder(a.t);
        const onTarget = Math.abs(yAtLine - MID_Y) <= GOAL_HALF;
        // Wide of the posts only counts from close in: from afar it is a pass across the box.
        // Possession is not required: it is read a moment late, and a shot often follows a loose ball.
        if ((onTarget || (Math.abs(yAtLine - MID_Y) <= GOAL_HALF + WIDE_M && ga <= WIDE_RANGE_M)) ) {
          const seen = seenAround(ctx, path, a.t);
          const onlyFirstTime = firstTime && !(speed >= R.shotMs && kickedBefore(path, i - 1));
          let flying = 0;
          for (let j = i + 1; j < path.length && path[j].t - a.t <= SHOT_FLIGHT_S; j++) flying++;
          const inputs = {
            ...shotInputs(a, side, ga), v: cap(speed, 0, 35), over: cap(speed - R.shotMs, -6, 23), post: cap(GOAL_HALF - Math.abs(yAtLine - MID_Y), -WIDE_M, GOAL_HALF),
            target: onTarget ? 1 : 0, first: onlyFirstTime ? 1 : 0, flying: cap(flying, 0, 6), vanishes: seenWithin(path, i, 0.6) ? 0 : 1, end: cap(gb, 0, 35),
          };
          add(ballEvent(ctx, "tiro", side, a.t, 0.45 + 0.35 * seen + (possessor === side ? 0.2 : 0),
            // A ball in the air, seen on the ground, looks faster than it is: only plausible speeds are quoted.
            `Palla ${speed <= 40 ? `a ${Math.round(speed)} m/s` : "molto veloce"} verso la porta da ${Math.round(ga)} m, diretta ${onTarget ? "nello specchio" : "vicino al palo"}` +
              (onlyFirstTime ? " (di prima o di testa)" : ""), inputs));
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
          `Palla dalla fascia (${outside > 0 ? `${outside} m fuori dall'area` : `${Math.round(Math.abs(a.y - MID_Y))} m dal centro`}) dentro l'area in ${(b.t - a.t).toFixed(1).replace(".", ",")} s` + (lost ? ", senza vederne il volo" : ""),
          {
            seen: seenAround(ctx, path, a.t), lost: lost ? 1 : 0, flight: cap(b.t - a.t, 0, 3), pace: cap(flight, 0, CROSS_MAX_MS), wide: cap(Math.abs(a.y - MID_Y) - R.crossWideM, 0, 14),
            deep: toGoal(a.x, d), across: cap(Math.abs(b.y - a.y), 8, 40), holds: holder(a.t) === side ? 1 : 0, near: cap(a.near, 0, 3), mine: a.side === side ? 1 : 0,
            sure: possessionConfidence(list, side, a.t - 2, a.t) ?? 0.75, lands: cap(toGoal(b.x, d), 0, BOX_DEPTH),
          }));
        break;
      }
    }
    const prev = path[i - 1];
    // The ball lost from sight outside the box and found inside it: an entry too, when it got there at a pace a
    // ball can have and somebody is on it (two samples in a row are often not there: the ball drops out).
    const gap = prev ? a.t - prev.t : 0;
    const across = R.entryGapS > 0 && !!prev && gap > 0.5 && gap <= R.entryGapS && !a.edge && toGoal(prev.x, d) <= ENTRY_FROM_M &&
      Math.hypot(a.x - prev.x, a.y - prev.y) / gap <= ENTRY_GAP_MS;
    if (prev && (gap <= 0.5 || across) && !inBox(prev, d) && inBox(a, d)) {
      // Stays in the box for a moment: not a ball flying through it.
      let inside = 0;
      for (let j = lowerBound(path, a.t, true); j < path.length && path[j].t <= a.t + 0.8; j++) if (inBox(path[j], d)) inside++;
      const stays = inside >= 2 || (R.entryGapS > 0 && inside >= 1 && a.near <= ENTRY_NEAR_M);
      if (stays) {
        add(ballEvent(ctx, "ingresso_area", side, a.t, 0.45 + 0.55 * seenAround(ctx, path, a.t) - (across ? 0.1 : 0),
          `Palla di ${ctx.names[side]} entrata nell'area avversaria` + (across ? ` (non vista per ${gap.toFixed(1).replace(".", ",")} s prima)` : ""),
          {
            seen: seenAround(ctx, path, a.t), gap: across ? 1 : 0, wait: across ? cap(gap, 0, 3) : 0, inside: cap(inside, 0, 4), near: cap(a.near, 0, 5), mine: a.side === side ? 1 : 0,
            holds: holder(a.t) === side ? 1 : 0, sure: possessionConfidence(list, side, a.t - 2, a.t + 1) ?? 0.75,
            pace: cap(Math.hypot(a.x - prev.x, a.y - prev.y) / Math.max(0.1, gap), 0, 30), deep: cap(toGoal(a.x, d), 0, BOX_DEPTH), central: Math.abs(a.y - MID_Y),
          }));
      }
    }
  }
  if (R.shotOutS > 0) for (const e of goalKickShots(ctx, path, dir, R, out, shotInputs, holder)) add(e);
  return out.sort((x, y) => x.at! - y.at!);
}

/** Shots wide or over read from the goal kick after them (see GOAL_KICK_DEPTH_M). Not those already proposed in `found`. */
function goalKickShots(
  ctx: ProposalContext, path: BallPoint[], dir: Record<TeamSide, "left" | "right">, R: PhaseRules, found: TagEvent[],
  shotInputs: (a: BallPoint, side: TeamSide, ga: number) => Record<string, number>, holder: (t: number) => TeamSide | null,
): TagEvent[] {
  const out: TagEvent[] = [];
  for (const side of ["home", "away"] as const) {
    const d = dir[side];
    const front = (p: BallPoint) => toGoal(p.x, d) <= GOAL_KICK_DEPTH_M && Math.abs(p.y - MID_Y) <= GOAL_MOUTH_HALF;
    let used = -Infinity;
    for (let i = 0; i < path.length; i++) {
      if (!front(path[i])) continue;
      // The run of sightings lying where path[i] is.
      let k = i;
      while (k + 1 < path.length && path[k + 1].t - path[k].t <= GOAL_KICK_GAP_S && front(path[k + 1]) &&
        Math.hypot(path[k + 1].x - path[i].x, path[k + 1].y - path[i].y) <= GOAL_KICK_STILL_M) k++;
      const still = path[k].t - path[i].t;
      const start = path[i].t;
      if (still < GOAL_KICK_STILL_S) continue;
      i = k;
      // The last kick of an attacker from shooting range, the ball then heading for goal (or lost from sight), and
      // the ball not seen out of shooting range since: play did not go on elsewhere.
      let kick = -1;
      let far = 0;
      for (let j = lowerBound(path, start - 1, false) - 1; j >= 1 && path[j].t >= start - GOAL_KICK_BACK_S && path[j].t > used; j--) {
        const a = path[j];
        const ga = toGoal(a.x, d);
        // A single sighting far away is often a wrong detection (a spare ball, a shirt): play goes on only if seen there a while.
        if (ga > R.shotRangeM + 5 && ++far >= GOAL_KICK_FAR_N) break;
        if (ga > R.shotRangeM + 5) continue;
        if (a.side !== side || !kicked(path, j) || ga > R.shotRangeM || ga <= GOAL_LINE_M || Math.abs(a.y - MID_Y) > SHOT_GAP_WIDE_M) continue;
        const next = path[j + 1];
        if (next && next.t - a.t <= 0.6 && toGoal(next.x, d) >= ga) continue;
        kick = j;
        break;
      }
      if (kick < 0) continue;
      const a = path[kick];
      used = start;
      if (found.some((e) => e.code === "tiro" && e.owner === side && e.at! >= a.t - EVENT_GAP_S && e.at! <= start)) continue;
      const ga = toGoal(a.x, d);
      out.push(ballEvent(ctx, "tiro", side, a.t, 0.45 + 0.2 * seenAround(ctx, path, a.t) + (holder(a.t) === side ? 0.2 : 0),
        `Palla dai piedi di ${ctx.names[side]} a ${Math.round(ga)} m dalla porta, poi ferma davanti alla porta dopo ${Math.round(start - a.t)} s (rimessa dal fondo o palla al portiere)`,
        { ...shotInputs(a, side, ga), out: 1, wait: cap(start - a.t, 0, 40) }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Passes (kicks) from the changes of the ball's velocity. Not used by the proposals yet.

/** A kick: the ball leaves a player this fast at least (m/s)... */
const PASS_OUT_MS = 6;
/** ...from this close to him (m)... */
const PASS_NEAR_M = 2.5;
/** ...and before it was slower than this share of that pace, or going another way (cosine under PASS_TURN). */
const PASS_FASTER = 0.6;
const PASS_TURN = 0.7;
/** It is received where, by a player, it slows under this pace (m/s) or turns; looked for this long (s). */
const PASS_SLOW_MS = 6;
const PASS_MAX_S = 6;
/** Two kicks of a team closer than this (s) are one. */
const PASS_SAME_S = 0.45;

export interface Pass {
  /** When the ball is kicked, and by which team. */
  t: number;
  side: TeamSide;
  from: [number, number];
  /** Where and when somebody has it again; null when the ball is lost from sight first. */
  to: [number, number] | null;
  endT: number | null;
  /** The team that receives it; null when not seen. `complete` = a team-mate. */
  receiver: TeamSide | null;
  complete: boolean | null;
}

/**
 * Every kick read on the ball's path: the ball at a player's feet leaves much faster than it came, or in another
 * direction; it ends where, next to a player, it slows down or turns. Passes, clearances, shots and crosses alike
 * (what kind is not said). Measured against the events of open tracking (scripts/eval/pass_eval.ts; the pace of a kick,
 * PASS_OUT_MS, chosen on match 1 between 5, 6 and 8 m/s, the rest as the reviewer's prototype), on matches 2 and 3:
 * with the tracking as it is 81% of the kicks found and 94% of those read right; as from a video (5 samples a second,
 * the ball lost in flight) 60% and 72%: not good enough yet to propose or count passes from.
 */
export function passes(ctx: ProposalContext): Pass[] {
  const pts = ballPath(ctx);
  const vel = (i: number): [number, number] | null => {
    const a = pts[i];
    const b = pts[i + 1];
    if (!a || !b || b.t - a.t > 0.5 || b.t <= a.t) return null;
    return [(b.x - a.x) / (b.t - a.t), (b.y - a.y) / (b.t - a.t)];
  };
  const out: Pass[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i];
    const vo = vel(i);
    if (!vo || !p.side || p.near > PASS_NEAR_M) continue;
    const so = Math.hypot(vo[0], vo[1]);
    if (so < PASS_OUT_MS) continue;
    const vi = i > 0 && p.t - pts[i - 1].t <= 0.5 ? vel(i - 1) : null;
    if (vi) {
      const si = Math.hypot(vi[0], vi[1]);
      const cos = si > 0 ? (vi[0] * vo[0] + vi[1] * vo[1]) / (si * so) : 1;
      // Already flying the same way: the kick was before.
      if (si > PASS_FASTER * so && cos >= PASS_TURN) continue;
    }
    const last = out[out.length - 1];
    if (last && p.t - last.t < PASS_SAME_S && last.side === p.side) continue;
    const pass: Pass = { t: p.t, side: p.side, from: [p.x, p.y], to: null, endT: null, receiver: null, complete: null };
    for (let j = i + 1; j < pts.length - 1 && pts[j].t - p.t <= PASS_MAX_S; j++) {
      const v = vel(j);
      if (!v) break;
      const s = Math.hypot(v[0], v[1]);
      const before = vel(j - 1);
      const sb = before ? Math.hypot(before[0], before[1]) : 0;
      const cos = before && s > 0 && sb > 0 ? (before[0] * v[0] + before[1] * v[1]) / (sb * s) : 1;
      const q = pts[j];
      if (q.near <= PASS_NEAR_M && q.side && (s < PASS_SLOW_MS || cos < PASS_TURN)) {
        pass.to = [q.x, q.y];
        pass.endT = q.t;
        pass.receiver = q.side;
        pass.complete = q.side === p.side;
        break;
      }
    }
    out.push(pass);
  }
  return out;
}
