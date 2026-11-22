/**
 * Summary of a match for the Trama suite (`match-analysis/1`, mind/docs/MATCH_TRAIN_COLLEGAMENTO.md): the
 * analyst's confirmed tags, read from the analysed team's side, become counts by principle and outcome. The
 * principles and the outcome set on a clip win; otherwise the tag → principle mapping. Pure. Nothing but counts
 * leaves: no names, frames or tracks.
 */
import type { Project, TagEvent, TeamSide, Video } from "../api/types";
import type { Codebook } from "./codebook";
import { matchMinute } from "./derive";
import { readEvent } from "./perspective";
import { isConfirmed } from "./tagging";

export type Outcome = "positive" | "negative" | "neutral";
export const OUTCOMES: { id: Outcome; label: string }[] = [
  { id: "negative", label: "Negativo" },
  { id: "positive", label: "Positivo" },
  { id: "neutral", label: "Neutro" },
];

/** Principles set on the clip itself (no duplicates, at most 6). */
export const clipPrinciples = (ev: Pick<TagEvent, "principles">): string[] => [...new Set(ev.principles ?? [])].slice(0, 6);

/** Tag (the row key of the analysed team's reading) → principle of the suite and the usual outcome. */
export type TagMapping = Record<string, { principle_id: string; outcome: Outcome }>;

export interface TagRow {
  key: string;
  name: string;
  clips: number;
  seconds: number;
}

export interface Finding {
  principle_id: string;
  outcome: Outcome;
  clip_count: number;
  total_seconds: number;
  minutes: number[];
}

/** What the interface sends to the engine: the engine adds the analysis id, the team and the version. */
export interface SummaryBody {
  event_id: string | null;
  opponent: string;
  played_on: string;
  competition: string | null;
  score_for: number | null;
  score_against: number | null;
  analyzed_minutes: number;
  findings: Finding[];
}

const tagged = (events: TagEvent[]) => events.filter((e) => isConfirmed(e) && e.kind !== "marker" && e.moment !== "gioco_fermo");

/** The tags of the match as the analysed team reads them, most used first: what the mapping is made on. */
export function tagRows(events: TagEvent[], team: TeamSide, book: Codebook): TagRow[] {
  const rows = new Map<string, TagRow>();
  for (const ev of tagged(events)) {
    const reading = readEvent(ev, team, book);
    const row = rows.get(reading.rowKey) ?? { key: reading.rowKey, name: reading.name, clips: 0, seconds: 0 };
    row.clips += 1;
    row.seconds += Math.max(0, ev.end - ev.start);
    rows.set(reading.rowKey, row);
  }
  return [...rows.values()].sort((a, b) => b.clips - a.clips || a.name.localeCompare(b.name, "it"));
}

/** Minute of play of a tag (1–150), or null when the kickoff is not set. */
function minuteOf(ev: TagEvent, videos: Video[]): number | null {
  const video = videos.find((v) => v.id === ev.video_id);
  if (!video) return null;
  const text = matchMinute(video, ev.at ?? ev.start);
  if (!text) return null;
  const [base, extra] = text.replace("'", "").split("+").map(Number);
  const minute = (base ?? 0) + (extra ?? 0);
  return Number.isFinite(minute) ? Math.min(150, Math.max(0, minute)) : null;
}

/** Minutes of video analysed (the match's videos, not the outside clips), 1–150. */
export function analyzedMinutes(videos: Video[]): number {
  const seconds = videos.reduce((sum, v) => sum + (v.duration || 0), 0);
  return Math.min(150, Math.max(1, Math.round(seconds / 60)));
}

export function buildSummary(input: {
  project: Pick<Project, "home_name" | "away_name" | "match_date" | "competition" | "videos">;
  events: TagEvent[];
  team: TeamSide;
  book: Codebook;
  mapping: TagMapping;
  /** Principles still in the suite's game model: tags mapped to others are left out and reported. */
  knownPrinciples: ReadonlySet<string>;
  eventId?: string | null;
  score?: { for: number | null; against: number | null };
}): { body: SummaryBody; unmapped: TagRow[]; stale: string[] } {
  const { project, events, team, book, mapping } = input;
  const findings = new Map<string, Finding>();
  const stale = new Set<string>();
  for (const ev of tagged(events)) {
    const reading = readEvent(ev, team, book);
    const target = mapping[reading.rowKey];
    const own = clipPrinciples(ev);
    const principles = own.length ? own : target ? [target.principle_id] : [];
    const outcome: Outcome = ev.outcome || target?.outcome || "neutral";
    for (const principle of principles) {
      if (!input.knownPrinciples.has(principle)) {
        stale.add(reading.name);
        continue;
      }
      const key = `${principle}|${outcome}`;
      const f = findings.get(key) ?? { principle_id: principle, outcome, clip_count: 0, total_seconds: 0, minutes: [] };
      f.clip_count += 1;
      f.total_seconds += Math.round(Math.max(0, ev.end - ev.start));
      const minute = minuteOf(ev, project.videos);
      if (minute !== null && f.minutes.length < 200) f.minutes.push(minute);
      findings.set(key, f);
    }
  }
  for (const f of findings.values()) f.minutes.sort((a, b) => a - b);
  return {
    body: {
      event_id: input.eventId ?? null,
      opponent: (team === "home" ? project.away_name : project.home_name).trim().slice(0, 120) || "Avversario",
      played_on: (project.match_date || "").slice(0, 10),
      competition: project.competition ? project.competition.slice(0, 120) : null,
      score_for: input.score?.for ?? null,
      score_against: input.score?.against ?? null,
      analyzed_minutes: analyzedMinutes(project.videos),
      findings: [...findings.values()].sort((a, b) => b.clip_count - a.clip_count),
    },
    // A tag is still to map only for its clips without principles of their own.
    unmapped: tagRows(events.filter((e) => !clipPrinciples(e).length), team, book).filter((r) => !mapping[r.key]),
    stale: [...stale],
  };
}

/** True when the summary differs from the one last sent (the «modifiche non inviate» mark). */
export const sameSummary = (a: SummaryBody | null | undefined, b: SummaryBody) => !!a && JSON.stringify(a) === JSON.stringify(b);
