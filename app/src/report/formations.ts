/**
 * «Formazioni schierate» and «Team overview» of the team report. Pure (runs in the report worker).
 *
 * The pre-analysis has tracks, not identities: for each stretch of a match between substitutions and for
 * each phase (in / out of possession, from proposals.possessions), every sample's outfield players are
 * assigned to the places of that stretch's line-up (ESPN positions, analysis/lineupLayout) by the
 * Hungarian method on the centred shapes, and each place's mean position is labelled with the ESPN player
 * standing there. The formation per phase is counted from the mean shape's lines.
 *
 * Points are on a vertical pitch: x across (0 = the team's left), y along (0 = own goal line), both 0..1.
 */
import type { MatchSheet, OverviewSlot, Player, SheetPlayer, SquadRow, TeamSide, Video } from "../api/types";
import { applySubstitutions, layoutLineup, shortName, type Substitution } from "../analysis/lineupLayout";
import { PERIOD_PARTS } from "../analysis/derive";
import { attackDirection, PITCH_LENGTH, PITCH_WIDTH, sideOf } from "../ai/ai";
import { possessions, type Possession } from "../ai/proposals";
import { assignRoles, hungarian } from "../ai/patterns";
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
    id: `${team}-${k}`, team, number: p.number, name: p.name, role: p.role, starter: p.starter, position: k, pos: p.pos,
  }));
}

/** ESPN layout (the team attacking right) → vertical pitch points. */
function layoutPoints(players: Player[], formation: string): { points: ShapePoint[]; formation: string; ids: string[] } {
  const lu = layoutLineup(players, formation, true);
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

/** Lines of a mean shape from the back (depths in metres): "3-4-2-1". Two to four lines. */
export function formationOf(depths: number[]): string {
  const d = [...depths].sort((a, b) => a - b);
  if (d.length < 6) return "";
  const gaps = d.slice(1).map((v, i) => ({ i: i + 1, g: v - d[i] }));
  let cuts = gaps.filter((x) => x.g >= 4.5).map((x) => x.i);
  const byGap = [...gaps].sort((a, b) => b.g - a.g);
  // At most four lines of outfield players (1-3-4-2-1), as the analyst writes them.
  if (cuts.length > 3) cuts = byGap.slice(0, 3).map((x) => x.i);
  if (cuts.length < 2) cuts = byGap.slice(0, 2).map((x) => x.i);
  cuts.sort((a, b) => a - b);
  const lines: number[] = [];
  let prev = 0;
  for (const c of [...cuts, d.length]) {
    lines.push(c - prev);
    prev = c;
  }
  return lines.join("-");
}

/** Mean positions of the places of a template (vertical-pitch points), in the samples of the ranges where `side` is in `phase`. */
function meanShape(ctxs: Ctx[], ranges: { videoId: string; a: number; b: number }[], side: TeamSide, phase: 1 | -1, template: Pt[]): { places: (Pt | null)[]; keeper: Pt | null; seconds: number } | null {
  // Samples: the side's outfield players in its frame (metres: depth from own goal, y from its left).
  const sets: { pts: Pt[]; keeper: Pt | null }[] = [];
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
      const pts: Pt[] = [];
      let keeper: Pt | null = null;
      for (const o of s.objs) {
        if (!o[7] || sideOf(o, c.a.map) !== side) continue;
        const f = frame({ x: o[7][0], y: o[7][1] }, c.dir[side]);
        if (o[1] === KEEPER) keeper = [f.x, f.y];
        else if (o[1] === 0) pts.push([f.x, f.y]);
      }
      if (pts.length < MIN_PLAYERS) continue;
      last = s.t;
      sets.push({ pts: pts.slice(0, 12), keeper });
    }
  }
  const dt = STRIDE_S;
  if (sets.length * dt < MIN_SHAPE_S || !template.length) return null;
  const centre = (pts: Pt[]): Pt => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  let roles = template.map((p) => [...p] as Pt);
  const rc = centre(roles);
  roles = roles.map((p) => [p[0] - rc[0], p[1] - rc[1]]);
  let sums: number[][] = [];
  for (let pass = 0; pass < 3; pass++) {
    sums = roles.map(() => [0, 0, 0, 0, 0]);   // abs x, abs y, centred x, centred y, n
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
      });
    }
    roles = sums.map((s, j) => (s[4] ? [s[2] / s[4], s[3] / s[4]] : roles[j]));
  }
  const keepers = sets.filter((s) => s.keeper).map((s) => s.keeper!);
  return {
    places: sums.map((s) => (s[4] >= sets.length * 0.2 ? [s[0] / s[4], s[1] / s[4]] : null)),
    keeper: keepers.length ? centre(keepers) : null,
    seconds: Math.round(sets.length * dt),
  };
}

const toVertical = (p: Pt): { x: number; y: number } => ({ x: Math.min(1, Math.max(0, p[1] / PITCH_WIDTH)), y: Math.min(1, Math.max(0, p[0] / PITCH_LENGTH)) });
const fromVertical = (p: { x: number; y: number }): Pt => [p.y * 45 + 5, p.x * PITCH_WIDTH];

/** A team's line-up after the substitutions done before a moment. */
function lineupAt(players: Player[], formation: string, subs: Substitution[]): { points: ShapePoint[]; formation: string } {
  const lu = layoutLineup(players, formation, true);
  const spots = applySubstitutions(lu.spots, players, subs);
  return {
    formation: lu.formation,
    points: spots.map((s) => ({ x: s.y, y: Math.min(0.95, (s.x / 0.5) * 0.92 + 0.02), number: s.player.number, name: s.player.name, ...(s.sub ? { changed: true } : {}) })),
  };
}

const subsOf = (sheet: MatchSheet, side: TeamSide, upTo: number): Substitution[] =>
  sheet.subs
    .filter((s) => s.side === side && s.seconds != null && (s.period - 1) * 2700 + s.seconds! <= upTo)
    .map((s) => ({ side, period: s.period, seconds: s.seconds!, minute: s.minute, players: [s.out, s.in] as [string, string] }));

/** Shapes of one match for the report's team (sheet.side). */
export function matchShapes(sheet: MatchSheet, analyses: ZoneInputAnalysis[], videos: VideoMeta[]): MatchShapes {
  const side = sheet.side;
  const opp: TeamSide = side === "home" ? "away" : "home";
  const team = asPlayers(sheet.players, side);
  const them = asPlayers(sheet.opponents, opp);
  const ctxs: Ctx[] = analyses.map((a) => ({
    a,
    dir: { home: attackDirection(a.data, a.map, "home"), away: attackDirection(a.data, a.map, "away") },
    poss: possessions({ data: a.data, map: a.map, videoId: a.videoId, names: { home: "", away: "" } }),
  }));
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
        if (p) players.push({ ...outfield[j], ...toVertical(p) });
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
  const usable = sheets.filter((s) => s.players.filter((p) => p.starter).length >= 10);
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
  const used = new Set<string>();
  const out: OverviewSlot[] = slots.map((q, j) => {
    const ranked = [...tally[j]].sort((a, b) => b[1].n - a[1].n || b[1].recent - a[1].recent);
    const starter = ranked.find(([n]) => !used.has(plain(n)))?.[0] ?? q.name;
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
