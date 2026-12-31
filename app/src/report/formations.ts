/**
 * «Formazioni schierate» and «Team overview» of the team report. Pure (runs in the report worker).
 *
 * The pre-analysis has tracks, not identities: for each stretch of a match between substitutions and for
 * each phase (in / out of possession, from proposals.possessions), every sample's outfield players are
 * assigned to the places of that stretch's line-up (ESPN positions, analysis/lineupLayout) by the
 * Hungarian method on the centred shapes. What comes out are PLACES («posti»), not players: a place keeps the
 * number and surname of its ESPN player only where the assignment is stable (`ShapePoint.stable`, NAME_STABLE),
 * otherwise only its role. The formation per phase is read from the mean shape's lines (formationOf).
 *
 * Points are on a vertical pitch: x across (0 = the team's left), y along (0 = own goal line), both 0..1.
 */
import type { MatchSheet, OverviewSlot, Player, SheetPlayer, SquadRow, TeamSide, Video } from "../api/types";
import { applySubstitutions, layoutLineup, shortName, type Substitution } from "../analysis/lineupLayout";
import { PERIOD_PARTS } from "../analysis/derive";
import { attackDirection, PITCH_LENGTH, PITCH_WIDTH, sideOf } from "../ai/ai";
import { possessions, type Possession } from "../ai/proposals";
import type { PhaseRules } from "../ai/rules";
import { assignRoles, hungarian } from "../ai/patterns";
import { positionsFor } from "./sheets";
import { frame, type ZoneInputAnalysis } from "./zones";

type Pt = [number, number];

export interface ShapePoint {
  /** 0..1 across (left → right) and along (own goal → opponents' goal). */
  x: number;
  y: number;
  number: number | null;
  name: string;
  /** Came on in the substitutions that open this stretch. */
  changed?: boolean;
  /** The place's role, short and in Italian ("DC", "TS", "ATT"…): always drawn. */
  role?: string;
  /**
   * Mean positions only: how firmly the place is one player's (0..1, see NAME_STABLE). Number and surname are
   * drawn only on stable places; the others are a role alone.
   */
  stability?: number;
  stable?: boolean;
}

export interface PhaseShape {
  players: ShapePoint[];
  opponents: { x: number; y: number }[];
  formation: string;
  oppFormation: string;
  seconds: number;
}

export interface StretchShape {
  /** "1'", "46'"…: where the stretch starts, and the substitutions that open it. */
  from: string;
  subs: { minute: string; in: string; out: string }[];
  /** ESPN line-up of the stretch (always there). */
  lineup: ShapePoint[];
  fp: PhaseShape | null;
  fnp: PhaseShape | null;
}

export interface MatchShapes {
  stretches: StretchShape[];
  /** The pre-analysis could be used (at least one stretch has a phase shape). */
  analysed: boolean;
  /** No ESPN sheet: places of a generic 4-4-2, players without names (open tracking data with anonymous teams). */
  anonymous?: boolean;
}

/** A sheet without names for a match with tracking but no ESPN line-ups: the shapes still come from the data. */
export function anonymousSheet(side: TeamSide, home = "", away = ""): MatchSheet {
  const eleven = (): SheetPlayer[] => ["G", "LB", "CD-L", "CD-R", "RB", "LM", "CM-L", "CM-R", "RM", "F-L", "F-R"].map((pos) => ({
    name: "", number: null, role: pos === "G" ? "P" : pos.startsWith("F") ? "A" : /CD|LB|RB/.test(pos) ? "D" : "C", pos, starter: true, sub_in: null, sub_out: null,
  }));
  return { home, away, side, formation: "4-4-2", opp_formation: "4-4-2", players: eleven(), opponents: eleven(), subs: [], goals: [] };
}

export type VideoMeta = Pick<Video, "id" | "part" | "kickoff_offset" | "second_half">;

/** Substitutions of one side less than this apart make one change of the stretch. */
export const SAME_CHANGE_S = 240;
/** A phase shape needs this many seconds of samples with at least MIN_PLAYERS outfield players placed. */
export const MIN_SHAPE_S = 20;
export const MIN_PLAYERS = 8;
/** One sample every this many seconds is enough for a mean shape. */
export const STRIDE_S = 0.8;

