/**
 * «Analisi dati» of the team report: where the team builds up, enters the box, crosses, wins the ball high,
 * and the same seen from the other side (what it concedes). Pure, from the confirmed tags of each linked
 * match and its pre-analysis (prepared with ai.prepareAnalysis); runs in the report worker.
 *
 * Positions are in the frame of the team doing the action: x metres from its own goal line (0..105),
 * y metres from its left touchline as it attacks (0..68). Each match uses the analyst's tags of a kind when
 * there are any, else what the pre-analysis reads (ball path, possessions, ball events): `source` says which.
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { isConfirmed } from "../analysis/tagging";
import { attackDirection, PITCH_LENGTH, PITCH_WIDTH } from "../ai/ai";
import { ballEvents, plausible, possessions, type Possession, type ProposalContext } from "../ai/proposals";
import type { PhaseRules } from "../ai/rules";

export interface Pt2 {
  x: number;
  y: number;
}

export type Source = "tag" | "ai";

export interface ZoneInputAnalysis {
  videoId: string;
  data: AnalysisData;
  map: AnalysisInfo["team_map"];
}

export interface ZoneInput {
  /** All items of the match (only confirmed ones count). */
  events: TagEvent[];
  /** The report's team in that match. */
  side: TeamSide;
  analyses: ZoneInputAnalysis[];
  /** The match's own rules (ruleProfiles.effectiveRules): possessions and ball events are read with them. */
  rules?: Partial<PhaseRules>;
}

export interface Collected<T> {
  items: T[];
  /** Matches that gave items, by where they came from. */
  tag: number;
  ai: number;
}

export interface Entry extends Pt2 {
  mode?: string;
}

export interface Cross {
  from: Pt2;
  to: Pt2 | null;
}

export interface Recovery extends Pt2 {
  shot: boolean;
}

export interface TeamZones {
  buildUp: Collected<Pt2>;
  entries: Collected<Entry>;
  crosses: Collected<Cross>;
  recoveries: Collected<Recovery>;
  /** Possessions that went at least PROGRESS_M forward: start and end of the ball. */
  progression: Collected<{ from: Pt2; to: Pt2 }>;
}

export interface ZoneData {
  /** Matches with the team's side known, and with a pre-analysis. */
  matches: number;
  analysed: number;
  /** The team's actions, and the opponents' (in the opponents' frame: drawn turned round). */
  team: TeamZones;
  conceded: TeamZones;
}

/** Recoveries this far from the own goal (m) are «high» (within 40 m of the opponents' goal). */
export const HIGH_X = 65;
/** A shot within this many seconds of a recovery «comes from» it. */
export const SHOT_AFTER_S = 15;
/** Build-up from the AI: a possession starting this close to the own goal (m), lasting at least BUILD_MIN_S. */
export const BUILD_X = 35;
export const BUILD_MIN_S = 4;
/** First pass: the ball moved this far (m) from the start, and is then followed while faster than PASS_MS. */
export const PASS_M = 8;
export const PASS_MS = 6;
export const PROGRESS_M = 15;
export const BOX_X = PITCH_LENGTH - 16.5;
export const BOX_Y0 = (PITCH_WIDTH - 40.32) / 2;
export const BOX_Y1 = PITCH_WIDTH - BOX_Y0;

const PLAY = new Set(["campo_largo", "campo_medio"]);
const other = (s: TeamSide): TeamSide => (s === "home" ? "away" : "home");
const inBox = (p: Pt2) => p.x >= BOX_X && p.y >= BOX_Y0 && p.y <= BOX_Y1;

interface Ball {
  t: number;
  x: number;
  y: number;
}

export interface Video {
  a: ZoneInputAnalysis;
  ball: Ball[];
  dir: Record<TeamSide, "left" | "right">;
  ctx: ProposalContext;
  poss: Possession[] | null;
  aiEvents: TagEvent[] | null;
}

