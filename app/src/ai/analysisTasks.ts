/**
 * What the analysis worker (phasePreview.worker.ts) does with each message, as a pure function: the worker only
 * passes messages here, so tests can check that the worker gives what the page would compute.
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { rankTags, type CodeRanking } from "./patterns";
import { propose } from "./proposals";
import { mergeRules, phaseSummary } from "./rules";

export type PreviewIn =
  | { type: "data"; data: AnalysisData; map: AnalysisInfo["team_map"]; names: { home: string; away: string } }
  | { type: "run"; id: number; rules: unknown }
  | { type: "propose"; id: number; rules: unknown; videoId: string; existing: TagEvent[] }
  /** Ranking of the imported tags (patterns.ts) on the held analysis: tags to rank and the video's other tags. */
  | { type: "rank"; id: number; videoId: string; matchId: string; team: TeamSide; tags: TagEvent[]; context: TagEvent[]; settings?: unknown };

export type PreviewOut =
  | { id: number; summary: ReturnType<typeof phaseSummary>; ms: number }
  | { id: number; tags: TagEvent[]; ms: number }
  | { id: number; ranking: CodeRanking[]; ms: number }
  | { id: number; error: string };

export type Held = Extract<PreviewIn, { type: "data" }>;

/** The reply to a request (not "data", which the caller keeps as `held`). */
export function handle(held: Held | null, msg: Exclude<PreviewIn, { type: "data" }>, now: () => number = Date.now): PreviewOut {
  if (!held) return { id: msg.id, error: "Pre-analisi non caricata" };
  const started = now();
  try {
    if (msg.type === "propose") {
      const tags = propose({ data: held.data, map: held.map, videoId: msg.videoId, names: held.names, existing: msg.existing, rules: mergeRules(msg.rules) });
      return { id: msg.id, tags, ms: now() - started };
    }
    if (msg.type === "rank") {
      const ranking = rankTags(
        [{ id: msg.videoId, matchId: msg.matchId, data: held.data, map: held.map, team: msg.team, tags: msg.tags, context: msg.context }],
        (msg.settings ?? undefined) as never,
      );
      return { id: msg.id, ranking, ms: now() - started };
    }
    const tags = propose({ data: held.data, map: held.map, videoId: "preview", names: held.names, rules: mergeRules(msg.rules) });
    return { id: msg.id, summary: phaseSummary(tags), ms: now() - started };
  } catch (e) {
    return { id: msg.id, error: e instanceof Error ? e.message : String(e) };
  }
}