const PLAY = new Set(["campo_largo", "campo_medio"]);
const KEEPER = 1;

function asPlayers(list: SheetPlayer[], team: TeamSide): Player[] {
  return list.map((p, k) => ({
    id: `${team}-${k}`, team, number: p.number, name: p.name, role: p.role, starter: p.starter, position: k, pos: p.pos, slot_x: p.slot_x, slot_y: p.slot_y,
  }));
}

/** ESPN layout (the team attacking right) → vertical pitch points. */
function layoutPoints(players: Player[], formation: string): { points: ShapePoint[]; formation: string; ids: string[] } {
  const lu = layoutLineup(players, formation, true, true);
  return {
    formation: lu.formation,
    ids: lu.spots.map((s) => s.player.id),
    points: lu.spots.map((s) => ({ x: s.y, y: Math.min(0.95, (s.x / 0.5) * 0.92 + 0.02), number: s.player.number, name: s.player.name })),
  };
}

const minuteOf = (period: number, seconds: number) => `${Math.floor(((period - 1) * 2700 + seconds) / 60) + 1}'`;

/** Change points of the team: substitutions grouped when close. */
export function changes(sheet: MatchSheet): { period: number; seconds: number; subs: MatchSheet["subs"] }[] {
  const own = sheet.subs.filter((s) => s.side === sheet.side && s.seconds != null).sort((a, b) => a.period - b.period || a.seconds! - b.seconds!);
  const out: { period: number; seconds: number; subs: MatchSheet["subs"] }[] = [];
  for (const s of own) {
    const last = out[out.length - 1];
    const abs = (p: number, x: number) => (p - 1) * 2700 + x;
    if (last && abs(s.period, s.seconds!) - abs(last.period, last.seconds) < SAME_CHANGE_S) last.subs.push(s);
    else out.push({ period: s.period, seconds: s.seconds!, subs: [s] });
  }
  return out;
}

/** Video ranges [from, to] of a stretch between two match moments (to = null: the end). */
export function videoRanges(videos: VideoMeta[], from: { period: number; seconds: number }, to: { period: number; seconds: number } | null): { videoId: string; a: number; b: number }[] {
  const out: { videoId: string; a: number; b: number }[] = [];
  for (const period of [1, 2, 3, 4]) {
    if (period < from.period || (to && period > to.period)) continue;
    const lo = period === from.period ? from.seconds : 0;
    const hi = to && period === to.period ? to.seconds : Infinity;
    if (hi <= lo) continue;
    const own = videos.find((v) => v.part === PERIOD_PARTS[period] && v.kickoff_offset != null);
    if (own) {
      out.push({ videoId: own.id, a: own.kickoff_offset! + lo, b: own.kickoff_offset! + hi });
      continue;
    }
    const whole = videos.find((v) => v.part === "ALTRO" && v.kickoff_offset != null);
    if (!whole || period > 2) continue;
    if (period === 1) out.push({ videoId: whole.id, a: whole.kickoff_offset! + lo, b: Math.min(whole.kickoff_offset! + hi, whole.second_half ?? Infinity) });
    else if (whole.second_half != null) out.push({ videoId: whole.id, a: whole.second_half + lo, b: whole.second_half + hi });
  }
  return out;
}

interface Ctx {
  a: ZoneInputAnalysis;
  dir: Record<TeamSide, "left" | "right">;
  poss: Possession[];
}

/** Formations a mean shape is read as (outfield lines from the back), when one fits closely enough. */
export const KNOWN_FORMATIONS = [
  "4-4-2", "4-3-3", "4-5-1", "4-2-4", "3-5-2", "3-4-3", "5-3-2", "5-4-1", "5-2-3",
  "4-2-3-1", "4-1-4-1", "4-4-1-1", "4-3-1-2", "4-3-2-1", "4-1-3-2", "4-2-2-2", "4-1-2-3",
  "3-4-2-1", "3-4-1-2", "3-1-4-2", "3-5-1-1", "3-2-4-1", "5-3-1-1", "5-2-2-1",
];
/** A line more costs this much (m²): a fourth line is read only where it explains the depths that much better. */
export const LINE_COST = 12;
/** Two lines whose mean depths are closer than this (m) are one line. */
export const MIN_LINE_GAP_M = 3;
/** A shape outside KNOWN_FORMATIONS is written only when it fits better than the best known one by this much (m²). */
export const SNAP_MARGIN = 25;
/** With no keeper marked, the deepest player this far (m) behind the next one is the keeper. */
export const KEEPER_GAP_M = 7;

