import type { MatchEvent, Player, TeamSide, Video } from "../api/types";
import { PERIOD_PARTS } from "./derive";

/**
 * Lineup on the pitch: the starters as numbered dots, placed by formation line and by side.
 * Pure logic (tested in lineup.test.ts); the drawing is in Lineup.tsx.
 */

/** A dot on the pitch. x and y are in [0, 1] over the whole pitch: x = 0 is the left touchline, y = 0 the top. */
export interface Spot {
  player: Player;
  x: number;
  y: number;
  /** Lines from the front (0 = the most advanced). Even and odd put the name on opposite sides of the dot. */
  front: number;
  /** Set when this player came on: he stands where the player he replaced stood. */
  sub?: { minute: string; out: Player };
}

export interface Lineup {
  /** Formation as shown ("4-2-3-1"; derived from the roles when ESPN did not give it). */
  formation: string;
  spots: Spot[];
  /** True when the team's own goal is on the left of the drawing. */
  defendsLeft: boolean;
}

// Depth of each ESPN position: 0 = defence, 4.2 = striker. Sorts the outfield players into the formation's lines,
// and inside a line moves them a little (in a 3-5-2 the central midfielders behind, the playmaker ahead).
const DEPTH: Record<string, number> = {
  CD: 0, CB: 0, D: 0, LB: 0, RB: 0, LWB: 0.2, RWB: 0.2, SW: 0,
  DM: 1, CM: 1.5, M: 1.5, LM: 2, RM: 2, AM: 2.5,
  LW: 3, RW: 3, LF: 3, RF: 3, F: 4.2, CF: 4, ST: 4.2, S: 4.2,
};
// Depth of each role letter, when a player has no ESPN position (added by hand or from a paste).
const ROLE_DEPTH: Record<string, number> = { D: 0, C: 1.5, A: 4 };

/**
 * "CD-L" → base "CD", side -1; "LB" → side -2 (wider than a centre-back on that side); "CM" → 0.
 * Left and right are seen facing the attack.
 */
export function parsePos(pos: string): { base: string; side: number } {
  const [base = "", suffix = ""] = pos.toUpperCase().split("-");
  let side = 0;
  if (suffix === "L") side = -1;
  else if (suffix === "R") side = 1;
  else if (/^L[BMWF]/.test(base)) side = -2;
  else if (/^R[BMWF]/.test(base)) side = 2;
  return { base, side };
}

function depthOf(p: Player): number {
  const { base } = parsePos(p.pos ?? "");
  if (base && DEPTH[base] !== undefined) return DEPTH[base];
  return ROLE_DEPTH[p.role] ?? 1.5;
}

function sideOf(p: Player): number {
  return parsePos(p.pos ?? "").side;
}

