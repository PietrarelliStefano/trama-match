/**
 * The line-ups behind «Formazioni schierate», when ESPN has none or has them wrong: a match sheet made from the
 * roster of the Trama Match project, an empty one to be written, and the analyst's changes (formation, starters).
 * Also what the page «Ultime formazioni» says over the matches. Pure logic, tested in sheets.test.ts.
 */
import type { MatchSheet, Player, Project, ReportMatch, SheetPlayer, TeamSide } from "../api/types";
import { layoutLineup, parseFormation, shortName } from "../analysis/lineupLayout";

/** Fewer starters than this are not a line-up. */
export const MIN_STARTERS = 7;

const plain = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

const BACK: Record<number, string[]> = {
  3: ["CD-L", "CD", "CD-R"], 4: ["LB", "CD-L", "CD-R", "RB"], 5: ["LWB", "CD-L", "CD", "CD-R", "RWB"],
};
const MIDDLE: Record<number, string[]> = {
  1: ["DM"], 2: ["CM-L", "CM-R"], 3: ["CM-L", "CM", "CM-R"], 4: ["LM", "CM-L", "CM-R", "RM"], 5: ["LM", "CM-L", "CM", "CM-R", "RM"],
};
const BEHIND: Record<number, string[]> = {
  1: ["AM"], 2: ["AM-L", "AM-R"], 3: ["LW", "AM", "RW"], 4: ["LM", "CM-L", "CM-R", "RM"], 5: ["LM", "CM-L", "AM", "CM-R", "RM"],
};
const FRONT: Record<number, string[]> = { 1: ["F"], 2: ["F-L", "F-R"], 3: ["LW", "F", "RW"] };

/** ESPN positions of a formation, keeper first, then line by line from the back and from the left; null if unusable. */
export function positionsFor(formation: string): string[] | null {
  const lines = parseFormation(formation);
  if (!lines || lines.length < 3 || lines.length > 4 || lines.reduce((a, b) => a + b, 0) !== 10) return null;
  const last = lines.length - 1;
  const rows = lines.map((n, k) => (k === 0 ? BACK : k === last ? FRONT : k === last - 1 && lines.length === 4 ? BEHIND : MIDDLE)[n]);
  return rows.every(Boolean) ? ["G", ...rows.flat()] : null;
}

const roleOfPos = (pos: string) => (pos === "G" ? "P" : /^(CD|LB|RB|LWB|RWB)/.test(pos) ? "D" : /^(F|LW|RW)/.test(pos) ? "A" : "C");

const asPlayer = (p: SheetPlayer, k: number, team: TeamSide): Player => ({
  id: String(k), team, number: p.number, name: p.name, role: p.role, starter: p.starter, position: k, pos: p.pos, slot_x: p.slot_x, slot_y: p.slot_y,
});

export const starters = (sheet: MatchSheet | null | undefined): SheetPlayer[] => (sheet?.players ?? []).filter((p) => p.starter);
/** The starters have their names: the sheet can say who played, not only the places. */
export const isNamed = (sheet: MatchSheet | null | undefined): boolean => starters(sheet).filter((p) => p.name.trim()).length >= MIN_STARTERS;

/** Indexes (in `players`) of the starters in drawing order: keeper, then line by line from the back, left to right. */
export function drawingOrder(sheet: MatchSheet): number[] {
  const lu = layoutLineup(sheet.players.map((p, k) => asPlayer(p, k, sheet.side)), sheet.formation, true, true);
  if (!sheet.players.some((p) => p.starter && p.slot_x == null)) {
    return [...lu.spots].sort((a, b) => a.x - b.x || a.y - b.y).map((s) => Number(s.player.id));
  }
  return lu.spots.map((s) => Number(s.player.id));
}

/** Period and seconds from its kickoff of a minute written as ESPN does (58 = after 57:00). */
function moment(minute: number): { period: number; seconds: number } {
  const period = minute <= 45 ? 1 : minute <= 90 ? 2 : minute <= 105 ? 3 : 4;
  return { period, seconds: Math.max(0, (minute - 1) * 60 - [0, 0, 2700, 5400, 6300][period]) };
}

