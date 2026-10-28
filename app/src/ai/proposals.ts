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

/** Ball within this distance of a player's feet: that player has it. */
export const TOUCH_M = 1.5;
/** Touches by the other team needed (within SWITCH_WINDOW_S) to change possession. */
export const SWITCH_TOUCHES = 2;
export const SWITCH_WINDOW_S = 1.2;
/** Stretches of non-play (replays, close-ups, other shots) longer than this break possession. */
export const GAP_S = 2;
/** Ball not seen for longer than this: possession is unknown, and the next one is not a recovery. */
export const BALL_LOST_S = 3;
/** A ball faster than this is travelling (pass, shot, clearance): passing near a player is not a touch. */
export const FLIGHT_MS = 12;
/** First seconds of a possession won from the opponent: a transition. */
export const TRANSITION_S = 5;
export const MIN_POSSESSION_S = 3;
export const MIN_PHASE_S = 4;
/** Ball advance (m) towards goal within the transition for a counter-attack. */
export const COUNTER_M = 15;
/** Players of the team that lost the ball, near it in the first seconds, for a counter-press. */
export const COUNTERPRESS_PLAYERS = 2;
export const COUNTERPRESS_M = 6;
/** Defenders in the opponent's first 40 m for a high press. */
export const HIGH_PRESS_PLAYERS = 3;

const PLAY = new Set(["campo_largo", "campo_medio"]);
const THIRD = PITCH_LENGTH / 3;
const NAMES = ["terzo difensivo", "terzo centrale", "terzo offensivo"];

interface Touch {
  t: number;
  side: TeamSide;
}

interface Possession {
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
}

const other = (s: TeamSide): TeamSide => (s === "home" ? "away" : "home");

/** Distance from the own goal line of the team attacking in direction `dir`. */
const depth = (x: number, dir: "left" | "right") => (dir === "right" ? x : PITCH_LENGTH - x);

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

