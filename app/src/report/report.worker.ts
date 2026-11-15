/**
 * The team report's heavy work away from the page: downloads the linked matches (tags, pre-analysis), prepares
 * them as Analisi does (ai.prepareAnalysis), one at a time, and computes maps, shapes, figures and set plays (compute.ts).
 */
import { api } from "../api/client";
import type { MatchSheet, TeamSide } from "../api/types";
import { readRulesSettings } from "../ai/ruleProfiles";
import { matchPart, mergeParts, type Computed, type MatchPart } from "./compute";
import { loadMatch } from "./load";

export interface WorkerIn {
  id: number;
  matches: { project_id: string; side: TeamSide; sheet: MatchSheet | null }[];
}

export type WorkerOut = { id: number; ok: true; result: Computed } | { id: number; ok: false; error: string };

self.onmessage = ({ data }: MessageEvent<WorkerIn>) => {
  void (async () => {
    try {
      // The rule profiles once for all the matches; without them (old engine, no file) the defaults.
      const settings = await api.getRuleProfiles().then(readRulesSettings).catch(() => null);
      // One match at a time: a pre-analysis is some 250 MB in memory, and only its results are kept.
      const parts: MatchPart[] = [];
      for (const m of data.matches) parts.push(matchPart(await loadMatch(api, m, settings)));
      self.postMessage({ id: data.id, ok: true, result: mergeParts(parts) } satisfies WorkerOut);
    } catch (e) {
      self.postMessage({ id: data.id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies WorkerOut);
    }
  })();
};