/** Who came on for whom, from the minutes of the roster: same minute, same role first. */
function subsOfRoster(players: Player[], side: TeamSide): MatchSheet["subs"] {
  const off = players.filter((p) => p.sub_out != null);
  return players
    .filter((p) => p.sub_in != null)
    .sort((a, b) => a.sub_in! - b.sub_in!)
    .flatMap((p) => {
      const same = off.filter((o) => o.sub_out === p.sub_in && o !== p);
      const out = same.find((o) => o.role === p.role) ?? same[0];
      if (!out) return [];
      off.splice(off.indexOf(out), 1);
      return [{ minute: `${p.sub_in}'`, side, in: p.name, out: out.name, ...moment(p.sub_in!) }];
    });
}

/** The match sheet of a project from its own rosters (ESPN's, pasted or written by hand); null without a line-up. */
export function sheetFromRoster(project: Pick<Project, "home_name" | "away_name" | "home_formation" | "away_formation">, players: Player[], side: TeamSide): MatchSheet | null {
  const other: TeamSide = side === "home" ? "away" : "home";
  const of = (t: TeamSide) => players.filter((p) => p.team === t).sort((a, b) => a.position - b.position);
  const formation = (t: TeamSide) => (t === "home" ? project.home_formation : project.away_formation) ?? "";
  if (of(side).filter((p) => p.starter).length < MIN_STARTERS) return null;
  const row = (p: Player): SheetPlayer => ({
    name: p.name, number: p.number, role: p.role, pos: p.pos ?? "", starter: p.starter, sub_in: p.sub_in ?? null, sub_out: p.sub_out ?? null,
    ...(p.minutes != null ? { minutes: p.minutes } : {}), ...(p.slot_x != null && p.slot_y != null ? { slot_x: p.slot_x, slot_y: p.slot_y } : {}),
  });
  const mine = of(side).map(row);
  const theirs = of(other).map(row);
  // Without a formation from the source: the one the roles make, as in Analisi.
  const shape = (list: SheetPlayer[], t: TeamSide) => formation(t) || (list.filter((p) => p.starter).length >= MIN_STARTERS ? layoutLineup(list.map((p, k) => asPlayer(p, k, t)), "", true).formation : "");
  const sheet: MatchSheet = {
    home: project.home_name, away: project.away_name, side, formation: shape(mine, side), opp_formation: shape(theirs, other),
    players: mine, opponents: theirs, subs: [...subsOfRoster(of(side), side), ...subsOfRoster(of(other), other)], goals: [], source: "rosa",
  };
  // A roster pasted or typed has only the roles: the places come from the formation, or its lines would be crooked.
  if (starters(sheet).every((p) => p.pos || p.slot_x != null)) return sheet;
  const { edited: _, ...placed } = setSheetFormation(sheet, sheet.formation);
  return placed;
}

/** Eleven places without names, for a match no source has the line-up of. */
export function emptySheet(match: Pick<ReportMatch, "venue" | "opponent" | "side">, team: string, formation = "4-3-3"): MatchSheet {
  const side: TeamSide = match.side ?? (match.venue === "trasferta" ? "away" : "home");
  return {
    home: side === "home" ? team : match.opponent, away: side === "home" ? match.opponent : team, side, formation, opp_formation: "",
    players: (positionsFor(formation) ?? []).map((pos) => ({ name: "", number: null, role: roleOfPos(pos), pos, starter: true, sub_in: null, sub_out: null })),
    opponents: [], subs: [], goals: [], source: "mano", edited: true,
  };
}

/** Another formation for the team: the same eleven, moved to its places in drawing order (from the back, from the left). */
export function setSheetFormation(sheet: MatchSheet, formation: string): MatchSheet {
  const places = positionsFor(formation);
  if (!places || starters(sheet).length !== places.length) return { ...sheet, formation, edited: true };
  // Lines as the new formation cuts them, on the positions they had (the sources' places belong to the old one).
  const players = sheet.players.map(({ slot_x: _x, slot_y: _y, ...p }) => p);
  const order = drawingOrder({ ...sheet, players, formation });
  const pos = new Map(order.map((k, j) => [k, places[j]]));
  return { ...sheet, formation, edited: true, players: players.map((p, k) => (pos.has(k) ? { ...p, pos: pos.get(k)! } : p)) };
}

export const setOpponentFormation = (sheet: MatchSheet, formation: string): MatchSheet => ({ ...sheet, opp_formation: formation, edited: true });