/** Sum of squared distances from the line means, of sorted depths cut into lines of these sizes; Infinity if two lines are too close. */
function lineCost(d: number[], sizes: number[]): number {
  let at = 0;
  let cost = 0;
  let before = -Infinity;
  for (const n of sizes) {
    let mean = 0;
    for (let k = at; k < at + n; k++) mean += d[k];
    mean /= n;
    if (mean - before < MIN_LINE_GAP_M) return Infinity;
    for (let k = at; k < at + n; k++) cost += (d[k] - mean) ** 2;
    before = mean;
    at += n;
  }
  return cost + LINE_COST * sizes.length;
}

/** Every way to cut n players into 3 or 4 lines a team can stand in: 3–5 at the back, 1–5 in the others. */
function shapesOf(n: number): number[][] {
  const out: number[][] = [];
  const rec = (left: number, lines: number[]) => {
    if (lines.length >= 3 && left === 0) out.push(lines);
    if (lines.length >= 4 || left <= 0) return;
    for (let k = lines.length ? 1 : 3; k <= Math.min(5, left); k++) rec(left - k, [...lines, k]);
  };
  rec(n, []);
  return out;
}

/**
 * Lines of a mean shape from the back (depths of the outfield players, m): "3-4-2-1".
 * The depths are cut into 3 or 4 lines by the cut that leaves the players nearest to their line (1D clustering
 * with a price per line); with ten players the answer is the known formation that fits best, unless another
 * plausible shape fits clearly better. Never a line of six, never a back line of one or two. With eleven
 * depths (no keeper marked) the deepest one is taken out when he stands apart.
 */
export function formationOf(depths: number[]): string {
  let d = [...depths].sort((a, b) => a - b);
  if (d.length === 11 || (d.length > 6 && d[1] - d[0] >= 2 * KEEPER_GAP_M)) d = d.slice(1);
  if (d.length < 8 || d.length > 10) return "";
  let best: number[] | null = null;
  let bestCost = Infinity;
  for (const sizes of shapesOf(d.length)) {
    const c = lineCost(d, sizes);
    if (c < bestCost) [best, bestCost] = [sizes, c];
  }
  if (d.length === 10) {
    let known: number[] | null = null;
    let knownCost = Infinity;
    for (const f of KNOWN_FORMATIONS) {
      const sizes = f.split("-").map(Number);
      const c = lineCost(d, sizes);
      if (c < knownCost) [known, knownCost] = [sizes, c];
    }
    if (known && knownCost <= bestCost + SNAP_MARGIN) best = known;
  }
  return best ? best.join("-") : "";
}

/**
 * When a place keeps its player's number and surname. Two measures per place, both without identities:
 * - unambiguous: share of its samples where the player put there is nearer to it than to any other place;
 * - kept: share of its samples whose track stands mostly at that place (tracks that move between places lower it).
 * `stability` is the lower of the two and must reach NAME_STABLE. Tracks that last (tracking data, relinked
 * tracks: LONG_TRACK_S on average) see the swaps of position; with short tracks «kept» says little, so the
 * unambiguous share alone must reach NAME_STABLE_SHORT.
 * Tuned on the three Metrica matches, where identities are known (scripts/eval/report.ts forme): all places
 * named = 68% of the samples belong to the place's main player; named by this rule = 93% (26 places of 120;
 * with tracks broken as on a video 2 of 120: at 0.85 they would be 39, 83% and some at 50%).
 */
export const NAME_STABLE = 0.85;
export const NAME_STABLE_SHORT = 0.9;
export const LONG_TRACK_S = 30;

