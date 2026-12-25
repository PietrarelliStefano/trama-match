/** Loading a linked match for the report worker: tags, videos and pre-analysis prepared as in Analisi. */
import type { api as Api } from "../api/client";
import type { MatchSheet, TeamSide } from "../api/types";
import { prepareAnalysis } from "../ai/ai";
import { effectiveRules, type RulesSettings } from "../ai/ruleProfiles";
import type { LoadedMatch } from "./compute";

export async function loadMatch(api: Pick<typeof Api, "getProject" | "listEvents" | "listPlayers" | "getAnalysis" | "analysisData">, m: { project_id: string; side: TeamSide; sheet: MatchSheet | null }, settings?: RulesSettings | null): Promise<LoadedMatch> {
  const [project, tagged, players] = await Promise.all([
    api.getProject(m.project_id), api.listEvents(m.project_id), api.listPlayers(m.project_id).catch(() => []),
  ]);
  // Tags name their players by id; the report wants names. Someone no longer in the roster is left out, never an id.
  const names = new Map(players.map((p) => [p.id, p.name]));
  const events = tagged.map((e) => ({ ...e, players: (e.players ?? []).flatMap((id) => names.get(id) ?? []) }));
  const analyses: LoadedMatch["analyses"] = [];
  for (const v of project.videos) {
    const info = await api.getAnalysis(project.id, v.id).catch(() => null);
    if (!info?.has_data) continue;
    const data = await api.analysisData(project.id, v.id).catch(() => null);
    // Same preparation as in Analisi: impossible positions out, the 2nd half of a whole-match video turned round.
    if (data) analyses.push({ videoId: v.id, data: prepareAnalysis(data, v.second_half), map: info.team_map, secondHalf: v.second_half });
  }
  return {
    id: project.id, side: m.side, events, analyses,
    videos: project.videos.map((v) => ({ id: v.id, part: v.part, kickoff_offset: v.kickoff_offset, second_half: v.second_half })),
    sheet: m.sheet,
    // The match's own rules (profile + its own values), as «Rifai le proposte» uses them.
    ...(settings ? { rules: effectiveRules(settings, project).rules } : {}),
  };
}