/** "4-2-3-1" → [4, 2, 3, 1]; null when it is not a usable formation. */
export function parseFormation(formation: string): number[] | null {
  const parts = formation.split("-").map((n) => Number(n));
  if (parts.length < 2 || parts.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  return parts;
}

// Own half, as fractions of the whole pitch: both teams must fit, with room for the names between the lines.
const KEEPER_X = 0.055;
const FIRST_LINE_X = 0.13;
const LAST_LINE_X = 0.45;
const MAX_GAP = 0.27;
const STAGGER = 0.03;

const PARTICLES = new Set(["de", "di", "da", "del", "della", "dal", "dos", "der", "den", "van", "von", "le", "la", "el", "ben"]);

/** The name under the dot: the surname with its particles ("Ignace van der Brempt" → "Van der Brempt"). */
export function shortName(name: string): string {
  const words = name.trim().split(/\s+/);
  let first = words.length - 1;
  while (first > 1 && PARTICLES.has(words[first - 1].toLowerCase())) first--;
  const surname = words.slice(first).join(" ");
  return surname.charAt(0).toUpperCase() + surname.slice(1);
}

/** Readable number on a shirt colour: dark on light colours, white on dark ones. */
export function inkOn(color: string): "#10151a" | "#ffffff" {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const channel = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  // The black/white crossover of the WCAG contrast ratio.
  return lum > 0.179 ? "#10151a" : "#ffffff";
}

/**
 * Where the team's goal is, from the direction it attacks (drawn on screen, as the top-down view shows it).
 * `attacksRight` is what the pitch shows at the moment: after the half-time change it is the opposite.
 */
export function drawnAttack(direction: "left" | "right", flipped: boolean, teamRight: boolean): boolean {
  if (teamRight) return true;
  return (direction === "right") !== flipped;
}

/**
 * The outfield players (deepest first) in line order. Where a line ends among players of the same depth, the
 * central ones stay in the deeper line and the wide ones go up: in a 3-5-2 whose wing-backs ESPN calls LB and RB,
 * the three centre-backs make the defence (cut by side, a full-back stayed in it and a centre-back went to midfield).
 */
export function intoLines(sorted: Player[], lines: number[]): Player[] {
  const pool = [...sorted];
  const out: Player[] = [];
  for (const count of lines) {
    if (pool.length <= count) {
      out.push(...pool.splice(0));
      break;
    }
    const edge = depthOf(pool[count - 1]);
    const below = pool.filter((p) => depthOf(p) < edge);
    const tied = pool.filter((p) => depthOf(p) === edge).sort((a, b) => Math.abs(sideOf(a)) - Math.abs(sideOf(b)) || sideOf(a) - sideOf(b));
    const line = [...below, ...tied.slice(0, count - below.length)];
    out.push(...line);
    for (const p of line) pool.splice(pool.indexOf(p), 1);
  }
  return out;
}

/**
 * Places the starters. The goalkeeper stands on his own goal line; the outfield players are split into
 * the formation's lines (from the defence forward) and spread across each line, left to right as the
 * team sees them while attacking.
 */
export function layoutLineup(players: Player[], formation: string, attacksRight: boolean, usePlaces = false): Lineup {
  const starters = players.filter((p) => p.starter).slice(0, 11);
  if (usePlaces && starters.length > 0 && starters.every((p) => p.slot_x != null && p.slot_y != null)) {
    return placedLineup(starters, formation, attacksRight);
  }
  const keeper = starters.find((p) => p.role === "P" || parsePos(p.pos ?? "").base === "G" || parsePos(p.pos ?? "").base === "GK") ?? null;
  const outfield = starters.filter((p) => p !== keeper);
  // Deepest first: chunked by the formation's numbers, this gives the lines.
  let sorted = [...outfield].sort((a, b) => depthOf(a) - depthOf(b) || sideOf(a) - sideOf(b));

  let lines = parseFormation(formation) ?? [];
  if (lines.reduce((s, n) => s + n, 0) === sorted.length) sorted = intoLines(sorted, lines);
  if (lines.reduce((s, n) => s + n, 0) !== sorted.length) {
    // No usable formation: lines from the roles (defence, midfield, attack).
    const count = (fn: (p: Player) => boolean) => sorted.filter(fn).length;
    const d = count((p) => depthOf(p) < 1);
    const f = count((p) => depthOf(p) >= 3.5);
    const m = sorted.length - d - f;
    lines = [d, m, f].filter((n) => n > 0);
    formation = lines.join("-");
  }

  // A team attacking right defends the left goal.
  const defendsLeft = attacksRight;
  const flipX = (x: number) => (defendsLeft ? x : 1 - x);
  const flipY = (y: number) => (attacksRight ? y : 1 - y);

  const spots: Spot[] = [];
  // The keeper's name goes with the defenders', unless a centre-back stands straight ahead of him.
  if (keeper) spots.push({ player: keeper, x: flipX(KEEPER_X), y: 0.5, front: lines.length - ((lines[0] ?? 0) % 2 ? 0 : 1) });
  let cursor = 0;
  lines.forEach((count, line) => {
    const row = [...sorted.slice(cursor, cursor + count)].sort((a, b) => sideOf(a) - sideOf(b));
    cursor += count;
    const lineX = lines.length > 1 ? FIRST_LINE_X + (line / (lines.length - 1)) * (LAST_LINE_X - FIRST_LINE_X) : (FIRST_LINE_X + LAST_LINE_X) / 2;
    const meanDepth = row.reduce((sum, p) => sum + depthOf(p), 0) / (row.length || 1);
    // Wide lines reach the flanks; two or three players stay close, as a double pivot or a front pair does.
    const gap = row.length > 1 ? Math.min(0.76 / (row.length - 1), MAX_GAP) : 0;
    row.forEach((player, j) => {
      const x = lineX + (depthOf(player) - meanDepth) * STAGGER;
      const y = 0.5 + (j - (row.length - 1) / 2) * gap;
      spots.push({ player, x: flipX(x), y: flipY(y), front: lines.length - 1 - line });
    });
  });
  return { formation, spots, defendsLeft };
}

// FotMob's places run from the keeper (x = 0.10) to the striker (x = 0.87).
const PLACE_KEEPER = 0.1;
const PLACE_FRONT = 0.87;
const SAME_LINE = 0.02;

/** The starters on the places a source gives. Only with every place known: a half-placed team would look wrong. */
function placedLineup(starters: Player[], formation: string, attacksRight: boolean): Lineup {
  const place = (x: number) => KEEPER_X + (Math.min(Math.max(x, PLACE_KEEPER), PLACE_FRONT) - PLACE_KEEPER) / (PLACE_FRONT - PLACE_KEEPER) * (LAST_LINE_X - KEEPER_X);
  const keeper = starters.reduce((a, b) => (b.slot_x! < a.slot_x! ? b : a));
  // Lines from the front, to keep the names apart as in the other layout.
  const lineXs: number[] = [];
  for (const x of starters.filter((p) => p !== keeper).map((p) => p.slot_x!).sort((a, b) => b - a)) {
    if (!lineXs.length || lineXs[lineXs.length - 1] - x > SAME_LINE) lineXs.push(x);
  }
  const lineOf = (x: number) => lineXs.findIndex((l) => l - x <= SAME_LINE);
  const deepest = starters.filter((p) => p !== keeper && lineOf(p.slot_x!) === lineXs.length - 1).length;
  const spots = starters.map((player): Spot => {
    const x = place(player.slot_x!);
    const y = Math.min(Math.max(player.slot_y!, 0.1), 0.9);
    return {
      player,
      x: attacksRight ? x : 1 - x,
      y: attacksRight ? y : 1 - y,
      front: player === keeper ? lineXs.length - (deepest % 2 ? 0 : 1) : lineOf(player.slot_x!),
    };
  });
  return { formation, spots, defendsLeft: attacksRight };
}

/** The formations the sources give for one team, when they disagree (otherwise empty: nothing to choose). */
export function formationChoices(sourcesJson: string | undefined, side: TeamSide): { formation: string; sources: string[] }[] {
  let sources: Record<string, string> = {};
  try {
    sources = (JSON.parse(sourcesJson || "{}") as Partial<Record<TeamSide, Record<string, string>>>)[side] ?? {};
  } catch {
    return [];
  }
  const labels: Record<string, string> = { espn: "ESPN", fotmob: "FotMob" };
  const out: { formation: string; sources: string[] }[] = [];
  for (const [source, formation] of Object.entries(sources)) {
    if (!formation) continue;
    const known = out.find((c) => c.formation === formation);
    if (known) known.sources.push(labels[source] ?? source);
    else out.push({ formation, sources: [labels[source] ?? source] });
  }
  return out.length > 1 ? out : [];
}

/** The places on the pitch belong to the formation of the source that gave them. */
export function placesFit(sourcesJson: string | undefined, side: TeamSide, formation: string): boolean {
  try {
    return (JSON.parse(sourcesJson || "{}") as Partial<Record<TeamSide, Record<string, string>>>)[side]?.fotmob === formation;
  } catch {
    return false;
  }
}

/** A substitution as a source tells it; the order of the two names is not trusted to say who went off. */
export interface Substitution {
  side: TeamSide;
  period: number;
  seconds: number;
  minute: string;
  players: [string, string];
}

/** The substitutions of the match in the order they happened. */
export function substitutionsOf(events: MatchEvent[]): Substitution[] {
  const out: Substitution[] = [];
  for (const e of events) {
    if (e.kind === "cambio" && e.side && e.players.length === 2) {
      out.push({ side: e.side, period: e.period, seconds: e.seconds, minute: e.minute, players: [e.players[0], e.players[1]] });
    }
  }
  return out.sort((a, b) => a.period - b.period || a.seconds - b.seconds);
}

/**
 * The moment of the match shown at time `t` of a video: period and seconds from that period's kickoff.
 * Null when the video has no kickoff mark, so nothing can be placed on it.
 */
export function matchClock(video: Pick<Video, "part" | "kickoff_offset" | "second_half">, t: number): { period: number; seconds: number } | null {
  if (video.kickoff_offset == null) return null;
  if (video.part === "ALTRO") {
    return video.second_half != null && t >= video.second_half
      ? { period: 2, seconds: t - video.second_half }
      : { period: 1, seconds: t - video.kickoff_offset };
  }
  const period = Object.entries(PERIOD_PARTS).find(([, part]) => part === video.part)?.[0];
  return period ? { period: Number(period), seconds: t - video.kickoff_offset } : null;
}

/** How many of the (sorted) substitutions have happened at that moment. Earlier periods count even without their video. */
export function substitutionsDone(subs: Substitution[], clock: { period: number; seconds: number } | null): number {
  if (!clock) return 0;
  let n = 0;
  while (n < subs.length && (subs[n].period < clock.period || (subs[n].period === clock.period && subs[n].seconds <= clock.seconds))) n++;
  return n;
}

const plainName = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/**
 * Each substitute takes the dot of the player he replaced, so the shape stays the starting one.
 * A name not found in the roster (edited by hand) leaves that dot as it is.
 */
export function applySubstitutions(spots: Spot[], roster: Player[], subs: Substitution[]): Spot[] {
  const out = spots.map((s) => ({ ...s }));
  const byName = new Map(roster.map((p) => [plainName(p.name), p]));
  for (const sub of subs) {
    const [a, b] = sub.players.map(plainName);
    const spotOf = (name: string) => out.find((s) => plainName(s.player.name) === name);
    const leaving = spotOf(a) && !spotOf(b) ? a : spotOf(b) && !spotOf(a) ? b : null;
    if (!leaving) continue;
    const coming = byName.get(leaving === a ? b : a);
    const spot = spotOf(leaving);
    if (coming && spot) {
      spot.sub = { minute: sub.minute, out: spot.player };
      spot.player = coming;
    }
  }
  return out;
}

/** Below this window height the lineups start closed: the code window needs the room. */
export const LINEUPS_MIN_HEIGHT = 900;

/** Whether the lineups box starts closed: the analyst's last choice ("1" / "0"), else by the height of the window. */
export function lineupsCollapsed(stored: string | null, windowHeight: number): boolean {
  if (stored === "1") return true;
  if (stored === "0") return false;
  return windowHeight < LINEUPS_MIN_HEIGHT;
}