/**
 * Who stands at a place (index in `players`): a player already in the sheet changes place with the one there
 * (starter with starter, or bench with starter); any other name is written over it.
 */
export function placePlayer(sheet: MatchSheet, index: number, name: string, number?: number | null): MatchSheet {
  const here = sheet.players[index];
  if (!here) return sheet;
  const known = name.trim() ? sheet.players.findIndex((p, k) => k !== index && plain(p.name) === plain(name)) : -1;
  const players = sheet.players.map((p) => ({ ...p }));
  if (known >= 0) {
    const place = (p: SheetPlayer) => ({ role: p.role, pos: p.pos, starter: p.starter, slot_x: p.slot_x, slot_y: p.slot_y });
    const there = sheet.players[known];
    players[index] = { ...there, ...place(here) };
    players[known] = { ...here, ...place(there) };
  } else {
    players[index] = { ...here, name, number: number === undefined ? here.number : number };
  }
  // A substitution naming who is no longer there would draw nobody: the renamed player keeps it.
  const subs = known < 0 && here.name ? sheet.subs.map((s) => (s.side !== sheet.side ? s : { ...s, in: s.in === here.name ? name : s.in, out: s.out === here.name ? name : s.out })) : sheet.subs;
  return { ...sheet, players, subs, edited: true };
}

/** Freshly loaded matches keep what the analyst did on the same match: the line-up corrected, the project linked. */
export function keepEdited(fresh: ReportMatch[], current: ReportMatch[]): ReportMatch[] {
  return fresh.map((m) => {
    const old = current.find((c) => (m.event_id && c.event_id ? c.event_id === m.event_id : c.date === m.date));
    if (!old) return m;
    return {
      ...m,
      ...(old.project_id && !m.project_id ? { project_id: old.project_id, side: old.side } : {}),
      ...(old.sheet?.edited ? { sheet: old.sheet, sheet_auto: m.sheet ?? null } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// «Ultime formazioni»

export interface LineupRow {
  /** Index in the report's matches. */
  index: number;
  formation: string;
  oppFormation: string;
  /** Who starts here and did not in the match before (surnames); null for the oldest match or without names. */
  changes: string[] | null;
}

/** One row per match with a sheet, latest first as the report has them. */
export function lineupRows(matches: ReportMatch[]): LineupRow[] {
  const shown = matches.map((m, index) => ({ m, index })).filter(({ m }) => m.sheet && starters(m.sheet).length >= MIN_STARTERS)
    .sort((a, b) => b.m.date.localeCompare(a.m.date));
  return shown.map(({ m, index }, k) => {
    const before = shown[k + 1]?.m.sheet;
    const eleven = new Set(starters(before).map((p) => plain(p.name)));
    return {
      index, formation: m.sheet!.formation, oppFormation: m.sheet!.opp_formation,
      changes: isNamed(before) && isNamed(m.sheet) ? starters(m.sheet).filter((p) => p.name.trim() && !eleven.has(plain(p.name))).map((p) => shortName(p.name)) : null,
    };
  });
}

/** Players who started every match that has names (at least two). */
export function alwaysStarters(matches: ReportMatch[]): string[] {
  const named = matches.filter((m) => isNamed(m.sheet)).map((m) => starters(m.sheet));
  if (named.length < 2) return [];
  return named[0].filter((p) => p.name.trim() && named.every((e) => e.some((q) => plain(q.name) === plain(p.name)))).map((p) => shortName(p.name));
}

/** "A 3 in 4 gare, a 4 in 1": how many stood at the back at the kickoff. */
export function backLines(formations: string[]): string {
  const counts = new Map<number, number>();
  for (const f of formations) {
    const back = parseFormation(f)?.[0];
    if (back) counts.set(back, (counts.get(back) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([n, k], i) => `${i ? "a" : "A"} ${n} in ${k}${i ? "" : k === 1 ? " gara" : " gare"}`).join(", ");
}

/** Where a line-up comes from, for the note under it. */
export const sourceLabel = (sheet: MatchSheet): string =>
  sheet.source === "mano" ? "formazione iniziale scritta a mano" : sheet.edited ? "formazione iniziale corretta a mano" : sheet.source === "rosa" ? "formazione iniziale dalla rosa della gara" : "formazione iniziale ESPN";