function lowerBound(list: readonly { t: number }[], t: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The ball nearest to `t` (within `within` s), in the frame of `side`. */
function ballAt(v: Video, t: number, side: TeamSide, within = 1): Pt2 | null {
  const i = lowerBound(v.ball, t);
  let best: Ball | null = null;
  for (const k of [i - 1, i]) {
    const b = v.ball[k];
    if (b && Math.abs(b.t - t) <= within && (!best || Math.abs(b.t - t) < Math.abs(best.t - t))) best = b;
  }
  return best ? frame(best, v.dir[side]) : null;
}

export function frame(p: { x: number; y: number }, dir: "left" | "right"): Pt2 {
  return dir === "right" ? { x: p.x, y: p.y } : { x: PITCH_LENGTH - p.x, y: PITCH_WIDTH - p.y };
}

export function video(a: ZoneInputAnalysis, rules?: Partial<PhaseRules>): Video {
  const ball = plausible(a.data.samples.flatMap((s) => (s.ball?.[3] && PLAY.has(s.shot) ? [{ t: s.t, x: s.ball[3][0], y: s.ball[3][1] }] : [])));
  const dir = { home: attackDirection(a.data, a.map, "home"), away: attackDirection(a.data, a.map, "away") };
  return { a, ball, dir, ctx: { data: a.data, map: a.map, videoId: a.videoId, names: { home: "", away: "" }, ...(rules ? { rules } : {}) }, poss: null, aiEvents: null };
}

const possOf = (v: Video) => (v.poss ??= possessions(v.ctx));
const aiOf = (v: Video) => (v.aiEvents ??= ballEvents(v.ctx, v.dir, possOf(v), v.ctx.rules));
const instant = (e: TagEvent) => (e.kind === "event" ? e.at ?? e.start : e.start);

/** Where the first pass of a build-up starting at t0 ends. */
export function firstPassEnd(v: Video, t0: number, side: TeamSide): Pt2 | null {
  const start = ballAt(v, t0, side, 1.5);
  if (!start) return null;
  const i0 = lowerBound(v.ball, t0);
  for (let i = i0; i < v.ball.length && v.ball[i].t <= t0 + 6; i++) {
    const p = frame(v.ball[i], v.dir[side]);
    if (Math.hypot(p.x - start.x, p.y - start.y) < PASS_M) continue;
    let k = i;
    while (k + 1 < v.ball.length && v.ball[k + 1].t - v.ball[k].t > 0 && v.ball[k + 1].t <= t0 + 8) {
      const a = v.ball[k];
      const b = v.ball[k + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t) < PASS_MS) break;
      k++;
    }
    return frame(v.ball[k], v.dir[side]);
  }
  return null;
}

/** Where an entry into the box at `at` started: the ball about 2 s before, outside the box. */
function entryStart(v: Video, at: number, side: TeamSide): Pt2 | null {
  for (const back of [2, 2.5, 3, 1.5, 3.5, 1]) {
    const p = ballAt(v, at - back, side, 0.4);
    if (p && !inBox(p)) return p;
  }
  return null;
}

/** A cross's flight is followed for at most this long (s); the ball is «gone» from the crosser after LEAVE_M. */
export const CROSS_FLIGHT_S = 4;
export const CROSS_LEAVE_M = 6;
/**
 * The flight ends when the ball slows under this pace (m/s) or turns by more than CROSS_TURN_DEG. A player near
 * the ball does not end it: a ball in the air passes over players (measured on Metrica: it made the arrival worse).
 */
export const CROSS_END_MS = 8;
export const CROSS_TURN_DEG = 40;
/** Samples further apart than this (s) are a stretch of flight not seen: the ball is taken where it comes back. */
export const CROSS_GAP_S = 0.5;

const onPitch = (b: { x: number; y: number }) => b.x >= 0 && b.x <= PITCH_LENGTH && b.y >= 0 && b.y <= PITCH_WIDTH;
const clampPitch = (b: Ball): Ball => ({ ...b, x: Math.min(PITCH_LENGTH, Math.max(0, b.x)), y: Math.min(PITCH_WIDTH, Math.max(0, b.y)) });

