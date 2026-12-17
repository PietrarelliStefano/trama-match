/** The list of reports: which ones a match shows, how they are named and dated. Pure logic. */
import type { ReportDoc, ReportListItem } from "../api/types";
import { matchdayText } from "./compose";
import { NOISE, sameTeam } from "./names";

type Next = Pick<NonNullable<ReportDoc["next"]>, "home" | "away" | "matchday"> | null | undefined;

/** "AS Roma" → "Roma", "Hellas Verona" stays: club prefixes dropped where a name remains. */
export function shortTeam(name: string): string {
  const words = name.trim().split(/\s+/);
  const kept = words.filter((w) => !NOISE.has(w.toLowerCase().replace(/\./g, "")));
  return (kept.length ? kept : words).join(" ");
}

/** "verso Parma–Roma, 12ª giornata"; "" without a next match. */
export function fixtureText(next: Next): string {
  if (!next?.home?.trim() || !next.away?.trim()) return "";
  const day = matchdayText(next.matchday, false);
  return `verso ${shortTeam(next.home)}–${shortTeam(next.away)}${day ? `, ${day}` : ""}`;
}

/** Text or "": report lists from old files may carry null or nothing in name and team (A0). */
const text = (value: unknown): string => (typeof value === "string" ? value : "");

const legacyName = (team: string) => (team.trim() ? `${team} · Team Report` : "Team Report");

/** The name a report gets by itself: «AS Roma · verso Parma–Roma, 12ª giornata», «AS Roma · Team Report» until the next match is known. */
export function autoName(team: string, next: Next): string {
  const fixture = fixtureText(next);
  if (!fixture) return legacyName(team);
  return team.trim() ? `${team} · ${fixture}` : fixture;
}

/** Still the automatic name (so it may follow the team and the next match), not one the analyst wrote. */
export function isAutoName(name: string, team: string, next: Next): boolean {
  const n = name.trim();
  return !n || n === legacyName(team) || n === autoName(team, next);
}

/** The document after a change, its name following team and next match while it is still the automatic one. */
export function withAutoName(before: ReportDoc, after: ReportDoc): ReportDoc {
  if (after.name !== before.name || !isAutoName(before.name, before.team, before.next)) return after;
  const name = autoName(after.team, after.next);
  return name === after.name ? after : { ...after, name };
}

/** What the list shows as title: reports made before the automatic names read like the new ones. */
export function displayName(r: Pick<ReportListItem, "name" | "team" | "next">): string {
  const name = text(r.name).trim();
  const team = text(r.team);
  return name === legacyName(team) ? autoName(team, r.next) : name || autoName(team, r.next);
}

/** The reports of a team (the analysed team of the open match); all of them on request or when the match has no team. */
export function visibleReports<T extends Pick<ReportListItem, "team">>(list: T[], team: string, all: boolean): T[] {
  if (all || !team.trim()) return list;
  return list.filter((r) => sameTeam(text(r.team), team));
}

/** "X (copia)", "X (copia 2)"…: the first not taken. */
export function copyName(name: string, taken: string[]): string {
  const base = name.replace(/ \(copia(?: \d+)?\)$/, "");
  const used = new Set(taken.map((t) => t.trim()));
  for (let k = 1; ; k++) {
    const candidate = `${base} (copia${k > 1 ? ` ${k}` : ""})`;
    if (!used.has(candidate)) return candidate;
  }
}
