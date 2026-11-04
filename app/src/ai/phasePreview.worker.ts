/** The phase proposals under draft rules, away from the page: a whole match takes a few seconds. */
import type { AnalysisData, AnalysisInfo } from "../api/types";
import { propose } from "./proposals";
import { mergeRules, phaseSummary } from "./rules";

export type PreviewIn =
  | { type: "data"; data: AnalysisData; map: AnalysisInfo["team_map"]; names: { home: string; away: string } }
  | { type: "run"; id: number; rules: unknown };

let held: Extract<PreviewIn, { type: "data" }> | null = null;

self.onmessage = ({ data }: MessageEvent<PreviewIn>) => {
  if (data.type === "data") {
    held = data;
    return;
  }
  if (!held) {
    self.postMessage({ id: data.id, error: "Pre-analisi non caricata" });
    return;
  }
  const started = Date.now();
  const tags = propose({ data: held.data, map: held.map, videoId: "preview", names: held.names, rules: mergeRules(data.rules) });
  self.postMessage({ id: data.id, summary: phaseSummary(tags), ms: Date.now() - started });
};
