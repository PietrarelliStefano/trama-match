/**
 * R2: the montages linked to a report, loaded for «Le clip del video» (their items, the match's videos and ESPN
 * events for minute and score). A montage that does not load (match or montage deleted) is left out and named.
 */
import { useEffect, useState } from "react";
import { placeMatchEvents } from "../analysis/derive";
import { api } from "../api/client";
import type { MatchEvent, ReportClipLink } from "../api/types";
import { matchLine } from "../editor/toReport";
import type { LoadedMontage } from "./clips";
import { normalizeDoc as normalizeSequence } from "../editor/model";
import { montageLook } from "./look";

export interface ClipMontages {
  montages: LoadedMontage[];
  /** The montages of the links that could not be read. */
  failed: ReportClipLink[];
  loading: boolean;
}

export async function loadMontage(link: ReportClipLink): Promise<LoadedMontage | null> {
  const [project, sequences] = await Promise.all([api.getProject(link.project_id), api.listSequences(link.project_id)]);
  const seq = sequences.find((s) => s.id === link.sequence_id);
  if (!seq) return null;
  let events: MatchEvent[] | null = null;
  if (project.espn_event) events = await api.matchEvents(project.id).then((r) => r.events).catch(() => null);
  return {
    projectId: project.id, sequenceId: seq.id, name: seq.name, doc: seq.doc,
    videos: project.videos.map((v) => ({ id: v.id, part: v.part, kickoff_offset: v.kickoff_offset, second_half: v.second_half, position: v.position })),
    placed: events ? placeMatchEvents(events, project.videos) : null,
    match: matchLine(project, events), date: (project.match_date || "").slice(0, 10),
    look: montageLook(seq.name, normalizeSequence(seq.doc).theme, project),
  };
}

/** Read again when the links change or `version` moves (after the Montaggio wrote to the report). */
export function useClipMontages(links: ReportClipLink[], version = 0): ClipMontages {
  const [state, setState] = useState<ClipMontages>({ montages: [], failed: [], loading: false });
  const key = links.map((l) => `${l.project_id}:${l.sequence_id}`).join(",");
  useEffect(() => {
    let live = true;
    if (!links.length) {
      setState({ montages: [], failed: [], loading: false });
      return;
    }
    setState((s) => ({ ...s, loading: true }));
    Promise.all(links.map((l) => loadMontage(l).catch(() => null))).then((found) => {
      if (!live) return;
      setState({
        montages: found.filter((m): m is LoadedMontage => !!m),
        failed: links.filter((_, k) => !found[k]),
        loading: false,
      });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);
  return state;
}
