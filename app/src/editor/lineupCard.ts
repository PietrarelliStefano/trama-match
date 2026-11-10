/**
 * The line-up card of a montage: the eleven on a pitch, the bench and the coach.
 * A snapshot kept inside the card, so it can be a probable line-up and does not change when the roster does.
 * Pure functions, every edit returns a new card.
 */
import type { Player } from "../api/types";
import { layoutLineup, parseFormation, placesFit, shortName } from "../analysis/lineupLayout";
import { newId } from "../analysis/tagging";
import type { Side } from "./theme";

export interface LineupPlayer {
  id: string;
  number: number | null;
  /** As written on the card (the surname). */
  name: string;
}

/** A starter. x and y are shares of the pitch as drawn: x from the own goal line to the other, y from the team's left. */
export interface LineupSpot extends LineupPlayer {
  x: number;
  y: number;
  /** Put there by hand. */
  moved?: boolean;
  /**
   * Where he plays: his place when the card was read from the roster, or where he was last put by hand.
   * A new formation is built from these, so going through several formations does not shuffle the team.
   */
  role?: { x: number; y: number };
}

export interface LineupCard {
  side: Side;
  team: string;
  /** The small heading: "Formazione", "Probabile formazione"… */
  label: string;
  formation: string;
  starters: LineupSpot[];
  bench: LineupPlayer[];
  coach: string;
  showBench: boolean;
}

export const LINEUP_LABEL = "Formazione";
export const DEFAULT_FORMATION = "4-3-3";
export const FORMATIONS = ["4-3-3", "4-2-3-1", "4-4-2", "4-3-1-2", "4-3-2-1", "4-1-4-1", "4-4-1-1", "3-5-2", "3-4-3", "3-4-2-1", "3-4-1-2", "3-1-4-2", "5-3-2", "5-4-1"];

/** Where the keeper and the most advanced player stand, as shares of the pitch's length. */
const BACK_X = 0.07;
const FRONT_X = 0.87;
const MIDDLE_Y = 0.48;
const SPREAD_Y = 0.9;
/** How close to the edge of the pitch a player can be dragged. */
const EDGE = 0.03;
/** Players this close along the pitch are one line. */
const SAME_LINE = 0.05;

const clamp = (v: number) => Math.min(1 - EDGE, Math.max(EDGE, v));
const round = (v: number) => Math.round(v * 1000) / 1000;

/** The name a line-up card has in the timeline. */
export const lineupLabel = (c: Pick<LineupCard, "label" | "team">) => [c.label.trim() || LINEUP_LABEL, c.team].filter(Boolean).join(" · ");

/** Places from the layout of Analisi (one half, attacking right) stretched over the whole pitch. */
function spread(spots: { x: number; y: number }[]): { x: number; y: number }[] {
  const xs = spots.map((s) => s.x);
  const [min, max] = [Math.min(...xs), Math.max(...xs)];
  return spots.map((s) => ({
    x: round(max > min ? BACK_X + ((s.x - min) / (max - min)) * (FRONT_X - BACK_X) : 0.5),
    // A little closer together and higher up: the names hang under the discs, and must stay off the touchline.
    y: round(MIDDLE_Y + (s.y - 0.5) * SPREAD_Y),
  }));
}

const stand = (id: string, role: string): Player => ({ id, team: "home", number: null, name: "", role, starter: true, position: 0 });

/** The places of a formation for people in this order: the keeper first, then line by line from the back, left to right. */
function placesOf(formation: string, count: number): { x: number; y: number }[] {
  const people = Array.from({ length: count }, (_, i) => stand(String(i), i === 0 ? "P" : "C"));
  const laid = layoutLineup(people, formation, true);
  const byId = new Map(laid.spots.map((s) => [s.player.id, s]));
  return spread(people.map((p) => byId.get(p.id) ?? { x: 0.25, y: 0.5 }));
}

/** An eleven with nothing written in it, for a team without a roster. */
export function emptyLineup(from: { side: Side; team: string; formation?: string; label?: string }): LineupCard {
  const formation = usable(from.formation ?? "", 10) ? from.formation! : DEFAULT_FORMATION;
  return {
    side: from.side, team: from.team, label: from.label ?? LINEUP_LABEL, formation,
    starters: placesOf(formation, 11).map((at) => ({ id: newId(), number: null, name: "", ...at, role: at })),
    bench: [], coach: "", showBench: true,
  };
}