interface SampleSet {
  pts: Pt[];
  keeper: Pt | null;
  /** Track ids of pts (only for the measures of scripts/eval/report.ts). */
  ids: number[];
}

/** The side's outfield players (its frame, metres: depth from own goal, y from its left) in the samples of the ranges where it is in `phase`. */
function sampleSets(ctxs: Ctx[], ranges: { videoId: string; a: number; b: number }[], side: TeamSide, phase: 1 | -1): SampleSet[] {
  const sets: SampleSet[] = [];
  for (const r of ranges) {
    const c = ctxs.find((x) => x.a.videoId === r.videoId);
    if (!c) continue;
    let last = -Infinity;
    let k = 0;
    for (const s of c.a.data.samples) {
      if (s.t < r.a || s.t > r.b || !PLAY.has(s.shot) || s.t - last < STRIDE_S) continue;
      while (k < c.poss.length && c.poss[k].end < s.t) k++;
      const p = c.poss[k];
      if (!p || s.t < p.start) continue;
      if ((p.side === side ? 1 : -1) !== phase) continue;
      let pts: Pt[] = [];
      let ids: number[] = [];
      let keeper: Pt | null = null;
      for (const o of s.objs) {
        if (!o[7] || sideOf(o, c.a.map) !== side) continue;
        const f = frame({ x: o[7][0], y: o[7][1] }, c.dir[side]);
        if (o[1] === KEEPER) keeper = [f.x, f.y];
        else if (o[1] === 0) {
          pts.push([f.x, f.y]);
          ids.push(o[0]);
        }
      }
      if (!keeper && pts.length >= MIN_PLAYERS + 1) {
        // No keeper marked (open data, a pre-analysis that missed him): the deepest player, when he stands apart.
        let lo = 0;
        for (let j = 1; j < pts.length; j++) if (pts[j][0] < pts[lo][0]) lo = j;
        const next = Math.min(...pts.filter((_, j) => j !== lo).map((q) => q[0]));
        if (next - pts[lo][0] >= KEEPER_GAP_M) {
          keeper = pts[lo];
          pts = pts.filter((_, j) => j !== lo);
          ids = ids.filter((_, j) => j !== lo);
        }
      }
      if (pts.length < MIN_PLAYERS) continue;
      last = s.t;
      sets.push({ pts: pts.slice(0, 12), keeper, ids: ids.slice(0, 12) });
    }
  }
  return sets;
}

interface Fit {
  places: (Pt | null)[];
  /** Per place: share of its samples where the player assigned is nearer to it than to any other place. */
  stability: number[];
  stable: boolean[];
  keeper: Pt | null;
  seconds: number;
}