/**
 * Where the ball of a cross kicked at `at` comes down: the first sample, once the ball has left the crosser,
 * where it slows, turns or has left the pitch; a stretch of flight not seen is
 * bridged to where the ball is seen again. Null when the flight cannot be followed (never the crosser's own spot).
 */
export function crossOf(v: Video, at: number, side: TeamSide): Cross | null {
  const i0 = lowerBound(v.ball, at - 0.25);
  let s0: Ball | null = null;
  for (const k of [i0 - 1, i0, i0 + 1]) {
    const b = v.ball[k];
    if (b && Math.abs(b.t - at) <= 1 && (!s0 || Math.abs(b.t - at) < Math.abs(s0.t - at))) s0 = b;
  }
  if (!s0) return null;
  const from = frame(s0, v.dir[side]);
  const done = (b: Ball | null): Cross => ({ from, to: b ? frame(clampPitch(b), v.dir[side]) : null });
  let prev = s0;
  let left = false;
  let last: Ball | null = null;
  for (let i = lowerBound(v.ball, s0.t + 1e-6); i < v.ball.length && v.ball[i].t <= at + CROSS_FLIGHT_S; i++) {
    const b = v.ball[i];
    const dt = b.t - prev.t;
    if (dt <= 0) continue;
    const far = Math.hypot(b.x - s0.x, b.y - s0.y);
    if (!left) {
      if (far >= CROSS_LEAVE_M) left = true;
      else {
        prev = b;
        continue;
      }
    }
    if (!onPitch(b)) return done(b);
    // A stretch not seen: the ball is back where it came down (or was first played again).
    if (dt > CROSS_GAP_S) return done(b);
    const speed = Math.hypot(b.x - prev.x, b.y - prev.y) / dt;
    if (speed < CROSS_END_MS) return done(b);
    // A sharp turn: the ball was played at the previous sample.
    const ax = prev.x - s0.x;
    const ay = prev.y - s0.y;
    const bx = b.x - prev.x;
    const by = b.y - prev.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la >= CROSS_LEAVE_M && lb > 0.5 && (ax * bx + ay * by) / (la * lb) < Math.cos((CROSS_TURN_DEG * Math.PI) / 180)) return done(prev);
    last = b;
    prev = b;
  }
  // Still flying when the time ran out: the last place seen; a ball that never left the crosser has no arrival.
  return done(left ? last : null);
}

const label = (e: TagEvent, group: string): string => {
  const v = e.labels?.[group];
  return Array.isArray(v) ? v[0] ?? "" : v ?? "";
};

