/**
 * The phase proposals away from the page: the preview under draft rules (PhaseRulesDialog) and the proposals
 * themselves (useProposer). The analysis document is sent once ("data") and held here.
 */
import type { AnalysisData, AnalysisInfo, TagEvent } from "../api/types";
import { propose } from "./proposals";
import { mergeRules, phaseSummary } from "./rules";

export type PreviewIn =
  | { type: "data"; data: AnalysisData; map: AnalysisInfo["team_map"]; names: { home: string; away: string } }
  | { type: "run"; id: number; rules: unknown }
  | { type: "propose"; id: number; rules: unknown; videoId: string; existing: TagEvent[] };

export type PreviewOut =
  | { id: number; summary: ReturnType<typeof phaseSummary>; ms: number }
  | { id: number; tags: TagEvent[]; ms: number }
  | { id: number; error: string };

let held: Extract<PreviewIn, { type: "data" }> | null = null;

const reply = (msg: PreviewOut) => self.postMessage(msg);

self.onmessage = ({ data }: MessageEvent<PreviewIn>) => {
  if (data.type === "data") {
    held = data;
    return;
  }
  if (!held) {
    reply({ id: data.id, error: "Pre-analisi non caricata" });
    return;
  }
  const started = Date.now();
  try {
    if (data.type === "propose") {
      const tags = propose({ data: held.data, map: held.map, videoId: data.videoId, names: held.names, existing: data.existing, rules: mergeRules(data.rules) });
      reply({ id: data.id, tags, ms: Date.now() - started });
      return;
    }
    const tags = propose({ data: held.data, map: held.map, videoId: "preview", names: held.names, rules: mergeRules(data.rules) });
    reply({ id: data.id, summary: phaseSummary(tags), ms: Date.now() - started });
  } catch (e) {
    reply({ id: data.id, error: e instanceof Error ? e.message : String(e) });
  }
};
