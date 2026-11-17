import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { Project, TeamSide } from "../api/types";
import { learn, type Example, type LearnResult } from "./learn";
import type { MatchClips } from "./matchClips";
import { featureKey, mergeRanking, type CodedClips } from "./patterns";
import { otherTeamMatches, type OthersState } from "./teamMatches";
import type { MatchReader } from "./useProposer";

/**
 * What was read of the other matches, kept for the session: a few kB of clip features per match, never the analyses.
 * A match is read again when its project changes or when the weights change what is read of a clip.
 */
const kept = new Map<string, MatchClips>();

async function readMatch(read: MatchReader, projectId: string, side: TeamSide, stamp: string, settings: unknown, examples = false, ruleSettings?: unknown): Promise<MatchClips> {
  // The examples are the analyst's flags and montages of the moment: always read again.
  if (examples) return read({ projectId, team: side, settings, examples, ruleSettings });
  const key = `${projectId}|${stamp}|${side}|${featureKey(settings)}|${ruleSettings === undefined ? "" : JSON.stringify(ruleSettings)}`;
  const hit = kept.get(key);
  if (hit) return hit;
  const out = await read({ projectId, team: side, settings, ruleSettings });
  kept.set(key, out);
  return out;
}

export interface OtherMatches {
  state: OthersState;
  /** The clips of the other matches, by code; empty until read (and when there are none). */
  clips: CodedClips[];
  /** Changes with the clips: part of the key of the ranking. */
  key: string;
}

const OFF: OtherMatches = { state: { status: "off" }, clips: [], key: "" };

/**
 * The team's other matches for the order of importance, read one at a time in the worker when `enabled`.
 * `restart` changes when the worker does (a new analysis on screen): what was being read is asked again.
 * `ruleSettings` is the rules file (fasi.json): each match is read with its own rules (matchClips.ts).
 */
export function useOtherMatches(enabled: boolean, project: Project, team: TeamSide, settings: unknown, read: MatchReader, restart: unknown, ruleSettings?: unknown): OtherMatches {
  const [result, setResult] = useState<OtherMatches>(OFF);
  const features = `${featureKey(settings)}|${ruleSettings === undefined ? "" : JSON.stringify(ruleSettings)}`;
  // «Ultime gare»: how many of the team's other matches («Pesi dell'importanza»).
  const count = mergeRanking(settings).otherMatches;
  useEffect(() => {
    if (!enabled) {
      setResult(OFF);
      return;
    }
    let live = true;
    setResult({ state: { status: "loading", done: 0, total: 0 }, clips: [], key: "" });
    (async () => {
      const matches = otherTeamMatches(project, team, await api.listProjects(), count);
      const used: { label: string; match: MatchClips }[] = [];
      for (let i = 0; i < matches.length && live; i++) {
        setResult({ state: { status: "loading", done: i, total: matches.length }, clips: [], key: "" });
        const m = matches[i];
        // One match that cannot be read does not stop the others.
        const match = await readMatch(read, m.projectId, m.side, m.stamp, settings, false, ruleSettings).catch(() => null);
        if (match?.groups.length) used.push({ label: m.label, match });
      }
      if (!live) return;
      setResult({
        state: { status: "ready", used: used.length, found: matches.length, labels: used.map((u) => u.label) },
        clips: used.flatMap((u) => u.match.groups),
        key: `${features}|${used.map((u) => `${u.match.projectId}:${u.match.tags}`).join(",")}`,
      });
    })().catch(() => live && setResult({ state: { status: "error" }, clips: [], key: "" }));
    return () => {
      live = false;
    };
    // The weights only matter here through what is read of a clip (`features`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, project.id, project.home_name, project.away_name, project.match_date, team, features, count, read, restart]);
  return result;
}

/** Projects looked at for «Usa le mie scelte»: the most recent ones. */
const LEARN_PROJECTS = 40;

/**
 * «Usa le mie scelte»: the analyst's choices in every match (accepted imported tags, flagged or used in a montage,
 * against the other accepted ones), read match by match in the worker, then the model (learn.ts).
 */
export async function learnFromChoices(read: MatchReader, settings: unknown, onProgress: (done: number, total: number) => void, ruleSettings?: unknown): Promise<LearnResult> {
  const projects = (await api.listProjects())
    .sort((a, b) => (b.match_date || b.created_at).localeCompare(a.match_date || a.created_at))
    .slice(0, LEARN_PROJECTS);
  const examples: Example[] = [];
  for (let i = 0; i < projects.length; i++) {
    onProgress(i, projects.length);
    const p = projects[i];
    const match = await readMatch(read, p.id, p.analysis_team === "away" ? "away" : "home", p.updated_at, settings, true, ruleSettings).catch(() => null);
    if (match?.examples) examples.push(...match.examples);
  }
  onProgress(projects.length, projects.length);
  return learn(examples);
}
