/**
 * What the analysis worker (phasePreview.worker.ts) does with each message, as pure functions: the worker only
 * passes messages here, so tests can check that the worker gives what the page would compute.
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { activeModel } from "./learn";
import { loadMatch, type MatchClips, type MatchLoader, type MatchRequest } from "./matchClips";
import { extractClips, mergeClips, rankClips, type CodedClips, type CodeRanking } from "./patterns";
import { propose } from "./proposals";
import { cleanRanking } from "./rankingSettings";
import { mergeRules, phaseSummary } from "./rules";
import { teamMetrics, type TeamMetrics } from "./teamMetrics";

export type PreviewIn =
  | { type: "data"; data: AnalysisData; map: AnalysisInfo["team_map"]; names: { home: string; away: string } }
  | { type: "run"; id: number; rules: unknown }
  | { type: "propose"; id: number; rules: unknown; videoId: string; existing: TagEvent[] }
  /**
   * Ranking of the imported tags (patterns.ts) on the held analysis: tags to rank and the video's other tags.
   * `settings` is the weights file (rankingSettings.choiceToFile: weights and, when switched on, the learned model);
   * `others` are the clips of the team's other matches (matchClips.ts): they count for patterns, recurrence and
   * effectiveness, and only the clips of this match are listed. `rules` are the match's own rules
   * (ruleProfiles.effectiveRules), as for "propose": none = the defaults.
   */
  | { type: "rank"; id: number; videoId: string; matchId: string; team: TeamSide; tags: TagEvent[]; context: TagEvent[]; settings?: unknown; others?: CodedClips[]; rules?: unknown }
  /** Team shape over time (teamMetrics.ts) on the held analysis; `secondHalf` splits a whole-match video. */
  | { type: "metrics"; id: number; secondHalf: number | null; rules?: unknown }
  /** Another match of the team: read here (the worker downloads its analyses), no held analysis needed. */
  | ({ type: "match"; id: number } & MatchRequest);

export type PreviewOut =
  | { id: number; summary: ReturnType<typeof phaseSummary>; ms: number }
  | { id: number; tags: TagEvent[]; ms: number }
  /**
   * `tracking` false: the video has no pre-analysis, so the importance could not be worked out (patterns.NEEDS_TRACKING);
   * each ranking then says what its order is (CodeRanking.order "esiti" or "tempo", and orderNote in words).
   */
  | { id: number; ranking: CodeRanking[]; ms: number; tracking?: boolean }
  | { id: number; match: MatchClips; ms: number }
  | { id: number; metrics: TeamMetrics; ms: number }
  | { id: number; error: string };

export type Held = Extract<PreviewIn, { type: "data" }>;
type MatchIn = Extract<PreviewIn, { type: "match" }>;

/** The reply to a request on the held analysis (not "data", which the caller keeps as `held`, nor "match"). */
export function handle(held: Held | null, msg: Exclude<PreviewIn, { type: "data" } | MatchIn>, now: () => number = Date.now): PreviewOut {
  const started = now();
  // The order of importance is asked for videos without a pre-analysis too (tags imported before it is made): the
  // answer is then the order the analyst's own outcome tags give, or the time order, and says so.
  if (!held && msg.type === "rank") {
    try {
      const settings = cleanRanking(msg.settings);
      const mine = extractClips([{ id: msg.videoId, matchId: msg.matchId, data: null, map: {}, team: msg.team, tags: msg.tags, context: msg.context }], settings);
      return { id: msg.id, ranking: rankClips(mine, settings, { listMatch: msg.matchId }), ms: now() - started, tracking: false };
    } catch (e) {
      return { id: msg.id, error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (!held) return { id: msg.id, error: "Pre-analisi non caricata" };
  try {
    if (msg.type === "propose") {
      const tags = propose({ data: held.data, map: held.map, videoId: msg.videoId, names: held.names, existing: msg.existing, rules: mergeRules(msg.rules) });
      return { id: msg.id, tags, ms: now() - started };
    }
    if (msg.type === "metrics") {
      const metrics = teamMetrics(held.data, held.map, { secondHalf: msg.secondHalf, rules: mergeRules(msg.rules) });
      return { id: msg.id, metrics, ms: now() - started };
    }
    if (msg.type === "rank") {
      const settings = cleanRanking(msg.settings);
      const mine = extractClips([{ id: msg.videoId, matchId: msg.matchId, data: held.data, map: held.map, team: msg.team, tags: msg.tags, context: msg.context, rules: msg.rules === undefined ? undefined : mergeRules(msg.rules) }], settings);
      const others = msg.others ?? [];
      const ranking = rankClips(others.length ? mergeClips(mine, others) : mine, settings, { listMatch: others.length ? msg.matchId : undefined, learned: activeModel(msg.settings) });
      return { id: msg.id, ranking, ms: now() - started, tracking: held.data.samples.length > 0 };
    }
    const tags = propose({ data: held.data, map: held.map, videoId: "preview", names: held.names, rules: mergeRules(msg.rules) });
    return { id: msg.id, summary: phaseSummary(tags), ms: now() - started };
  } catch (e) {
    return { id: msg.id, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The reply to a "match" request: the clips of another match, read through `loader` (the API). */
export async function handleMatch(loader: MatchLoader, msg: MatchIn, now: () => number = Date.now): Promise<PreviewOut> {
  const started = now();
  try {
    return { id: msg.id, match: await loadMatch(loader, msg), ms: now() - started };
  } catch (e) {
    return { id: msg.id, error: e instanceof Error ? e.message : String(e) };
  }
}