/** Whether a formation says where that many outfield players stand. */
function usable(formation: string, outfield: number): boolean {
  const lines = parseFormation(formation.trim());
  return !!lines && lines.reduce((a, b) => a + b, 0) === outfield;
}

/**
 * The card of a team from its roster: starters placed as in Analisi (FotMob places, ESPN position, role),
 * the others on the bench. Without starters, an empty eleven.
 */
export function lineupFromRoster(from: {
  side: Side; team: string; players: Player[]; formation?: string; sources?: string; label?: string; coach?: string; showBench?: boolean;
}): LineupCard {
  const roster = from.players.filter((p) => p.team === from.side);
  const formation = from.formation ?? "";
  const laid = layoutLineup(roster, formation, true, placesFit(from.sources, from.side, formation));
  const extras = { ...(from.coach ? { coach: from.coach } : {}), ...(from.showBench === false ? { showBench: false } : {}) };
  if (!laid.spots.length) return { ...emptyLineup(from), ...extras };
  const person = (p: Player): LineupPlayer => ({ id: newId(), number: p.number, name: shortName(p.name) });
  const places = spread(laid.spots);
  const onPitch = new Set(laid.spots.map((s) => s.player.id));
  return {
    side: from.side, team: from.team, label: from.label ?? LINEUP_LABEL, formation: laid.formation,
    starters: laid.spots.map((s, i) => ({ ...person(s.player), ...places[i], role: places[i] })),
    bench: roster.filter((p) => !onPitch.has(p.id)).sort((a, b) => a.position - b.position).map(person),
    coach: "", showBench: true, ...extras,
  };
}

/**
 * A new formation. When it says where ten outfield players stand, they take its places: who plays deeper stays
 * deeper, and of a line that splits the central ones drop back. Where each one plays is his `role`, or the place
 * he was dragged to; places chosen by hand are then given up, except the keeper's, which no formation decides.
 * Anything else ("4-4-2 a rombo", ten men) only changes what is written.
 */
export function setFormation(card: LineupCard, formation: string): LineupCard {
  const text = formation.trim();
  if (text === card.formation) return card;
  const before = parseFormation(card.formation);
  const after = parseFormation(text);
  const outfield = card.starters.length - 1;
  if (!after || !usable(text, outfield) || (before && before.join() === after.join())) return { ...card, formation: text };
  const plays = new Map(card.starters.map((s) => [s, s.moved || !s.role ? { x: s.x, y: s.y } : s.role]));
  const at = (s: LineupSpot) => plays.get(s)!;
  const keeper = card.starters.reduce((a, b) => (at(b).x < at(a).x ? b : a));
  // The lines they play in, from the back.
  const byDepth = card.starters.filter((s) => s !== keeper).sort((a, b) => at(a).x - at(b).x);
  const lineOf = new Map<LineupSpot, number>();
  byDepth.forEach((s, i) => lineOf.set(s, i === 0 ? 0 : lineOf.get(byDepth[i - 1])! + (at(s).x - at(byDepth[i - 1]).x > SAME_LINE ? 1 : 0)));
  const order = [...byDepth].sort((a, b) => lineOf.get(a)! - lineOf.get(b)! || Math.abs(at(a).y - 0.5) - Math.abs(at(b).y - 0.5));
  const rows: LineupSpot[] = [];
  let cursor = 0;
  for (const count of after) {
    rows.push(...order.slice(cursor, cursor + count).sort((a, b) => at(a).y - at(b).y));
    cursor += count;
  }
  const places = placesOf(text, card.starters.length);
  const placed = new Map<string, { x: number; y: number }>(rows.map((s, i) => [s.id, places[i + 1]]));
  if (!keeper.moved) placed.set(keeper.id, places[0]);
  return {
    ...card, formation: text,
    starters: card.starters.map((s) => {
      const place = placed.get(s.id);
      if (!place) return s;
      const { moved: _given, ...rest } = s;
      return { ...rest, ...place, role: at(s) };
    }),
  };
}

const person = (p: LineupPlayer): LineupPlayer => ({ id: p.id, number: p.number, name: p.name });