/** One team's actions in one match: tags where the analyst tagged that kind, else the pre-analysis. */
function collect(tags: TagEvent[], videos: Video[], actor: TeamSide, out: TeamZones, tagsOnly = false): void {
  const byVideo = (e: TagEvent) => videos.find((v) => v.a.videoId === e.video_id) ?? null;
  const add = <T>(c: Collected<T>, fromTags: () => T[], fromAi: () => T[]) => {
    const t = fromTags();
    if (t.length) {
      c.items.push(...t);
      c.tag += 1;
      return;
    }
    // R1 «Solo dati sicuri»: nothing read from the pre-analysis alone.
    const a = tagsOnly ? [] : fromAi();
    if (a.length) {
      c.items.push(...a);
      c.ai += 1;
    }
  };
  const mine = tags.filter((e) => e.owner === actor);
  const shotsOf = (list: TagEvent[]) => list.filter((e) => e.code === "tiro" || e.code === "gol").map(instant);
  const tagShots = (v: Video) => shotsOf(mine.filter((e) => e.kind === "event" && byVideo(e) === v));
  const aiShots = (v: Video) => shotsOf(aiOf(v).filter((e) => e.owner === actor));
  const recovery = (v: Video, t: number, shots: number[]): Recovery | null => {
    const p = ballAt(v, t, actor, 1.5);
    return p && p.x >= HIGH_X ? { ...p, shot: shots.some((s) => s > t && s - t <= SHOT_AFTER_S) } : null;
  };
  const nn = <T>(x: T | null): x is T => x != null;

  add(out.buildUp,
    // A build-up: tagged as such, or a «Fase di possesso» with the ball in the low zone.
    () => mine.filter((e) => e.kind === "moment" && (e.attack_phase === "costruzione_bassa" || (e.attack_phase === "fase_possesso" && e.labels?.zona_palla === "bassa"))).map((e) => {
      const v = byVideo(e);
      return v ? firstPassEnd(v, e.start, actor) : null;
    }).filter(nn),
    () => videos.flatMap((v) => possOf(v).filter((p) => p.side === actor && p.end - p.start >= BUILD_MIN_S).map((p) => {
      const s = ballAt(v, p.start, actor, 1.5);
      return s && s.x < BUILD_X ? firstPassEnd(v, p.start, actor) : null;
    }).filter(nn)));

  add(out.entries,
    () => mine.filter((e) => e.kind === "event" && e.code === "ingresso_area").map((e) => {
      const v = byVideo(e);
      const p = v ? entryStart(v, instant(e), actor) : null;
      const mode = label(e, "ingresso_modo");
      return p ? { ...p, ...(mode ? { mode } : {}) } : null;
    }).filter(nn),
    () => videos.flatMap((v) => aiOf(v).filter((e) => e.owner === actor && e.code === "ingresso_area").map((e) => entryStart(v, instant(e), actor)).filter(nn)));

  add(out.crosses,
    () => mine.filter((e) => e.kind === "event" && e.code === "cross").map((e) => {
      const v = byVideo(e);
      return v ? crossOf(v, instant(e), actor) : null;
    }).filter(nn),
    () => videos.flatMap((v) => aiOf(v).filter((e) => e.owner === actor && e.code === "cross").map((e) => crossOf(v, instant(e), actor)).filter(nn)));

  add(out.recoveries,
    () => mine.filter((e) => e.kind === "moment" && e.moment === "transizione" && e.attack_phase).map((e) => {
      const v = byVideo(e);
      // A transition clip starts a little before the recovery: the ball is read at its start plus the lead.
      return v ? recovery(v, e.start + (e.end - e.start > 6 ? 2 : 0), tagShots(v)) : null;
    }).filter(nn),
    () => videos.flatMap((v) => possOf(v).filter((p) => p.side === actor && p.won).map((p) => recovery(v, p.start, aiShots(v))).filter(nn)));

  add(out.progression,
    () => [],
    () => videos.flatMap((v) => possOf(v).filter((p) => p.side === actor).map((p) => {
      const from = ballAt(v, p.start, actor, 1.5);
      const to = ballAt(v, p.end, actor, 1.5);
      return from && to && to.x - from.x >= PROGRESS_M ? { from, to } : null;
    }).filter(nn)));
}

const empty = (): TeamZones => ({
  buildUp: { items: [], tag: 0, ai: 0 },
  entries: { items: [], tag: 0, ai: 0 },
  crosses: { items: [], tag: 0, ai: 0 },
  recoveries: { items: [], tag: 0, ai: 0 },
  progression: { items: [], tag: 0, ai: 0 },
});

/** `tagsOnly` (R1): only the analyst's confirmed tags, never the pre-analysis where they are missing. */
export function zones(inputs: ZoneInput[], tagsOnly = false): ZoneData {
  const out: ZoneData = { matches: 0, analysed: 0, team: empty(), conceded: empty() };
  for (const input of inputs) {
    out.matches += 1;
    const videos = input.analyses.map((a) => video(a, input.rules));
    if (videos.length) out.analysed += 1;
    const tags = input.events.filter((e) => isConfirmed(e) && e.status !== "rejected");
    collect(tags, videos, input.side, out.team, tagsOnly);
    collect(tags, videos, other(input.side), out.conceded, tagsOnly);
  }
  return out;
}

