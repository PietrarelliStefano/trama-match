/**
 * The team report's heavy work away from the page: downloads the linked matches (tags, pre-analysis), prepares
 * them as Analisi does (ai.prepareAnalysis) and computes maps, shapes, figures and set plays (compute.ts).
 */
import { api } from "../api/client";
import type { MatchSheet, TeamSide } from "../api/types";
import { computeReport, type Computed } from "./compute";
import { loadMatch } from "./load";

export interface WorkerIn {
  id: number;
  matches: { project_id: string; side: TeamSide; sheet: MatchSheet | null }[];
}

export type WorkerOut = { id: number; ok: true; result: Computed } | { id: number; ok: false; error: string };

self.onmessage = ({ data }: MessageEvent<WorkerIn>) => {
  void (async () => {
    try {
      const loaded = await Promise.all(data.matches.map((m) => loadMatch(api, m)));
      self.postMessage({ id: data.id, ok: true, result: computeReport(loaded) } satisfies WorkerOut);
    } catch (e) {
      self.postMessage({ id: data.id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies WorkerOut);
    }
  })();
};
