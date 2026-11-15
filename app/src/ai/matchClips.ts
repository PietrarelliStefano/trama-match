/**
 * One match of the team read for the order of importance: its imported tags with the features of their clips
 * (patterns.extractClips), one video at a time, so that only one analysis document is in memory and none is kept
 * (a whole match is some 28,000 samples; the features of its clips are a few kB). It runs in the analysis worker,
 * which downloads the documents itself: the page never holds them.
 */
import type { AnalysisData, AnalysisInfo, Project, Sequence, TagEvent, TeamSide } from "../api/types";
import { prepareAnalysis } from "./ai";
import { examplesOf, tagsInSequences, type Example } from "./learn";
import { extractClips, rankClips, type CodedClips } from "./patterns";
import { cleanRanking } from "./rankingSettings";
import { effectiveRules, readRulesSettings } from "./ruleProfiles";

/** What is needed of the API (api/client.ts), so tests can stand in for it. */
export interface MatchLoader {
  getProject: (id: string) => Promise<Project>;
  listEvents: (projectId: string) => Promise<TagEvent[]>;
  getAnalysis: (projectId: string, videoId: string) => Promise<AnalysisInfo | null>;
  analysisData: (projectId: string, videoId: string) => Promise<AnalysisData>;
  listSequences: (projectId: string) => Promise<Sequence[]>;
}

export interface MatchRequest {
  projectId: string;
  /** The analysed team's side in that match. */
  team: TeamSide;
  settings?: unknown;
  /**
   * The rules file (`Dati/fasi.json`, as the API gives it): each match is read with its own rules, from its
   * profile and its own changes (ruleProfiles.effectiveRules). None = the defaults.
   */
  ruleSettings?: unknown;
  /** Also the examples for learn.ts: accepted imported tags, chosen or not. */
  examples?: boolean;
}

export interface MatchClips {
  projectId: string;
  /** Videos read (with pre-analysis and imported tags), and the imported tags found. */
  videos: number;
  tags: number;
  groups: CodedClips[];
  examples?: Example[];
}

export async function loadMatch(loader: MatchLoader, req: MatchRequest): Promise<MatchClips> {
  const settings = cleanRanking(req.settings);
  const [project, events] = await Promise.all([loader.getProject(req.projectId), loader.listEvents(req.projectId)]);
  const rules = req.ruleSettings === undefined ? undefined : effectiveRules(readRulesSettings(req.ruleSettings), project).rules;
  const byKey = new Map<string, CodedClips>();
  let videos = 0;
  let tags = 0;
  for (const v of project.videos) {
    const mine = events.filter((e) => e.video_id === v.id && e.origin === "import" && e.status !== "rejected");
    if (!mine.length) continue;
    const info = await loader.getAnalysis(project.id, v.id).catch(() => null);
    if (!info?.has_data) continue;
    const raw = await loader.analysisData(project.id, v.id).catch(() => null);
    if (!raw) continue;
    const context = events.filter((e) => e.video_id === v.id && e.kind === "event" && e.status !== "rejected");
    // The document lives only inside this step: after it, the features are all that is left of the video.
    const groups = extractClips([{ id: v.id, matchId: project.id, data: prepareAnalysis(raw, v.second_half), map: info.team_map, team: req.team, tags: mine, context, rules }], settings);
    videos++;
    tags += mine.length;
    for (const g of groups) {
      const entry = byKey.get(g.key);
      if (entry) entry.clips.push(...g.clips);
      else byKey.set(g.key, g);
    }
  }
  const out: MatchClips = { projectId: project.id, videos, tags, groups: [...byKey.values()] };
  if (req.examples) {
    const sequences = out.groups.length ? await loader.listSequences(project.id).catch(() => []) : [];
    out.examples = examplesOf(project.id, rankClips(out.groups, settings), events, tagsInSequences(sequences.map((s) => s.doc)));
  }
  return out;
}