/** Stretches of play: broken at cuts and where the picture shows no play for more than GAP_S. */
function playStretches(data: AnalysisData): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  let last = 0;
  for (const s of data.samples) {
    const play = PLAY.has(s.shot);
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

/** Stretches of play cut where the ball is not seen for more than BALL_LOST_S. */
function ballStretches(data: AnalysisData): [number, number][] {
  const seen = data.samples.filter((s) => s.ball?.[3] && PLAY.has(s.shot)).map((s) => s.t);
  const out: [number, number][] = [];
  for (const [from, to] of playStretches(data)) {
    const times = seen.filter((t) => t >= from && t <= to);
    let start = from;
    for (let i = 1; i < times.length; i++) {
      if (times[i] - times[i - 1] > BALL_LOST_S) {
        out.push([start, times[i - 1]]);
        start = times[i];
      }
    }
    if (times.length) out.push([start, to]);
  }
  return out.filter(([a, b]) => b > a);
}

/**
 * Team possession: kept until the other team touches the ball SWITCH_TOUCHES
 * times close together. Spells shorter than MIN_POSSESSION_S are noise (a
 * deflection, a wrong touch): they are dropped and their neighbours joined, so
 * one action is not proposed twice with a fake recovery in between.
 */
export function possessions(ctx: ProposalContext): Possession[] {
  const all = touches(ctx);
  const out: Possession[] = [];
  for (const [from, to] of ballStretches(ctx.data)) {
    const list = all.filter((x) => x.t >= from && x.t <= to);
    const raw: Possession[] = [];
    let current: Possession | null = null;
    for (let i = 0; i < list.length; i++) {
      const { t, side } = list[i];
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
      if (current) {
        current.end = t;
        raw.push(current);
      }
      current = { side, start: current ? t : Math.max(from, t), end: t, won: false };
    }
    if (current) {
      current.end = to;
      raw.push(current);
    }
    const kept: Possession[] = [];
    for (const p of raw) {
      if (p.end - p.start < MIN_POSSESSION_S && raw.length > 1) continue;
      const last = kept[kept.length - 1];
      if (last && last.side === p.side) last.end = p.end;
      else {
        if (last) last.end = p.start;
        kept.push({ ...p, won: !!last });
      }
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
  for (const s of data.samples) {
    if (s.t < a || s.t > b) continue;
    n++;
    q += s.q;
    const p = s.ball?.[3];
    if (p && PLAY.has(s.shot)) ball.push({ t: s.t, x: p[0], y: p[1] });
  }
  return { ball, q: n ? q / n : 0, seen: n ? ball.length / n : 0 };
}

function score(w: Window, clarity: number): number {
  return Math.round(Math.min(1, Math.max(0, 0.4 * w.seen + 0.3 * Math.min(1, w.q) + 0.3 * clarity)) * 100) / 100;
}

/** Players of `side` within `radius` m of the ball, averaged over the samples of [a, b]. */
function playersNearBall(ctx: ProposalContext, side: TeamSide, a: number, b: number, radius: number): number {
  let total = 0;
  let n = 0;
  for (const s of ctx.data.samples) {
    const ball = s.ball?.[3];
    if (s.t < a || s.t > b || !ball) continue;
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
  for (const s of ctx.data.samples) {
    if (s.t < a || s.t > b || !s.H) continue;
    n++;
    for (const obj of s.objs) {
      const pos = obj[7];
      if (pos && sideOf(obj, ctx.map) === side && depth(pos[0], opponentDir) < limit) total++;
    }
  }
  return n ? total / n : 0;
}

function moment(ctx: ProposalContext, fields: Partial<TagEvent> & Pick<TagEvent, "moment" | "owner" | "start" | "end">): TagEvent {
  return {
    id: newId(), video_id: ctx.videoId, kind: "moment", attack_phase: "", defense_phase: "", code: "", at: null,
    labels: {}, players: [], note: "", origin: "ai", status: "proposed", ai_score: null, ai_reason: "",
    ...fields,
    start: Math.round(fields.start * 1000) / 1000,
    end: Math.round(fields.end * 1000) / 1000,
  };
}

/** Zone (0 own third, 1 middle, 2 final third) of the ball for the team attacking `dir`, smoothed over ~2 s. */
function zones(w: Window, dir: "left" | "right"): { t: number; zone: number }[] {
  const raw = w.ball.map((b) => ({ t: b.t, zone: Math.min(2, Math.floor(depth(b.x, dir) / THIRD)) }));
  return raw.map((r) => {
    const near = raw.filter((o) => Math.abs(o.t - r.t) <= 1);
    const counts = [0, 0, 0];
    for (const o of near) counts[o.zone]++;
    return { t: r.t, zone: counts.indexOf(Math.max(...counts)) };
  });
}

/** Runs of the same zone, the short ones merged into their neighbour. */
function zoneRuns(z: { t: number; zone: number }[], a: number, b: number): { start: number; end: number; zone: number }[] {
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
    if (runs.length > 1 && runs[i].end - runs[i].start < MIN_PHASE_S) {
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
  const dir = { home: attackDirection(ctx.data, ctx.map, "home"), away: attackDirection(ctx.data, ctx.map, "away") };
  const out: TagEvent[] = [];
  const all = touches(ctx);
  for (const p of possessions(ctx)) {
    if (p.end - p.start < MIN_POSSESSION_S) continue;
    const owner = p.side;
    const them = other(owner);
    const mine = all.filter((x) => x.t >= p.start && x.t <= p.end);
    const clarity = mine.length ? mine.filter((x) => x.side === owner).length / mine.length : 0;
    let from = p.start;

    if (p.won) {
      const end = Math.min(p.end, p.start + TRANSITION_S);
      const w = window(ctx.data, p.start, end);
      const startDepth = w.ball.length ? depth(w.ball[0].x, dir[owner]) : 0;
      const advance = w.ball.length ? Math.max(...w.ball.map((b) => depth(b.x, dir[owner]))) - startDepth : 0;
      const counter = advance >= COUNTER_M;
      const near = playersNearBall(ctx, them, p.start, p.start + 2, COUNTERPRESS_M);
      const press = near >= COUNTERPRESS_PLAYERS;
      out.push(moment(ctx, {
        moment: "transizione", owner, start: p.start, end,
        attack_phase: counter ? "contropiede" : "consolidamento",
        defense_phase: press ? "riaggressione" : "ripiegamento",
        ai_score: score(w, 1),
        ai_reason: `Recupero di ${ctx.names[owner]} a ${formatTime(p.start)}: palla avanzata di ${Math.max(0, Math.round(advance))} m in ${Math.round(end - p.start)} s; ` +
          `${near.toFixed(1).replace(".", ",")} giocatori di ${ctx.names[them]} entro ${COUNTERPRESS_M} m dalla palla nei primi 2 s`,
      }));
      from = end;
    }

    if (p.end - from < MIN_POSSESSION_S) continue;
    const w = window(ctx.data, from, p.end);
    for (const run of zoneRuns(zones(w, dir[owner]), from, p.end)) {
      const rw = window(ctx.data, run.start, run.end);
      let defense = ["blocco_medio", "blocco_medio", "blocco_basso"][run.zone];
      let detail = "";
      if (run.zone === 0) {
        const high = playersHigh(ctx, them, run.start, run.end, dir[owner], 40);
        if (high >= HIGH_PRESS_PLAYERS) defense = "pressing_alto";
        detail = `; ${high.toFixed(1).replace(".", ",")} giocatori di ${ctx.names[them]} nei primi 40 m avversari`;
      }
      out.push(moment(ctx, {
        moment: "possesso", owner, start: run.start, end: run.end,
        attack_phase: ATTACK[run.zone], defense_phase: defense,
        ai_score: score(rw, clarity),
        ai_reason: `Palla a ${ctx.names[owner]} (${Math.round(clarity * 100)}% dei tocchi), nel ${NAMES[run.zone]} per ${Math.round(run.end - run.start)} s; ` +
          `palla vista nel ${Math.round(rw.seen * 100)}% del tempo${detail}`,
      }));
    }
  }
  const existing = ctx.existing ?? [];
  return out.filter((e) => e.end - e.start >= 1 && !covered(existing, ctx.videoId, e.start, e.end));
}