/** Mean positions of the places of a template over the sets; `seen` is told every assignment of the last pass. */
function fitShape(sets: SampleSet[], template: Pt[], seen?: (place: number, id: number) => void): Fit | null {
  const dt = STRIDE_S;
  if (sets.length * dt < MIN_SHAPE_S || !template.length) return null;
  const centre = (pts: Pt[]): Pt => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  let roles = template.map((p) => [...p] as Pt);
  const rc = centre(roles);
  roles = roles.map((p) => [p[0] - rc[0], p[1] - rc[1]]);
  let sums: number[][] = [];
  const trackCounts = new Map<number, number>();
  const PASSES = 3;
  for (let pass = 0; pass < PASSES; pass++) {
    sums = roles.map(() => [0, 0, 0, 0, 0, 0]);   // abs x, abs y, centred x, centred y, n, unambiguous
    for (const set of sets) {
      const c = centre(set.pts);
      const centred = set.pts.map((p) => [p[0] - c[0], p[1] - c[1]] as Pt);
      const pick = assignRoles(centred, roles);
      pick.forEach((idx, role) => {
        if (idx < 0) return;
        const acc = sums[role];
        acc[0] += set.pts[idx][0];
        acc[1] += set.pts[idx][1];
        acc[2] += centred[idx][0];
        acc[3] += centred[idx][1];
        acc[4] += 1;
        if (pass < PASSES - 1) return;
        const q = centred[idx];
        const own = (q[0] - roles[role][0]) ** 2 + (q[1] - roles[role][1]) ** 2;
        if (roles.every((r, j) => j === role || (q[0] - r[0]) ** 2 + (q[1] - r[1]) ** 2 > own)) acc[5] += 1;
        seen?.(role, set.ids[idx]);
        // Track ids stay under 1e7 and places under 100: one number per pair.
        trackCounts.set(set.ids[idx] * 100 + role, (trackCounts.get(set.ids[idx] * 100 + role) ?? 0) + 1);
      });
    }
    if (pass < PASSES - 1) roles = sums.map((s, j) => (s[4] ? [s[2] / s[4], s[3] / s[4]] : roles[j]));
  }
  const keepers = sets.filter((s) => s.keeper).map((s) => s.keeper!);
  // Track consistency: the share of a place's samples whose track stands mostly at that place.
  const byTrack = new Map<number, number[]>();
  for (const [key, n] of trackCounts) {
    const id = Math.floor(key / 100);
    const row = byTrack.get(id) ?? roles.map(() => 0);
    row[key % 100] += n;
    byTrack.set(id, row);
  }
  const kept = roles.map(() => 0);
  for (const row of byTrack.values()) {
    let m = 0;
    row.forEach((v, j) => {
      if (v > row[m]) m = j;
    });
    kept[m] += row[m];
  }
  const assigned = sums.reduce((n, s) => n + s[4], 0);
  const longTracks = byTrack.size > 0 && (assigned / byTrack.size) * dt >= LONG_TRACK_S;
  return {
    places: sums.map((s) => (s[4] >= sets.length * 0.2 ? [s[0] / s[4], s[1] / s[4]] : null)),
    stability: sums.map((s, j) => (s[4] ? Math.min(s[5], kept[j]) / s[4] : 0)),
    stable: sums.map((s, j) => !!s[4] && Math.min(s[5], kept[j]) / s[4] >= NAME_STABLE && (longTracks || s[5] / s[4] >= NAME_STABLE_SHORT)),
    keeper: keepers.length ? centre(keepers) : null,
    seconds: Math.round(sets.length * dt),
  };
}

function meanShape(ctxs: Ctx[], ranges: { videoId: string; a: number; b: number }[], side: TeamSide, phase: 1 | -1, template: Pt[]): Fit | null {
  return fitShape(sampleSets(ctxs, ranges, side, phase), template);
}

const ctxOf = (a: ZoneInputAnalysis, rules?: Partial<PhaseRules>): Ctx => ({
  a,
  dir: { home: attackDirection(a.data, a.map, "home"), away: attackDirection(a.data, a.map, "away") },
  poss: possessions({ data: a.data, map: a.map, videoId: a.videoId, names: { home: "", away: "" }, ...(rules ? { rules } : {}) }),
});

/**
 * For scripts/eval/report.ts (data with real identities): per place of a generic 4-4-2, the stability the report
 * uses and the purity it stands for (share of the place's samples held by its most frequent real player).
 */
export function slotStability(a: ZoneInputAnalysis, side: TeamSide, phase: 1 | -1, range: [number, number]): { purity: number; stability: number; stable: boolean }[] | null {
  const tpl = lineupAt(asPlayers(anonymousSheet(side).players, side), "4-4-2", []).points.slice(1).map(fromVertical);
  const counts = tpl.map(() => new Map<number, number>());
  const fit = fitShape(sampleSets([ctxOf(a)], [{ videoId: a.videoId, a: range[0], b: range[1] }], side, phase), tpl, (place, id) => counts[place].set(id, (counts[place].get(id) ?? 0) + 1));
  if (!fit) return null;
  return counts.map((c, j) => {
    const v = [...c.values()];
    const total = v.reduce((x, y) => x + y, 0);
    return { purity: total ? Math.max(...v) / total : 0, stability: fit.stability[j], stable: fit.stable[j] };
  });
}

const toVertical = (p: Pt): { x: number; y: number } => ({ x: Math.min(1, Math.max(0, p[1] / PITCH_WIDTH)), y: Math.min(1, Math.max(0, p[0] / PITCH_LENGTH)) });
const fromVertical = (p: { x: number; y: number }): Pt => [p.y * 45 + 5, p.x * PITCH_WIDTH];