/** Two players change places: on the pitch, between pitch and bench, or in the order of the bench. */
export function swapPlayers(card: LineupCard, a: string, b: string): LineupCard {
  if (a === b) return card;
  const all = [...card.starters, ...card.bench];
  const [pa, pb] = [all.find((p) => p.id === a), all.find((p) => p.id === b)];
  if (!pa || !pb) return card;
  const other = (p: LineupPlayer) => (p.id === a ? person(pb) : p.id === b ? person(pa) : null);
  return {
    ...card,
    starters: card.starters.map((s) => {
      const o = other(s);
      return o ? { ...s, ...o } : s;
    }),
    bench: card.bench.map((p) => other(p) ?? p),
  };
}

/** A starter goes to the bench, leaving his place empty: the eleven can also be ten. */
export function toBench(card: LineupCard, id: string): LineupCard {
  const spot = card.starters.find((s) => s.id === id);
  if (!spot) return card;
  return { ...card, starters: card.starters.filter((s) => s !== spot), bench: [...card.bench, person(spot)] };
}

/** A substitute enters an eleven that is short of a player, in the middle of the pitch: he is then dragged where he plays. */
export function toEleven(card: LineupCard, id: string): LineupCard {
  const sub = card.bench.find((p) => p.id === id);
  if (!sub || card.starters.length >= 11) return card;
  return { ...card, bench: card.bench.filter((p) => p !== sub), starters: [...card.starters, { ...sub, x: 0.5, y: 0.5, moved: true }] };
}

export function movePlayer(card: LineupCard, id: string, x: number, y: number): LineupCard {
  if (!card.starters.some((s) => s.id === id)) return card;
  return { ...card, starters: card.starters.map((s) => (s.id === id ? { ...s, x: round(clamp(x)), y: round(clamp(y)), moved: true } : s)) };
}

export function editPlayer(card: LineupCard, id: string, patch: Partial<Pick<LineupPlayer, "number" | "name">>): LineupCard {
  return {
    ...card,
    starters: card.starters.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    bench: card.bench.map((p) => (p.id === id ? { ...p, ...patch } : p)),
  };
}

export function addToBench(card: LineupCard): LineupCard {
  return { ...card, bench: [...card.bench, { id: newId(), number: null, name: "" }] };
}

export function removeFromBench(card: LineupCard, id: string): LineupCard {
  return { ...card, bench: card.bench.filter((p) => p.id !== id) };
}

/** Make a saved or partial card safe to draw. */
export function normalizeLineup(raw: unknown): LineupCard {
  const c = (raw ?? {}) as Partial<LineupCard>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const who = (p: Partial<LineupPlayer> | null): LineupPlayer => ({ id: p?.id || newId(), number: num(p?.number), name: typeof p?.name === "string" ? p.name : "" });
  return {
    side: c.side === "away" ? "away" : "home",
    team: c.team ?? "",
    label: c.label ?? LINEUP_LABEL,
    formation: c.formation ?? "",
    starters: (Array.isArray(c.starters) ? c.starters : []).slice(0, 11).map((s) => ({
      ...who(s), x: clamp(num(s?.x) ?? 0.5), y: clamp(num(s?.y) ?? 0.5), ...(s?.moved ? { moved: true } : {}),
      ...(num(s?.role?.x) != null && num(s?.role?.y) != null ? { role: { x: s!.role!.x, y: s!.role!.y } } : {}),
    })),
    bench: (Array.isArray(c.bench) ? c.bench : []).map(who),
    coach: c.coach ?? "",
    showBench: c.showBench !== false,
  };
}

/**
 * How a name is written in the room it has: smaller when it does not fit, on two lines when it would get
 * too small, never cut. `widthOf` measures a text at size 1.
 */
export function fitName(name: string, widthOf: (text: string) => number, size: number, maxWidth: number, minSize = size * 0.66): { lines: string[]; size: number } {
  const text = name.trim();
  const fits = (lines: string[]) => Math.min(size, maxWidth / Math.max(1e-6, ...lines.map(widthOf)));
  const one = fits([text]);
  const words = text.split(/\s+/);
  if (one >= minSize || words.length < 2) return { lines: [text], size: one };
  let best = { lines: [text], size: one };
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const fit = fits(lines);
    if (fit > best.size) best = { lines, size: fit };
  }
  return best;
}