/** The zones of several matches (each from zones([match])) as one: the same as zones(all the matches). */
export function mergeZones(list: ZoneData[]): ZoneData {
  const out: ZoneData = { matches: 0, analysed: 0, team: empty(), conceded: empty() };
  const add = <T>(to: Collected<T>, from: Collected<T>) => {
    to.items.push(...from.items);
    to.tag += from.tag;
    to.ai += from.ai;
  };
  for (const z of list) {
    out.matches += z.matches;
    out.analysed += z.analysed;
    for (const who of ["team", "conceded"] as const) {
      add(out[who].buildUp, z[who].buildUp);
      add(out[who].entries, z[who].entries);
      add(out[who].crosses, z[who].crosses);
      add(out[who].recoveries, z[who].recoveries);
      add(out[who].progression, z[who].progression);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Grids (rows from the own goal, columns from the left), as the model draws them.

export interface Grid {
  /** Cuts along the pitch (x, from the own goal) and across (y, from the left). */
  xs: number[];
  ys: number[];
  /** counts[row][col], row 0 = nearest the own goal. */
  counts: number[][];
  total: number;
}

/** Thirds of the width at the edges of the box, quarters of the length: the build-up map. */
export const BUILD_GRID = { xs: [0, 26.25, 52.5, 78.75, 105], ys: [0, BOX_Y0, BOX_Y1, 68] };
/** The attacking half in 5 lanes (wide, half-space, centre) and 4 bands: box entries and crosses (start). */
export const ATTACK_GRID = { xs: [52.5, 70, 80, BOX_X, 105], ys: [0, BOX_Y0, 24.84, 43.16, BOX_Y1, 68] };
/** The box and its sides in 3 bands: where crosses arrive. */
export const BOX_GRID = { xs: [BOX_X, 94.5, 99.5, 105], ys: [0, BOX_Y0, 24.84, 43.16, BOX_Y1, 68] };
/** Thirds by lanes: progression starts and ends. */
export const THIRDS_GRID = { xs: [0, 35, 52.5, 70, 105], ys: [0, BOX_Y0, 24.84, 43.16, BOX_Y1, 68] };

export function grid(points: Pt2[], g: { xs: number[]; ys: number[] }): Grid {
  const counts = Array.from({ length: g.xs.length - 1 }, () => new Array<number>(g.ys.length - 1).fill(0));
  let total = 0;
  const find = (cuts: number[], v: number) => {
    for (let k = 0; k < cuts.length - 1; k++) if (v >= cuts[k] && (v < cuts[k + 1] || (k === cuts.length - 2 && v <= cuts[k + 1]))) return k;
    return -1;
  };
  for (const p of points) {
    const r = find(g.xs, p.x);
    const c = find(g.ys, p.y);
    if (r < 0 || c < 0) continue;
    counts[r][c] += 1;
    total += 1;
  }
  return { xs: g.xs, ys: g.ys, counts, total };
}

/** Left / centre / right share of a list of points (by the box's edges). */
export function lanes(points: Pt2[]): { left: number; centre: number; right: number } {
  const n = points.length || 1;
  const left = points.filter((p) => p.y < BOX_Y0 + 6).length;
  const right = points.filter((p) => p.y > BOX_Y1 - 6).length;
  return { left: left / n, centre: (points.length - left - right) / n, right: right / n };
}

export function sourceText(c: Collected<unknown>): string {
  if (!c.items.length) return "";
  const parts = [c.tag ? `tag in ${c.tag} gar${c.tag === 1 ? "a" : "e"}` : "", c.ai ? `pre-analisi AI in ${c.ai} gar${c.ai === 1 ? "a" : "e"}` : ""];
  return `${c.items.length} episodi · da ${parts.filter(Boolean).join(" e ")}`;
}