/** Short Italian role of a place from its ESPN position ("CD-L" → "DC"), else from the player's role letter. */
export function roleOf(pos: string | null | undefined, role = ""): string {
  const p = (pos ?? "").toUpperCase();
  const base = p.split("-")[0];
  const side = p.endsWith("-L") || /^L/.test(base) ? "S" : p.endsWith("-R") || /^R/.test(base) ? "D" : "";
  if (base === "G" || base === "GK") return "P";
  if (/^(LB|RB)$/.test(base)) return `T${side}`;
  if (/^(LWB|RWB)$/.test(base)) return `E${side}`;
  if (/^(CD|CB|D|SW)$/.test(base)) return "DC";
  if (/^(DM|CDM)$/.test(base)) return "MED";
  if (/^(LM|RM)$/.test(base)) return `E${side}`;
  if (/^(CM|M)$/.test(base)) return "CC";
  if (/^(AM|CAM)$/.test(base)) return "TRQ";
  if (/^(LW|RW|LF|RF)$/.test(base)) return `A${side}`;
  // ESPN writes the two behind the striker of a 3-4-2-1 as CF-L / CF-R.
  if (base === "CF" && side) return "TRQ";
  if (/^(F|CF|S|ST)$/.test(base)) return "ATT";
  return { P: "P", D: "DIF", C: "CEN", A: "ATT" }[role] ?? "";
}

/**
 * Role of the j-th place of a formation (keeper first, then from the back and from the left). It comes from the
 * formation, not from the source's position of the player: ESPN gives a 3-5-2 two CF-L / CF-R and a double pivot LM and RM.
 */
export function placeRole(formation: string, j: number, player?: { pos?: string | null; role?: string }): string {
  return roleOf(positionsFor(formation)?.[j] ?? player?.pos, player?.role);
}

/** A team's line-up after the substitutions done before a moment. */
function lineupAt(players: Player[], formation: string, subs: Substitution[]): { points: ShapePoint[]; formation: string } {
  const lu = layoutLineup(players, formation, true, true);
  // The keeper first, whatever order the places came in: who draws and who measures count on it.
  lu.spots.sort((a, b) => Number(b.player.role === "P") - Number(a.player.role === "P"));
  const spots = applySubstitutions(lu.spots, players, subs);
  // FotMob's places come in the source's order: line by line only once sorted.
  const sorted = lu.spots.every((s) => s.player.slot_x != null) ? [...lu.spots].sort((a, b) => a.x - b.x || a.y - b.y) : lu.spots;
  const full = lu.spots.length === 11;
  return {
    formation: lu.formation,
    points: spots.map((s, j) => ({
      x: s.y, y: Math.min(0.95, (s.x / 0.5) * 0.92 + 0.02), number: s.player.number, name: s.player.name,
      role: lu.spots[j] ? placeRole(full ? lu.formation : "", sorted.indexOf(lu.spots[j]), lu.spots[j].player) : "", ...(s.sub ? { changed: true } : {}),
    })),
  };
}

const subsOf = (sheet: MatchSheet, side: TeamSide, upTo: number): Substitution[] =>
  sheet.subs
    .filter((s) => s.side === side && s.seconds != null && (s.period - 1) * 2700 + s.seconds! <= upTo)
    .map((s) => ({ side, period: s.period, seconds: s.seconds!, minute: s.minute, players: [s.out, s.in] as [string, string] }));

