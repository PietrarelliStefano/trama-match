/**
 * «Aggiungi al report…» (F10b): which reports can take a freeze of this match, the title proposed from the tag
 * under it, the score at that instant and the moment that goes to the engine. Pure logic, tested.
 */
import { attackDirection, prepareAnalysis } from "../ai/ai";
import type { Codebook } from "../analysis/codebook";
import type { PlacedMatchEvent } from "../analysis/derive";
import { matchMinute } from "../analysis/derive";
import { readEvent } from "../analysis/perspective";
import { isConfirmed } from "../analysis/tagging";
import type { AnalysisData, AnalysisInfo, MatchEvent, Project, ReportListItem, ReportMoment, TagEvent, TeamSide, Video } from "../api/types";
import { sideOf } from "../report/inputs";

export interface Eligible {
  report: ReportListItem;
  /** The side of this match the report's team plays on. */
  side: TeamSide;
}

/** The reports whose team plays in this match, as «Squadra e partite» matches them; most recent first. */
export function eligibleReports(list: ReportListItem[], project: Pick<Project, "home_name" | "away_name">): Eligible[] {
  return list
    .map((report) => ({ report, side: report.team.trim() ? sideOf(project, report.team) : null }))
    .filter((x): x is Eligible => !!x.side)
    .sort((a, b) => (b.report.updated_at ?? "").localeCompare(a.report.updated_at ?? ""));
}

/** The name of the confirmed moment of the match under the freeze, read for the report's team («Costruzione bassa»); "" if none. */
export function proposedTitle(events: TagEvent[], book: Codebook, side: TeamSide, videoId: string, t: number): string {
  const under = events
    .filter((e) => isConfirmed(e) && e.kind === "moment" && e.video_id === videoId && e.start <= t && t <= Math.max(e.end, e.start))
    // The shortest one is the most precise (a one-touch clip inside a phase).
    .sort((a, b) => (a.end - a.start) - (b.end - b.start));
  return under.length ? readEvent(under[0], side, book).name : "";
}

/** Goals of each side before `t` of `videoId` (earlier parts of the match too), «1–0»; null without the match's events. */
export function scoreAt(placed: PlacedMatchEvent[] | null, videos: Pick<Video, "id" | "position">[], videoId: string, t: number): string | null {
  if (!placed) return null;
  const order = new Map([...videos].sort((a, b) => a.position - b.position).map((v, i) => [v.id, i]));
  const here = order.get(videoId);
  if (here === undefined) return null;
  const goals = { home: 0, away: 0 };
  for (const e of placed) {
    if (e.kind !== "gol" || !e.side) continue;
    const at = order.get(e.videoId);
    if (at === undefined || at > here || (at === here && e.t > t)) continue;
    goals[e.side] += 1;
  }
  return `${goals.home}–${goals.away}`;
}

/** «Casa – Ospiti 1–2»: the final score from the match's goals, when there are events. */
export function matchLine(project: Pick<Project, "home_name" | "away_name">, events: MatchEvent[] | null): string {
  const teams = `${project.home_name} – ${project.away_name}`;
  if (!events) return teams;
  const goals = { home: 0, away: 0 };
  for (const e of events) if (e.kind === "gol" && e.side) goals[e.side] += 1;
  return `${teams} ${goals.home}–${goals.away}`;
}

/** Twelve letters and digits: the names of the pictures are made from it (reports.MOMENT_ID). */
export function newMomentId(random: () => number = Math.random): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from({ length: 12 }, () => chars[Math.floor(random() * chars.length)]).join("");
}

export const stillFile = (id: string) => `moment-${id}-fermo.jpg`;
export const fieldFile = (id: string) => `moment-${id}-campo.jpg`;

export function buildMoment(o: {
  id: string; project: Pick<Project, "id" | "home_name" | "away_name" | "match_date" | "created_at">; video: Pick<Video, "id" | "part" | "kickoff_offset" | "second_half">;
  t: number; title: string; score: string | null; match: string; field: boolean;
}): ReportMoment {
  return {
    id: o.id, project_id: o.project.id, video_id: o.video.id, t: Math.round(o.t * 1000) / 1000,
    match: o.match, date: (o.project.match_date || o.project.created_at || "").slice(0, 10), minute: matchMinute(o.video, o.t) ?? "",
    score: o.score, title: o.title.trim(), observation: "", implication: "", still: stillFile(o.id), field: o.field ? fieldFile(o.id) : null,
  };
}

/**
 * The pre-analysis ready for the top-down view of a moment: prepared as in Analisi (the 2nd half of a whole-match
 * video turned round, so the same direction in both halves), and turned so that the report's team attacks right.
 */
export function fieldView(raw: AnalysisData, secondHalf: number | null | undefined, map: AnalysisInfo["team_map"], side: TeamSide): { data: AnalysisData; mirror: boolean } {
  const data = prepareAnalysis(raw, secondHalf);
  return { data, mirror: attackDirection(data, map, side) === "left" };
}