/** Shapes of one match for the report's team (sheet.side); `rules` = the match's own rules (possessions). */
export function matchShapes(sheet: MatchSheet, analyses: ZoneInputAnalysis[], videos: VideoMeta[], rules?: Partial<PhaseRules>): MatchShapes {
  const side = sheet.side;
  const opp: TeamSide = side === "home" ? "away" : "home";
  const team = asPlayers(sheet.players, side);
  const them = asPlayers(sheet.opponents, opp);
  const ctxs: Ctx[] = analyses.map((a) => ctxOf(a, rules));
  const points = changes(sheet);
  const bounds = [{ period: 1, seconds: 0, subs: [] as MatchSheet["subs"] }, ...points];
  const stretches: StretchShape[] = [];
  let analysed = false;
  bounds.forEach((b, k) => {
    const next = bounds[k + 1] ?? null;
    // Every substitution of the change counts (they may be minutes apart); only those come in boxed.
    const at = Math.max((b.period - 1) * 2700 + b.seconds, ...b.subs.map((s) => (s.period - 1) * 2700 + (s.seconds ?? 0))) + 1;
    const fresh = new Set(b.subs.map((s) => s.in));
    const mark = (pts: ShapePoint[]) => pts.map(({ changed: _, ...p }) => (fresh.has(p.name) ? { ...p, changed: true } : p));
    const mine = lineupAt(team, sheet.formation, subsOf(sheet, side, at));
    mine.points = mark(mine.points);
    const theirs = lineupAt(them, sheet.opp_formation, subsOf(sheet, opp, at));
    const ranges = videoRanges(videos, b, next);
    const shape = (phase: 1 | -1): PhaseShape | null => {
      if (!ctxs.length || !ranges.length) return null;
      const outfield = mine.points.slice(1);
      const tpl = outfield.map(fromVertical);
      const m = meanShape(ctxs, ranges, side, phase, tpl);
      if (!m) return null;
      const players: ShapePoint[] = [];
      if (mine.points[0]) players.push({ ...mine.points[0], ...(m.keeper ? toVertical(m.keeper) : { y: 0.05 }) });
      m.places.forEach((p, j) => {
        if (p) players.push({ ...outfield[j], ...toVertical(p), stability: Math.round(m.stability[j] * 100) / 100, stable: m.stable[j] });
      });
      const o = meanShape(ctxs, ranges, opp, (phase === 1 ? -1 : 1) as 1 | -1, theirs.points.slice(1).map(fromVertical));
      // Opponents in the team's frame (they attack the other way).
      const opponents = (o?.places ?? []).filter((p): p is Pt => !!p).map((p) => toVertical([PITCH_LENGTH - p[0], PITCH_WIDTH - p[1]]));
      return {
        players, opponents, seconds: m.seconds,
        formation: `1-${formationOf(m.places.filter((p): p is Pt => !!p).map((p) => p[0]))}`,
        oppFormation: o ? `1-${formationOf(o.places.filter((p): p is Pt => !!p).map((p) => p[0]))}` : "",
      };
    };
    const fp = shape(1);
    const fnp = shape(-1);
    if (fp || fnp) analysed = true;
    stretches.push({
      from: k === 0 ? "1'" : b.subs[0]?.minute || minuteOf(b.period, b.seconds),
      subs: b.subs.map((s) => ({ minute: s.minute, in: s.in, out: s.out })),
      lineup: mine.points, fp, fnp,
    });
  });
  return { stretches, analysed };
}

/** The team as it ended the match: whoever came on stands where the player he replaced stood, and is marked. */
export function finalLineup(sheet: MatchSheet): ShapePoint[] {
  const { points } = lineupAt(asPlayers(sheet.players, sheet.side), sheet.formation, subsOf(sheet, sheet.side, Infinity));
  return points;
}

// ---------------------------------------------------------------------------
// Probable formation (Team overview)

const plain = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function findRow(squad: SquadRow[], name: string): SquadRow | null {
  const p = plain(name);
  return squad.find((r) => plain(r.name) === p) ?? squad.find((r) => plain(shortName(r.name)) === plain(shortName(name))) ?? null;
}

const footShort = (f: string) => (/^sin/i.test(f) ? "Sx" : /^des/i.test(f) ? "Dx" : /^amb/i.test(f) ? "Dx/Sx" : "");

/** "14 Shomurodov 190 Dx" from the squad table (what is unknown is left out). */
export function playerLine(name: string, squad: SquadRow[], number?: number | null, upper = false): string {
  const r = findRow(squad, name);
  const surname = shortName(name);
  return [r?.number ?? number ?? "", upper ? surname.toUpperCase() : surname, r?.height ?? "", footShort(r?.foot ?? "")].filter((x) => x !== "" && x != null).join(" ");
}

/**
 * Probable formation from the matches' sheets: the most used formation (or the one asked), places from the most
 * recent match with it; for each place the player who started there most (latest match wins a tie) and, under him,
 * the others who started there or came on for him.
 */
export function probableXI(sheets: MatchSheet[], squad: SquadRow[], formation = ""): { formation: string; slots: OverviewSlot[] } | null {
  const usable = sheets.filter((s) => s.players.filter((p) => p.starter && p.name.trim()).length >= 10);
  if (!usable.length) return null;
  const counts = new Map<string, number>();
  for (const s of usable) if (s.formation) counts.set(s.formation, (counts.get(s.formation) ?? 0) + 1);
  const chosen = formation || [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || usable[0].formation;
  const ref = usable.find((s) => s.formation === chosen) ?? usable[0];
  const refLayout = layoutPoints(asPlayers(ref.players, ref.side), chosen);
  const slots = refLayout.points;
  const tally = slots.map(() => new Map<string, { n: number; recent: number }>());
  usable.forEach((s, age) => {
    const players = asPlayers(s.players, s.side);
    const lay = layoutPoints(players, s.formation);
    // Places of this match onto the reference ones (Hungarian on the drawing's coordinates).
    const cost = lay.points.map((p) => slots.map((q) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2 * 1.5));
    const n = Math.max(cost.length, slots.length);
    const square = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i < cost.length && j < slots.length ? cost[i][j] : 0)));
    const pick = hungarian(square);
    pick.forEach((slot, i) => {
      if (i >= lay.points.length || slot >= slots.length) return;
      const name = lay.points[i].name;
      const cur = tally[slot].get(name) ?? { n: 0, recent: -age };
      cur.n += 1;
      tally[slot].set(name, cur);
      // Who came on for him counts half.
      for (const sub of s.subs.filter((x) => x.side === s.side && plain(x.out) === plain(name))) {
        const c2 = tally[slot].get(sub.in) ?? { n: 0, recent: -age };
        c2.n += 0.5;
        tally[slot].set(sub.in, c2);
      }
    });
  });
  // Starters chosen all together (Hungarian): place by place, a player regular elsewhere was taken by the first
  // place where he had also played once, and the place he plays in every week got someone else.
  const names: string[] = [];
  for (const t of tally) for (const n of t.keys()) if (!names.some((m) => plain(m) === plain(n))) names.push(n);
  const score = (j: number, name: string) => {
    const hit = [...tally[j]].find(([n]) => plain(n) === plain(name))?.[1];
    return hit ? hit.n + (hit.recent + 100) * 1e-4 : 0;
  };
  const size = Math.max(slots.length, names.length);
  const pickName = hungarian(Array.from({ length: size }, (_, j) => Array.from({ length: size }, (_, i) => (j < slots.length && i < names.length ? -score(j, names[i]) : 0))));
  const used = new Set<string>();
  const chosenAt = slots.map((_, j) => {
    const name = names[pickName[j]];
    return name && score(j, name) > 0 ? name : null;
  });
  for (const n of chosenAt) if (n) used.add(plain(n));
  const out: OverviewSlot[] = slots.map((q, j) => {
    const ranked = [...tally[j]].sort((a, b) => b[1].n - a[1].n || b[1].recent - a[1].recent);
    const starter = chosenAt[j] ?? ranked.find(([n]) => !used.has(plain(n)))?.[0] ?? q.name;
    used.add(plain(starter));
    return { x: q.x, y: q.y, starter, alternatives: "", _ranked: ranked.map(([n]) => n) } as OverviewSlot & { _ranked: string[] };
  });
  // Alternatives: others seen at the place, not starters elsewhere, at most two.
  for (const s of out as (OverviewSlot & { _ranked: string[] })[]) {
    const alts = s._ranked.filter((n) => !used.has(plain(n))).slice(0, 2);
    s.alternatives = alts.map((n) => playerLine(n, squad)).join("\n");
    delete (s as Partial<typeof s>)._ranked;
  }
  return { formation: chosen, slots: out };
}
