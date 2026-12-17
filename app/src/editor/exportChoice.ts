/**
 * What the export window exports (A1), as pure logic: the three sources of the old Export page, which of them a
 * match allows, and which tags «Clip dai tag» takes (by code, or as chosen in Analisi › Rivedere).
 */
import { isConfirmed } from "../analysis/tagging";
import type { TagEvent } from "../api/types";

export type ExportSource = "sequence" | "clips" | "tags";

/** The tags handed over by Analisi › Rivedere: those of its filter, and the one selected there. */
export interface TagPreset {
  ids: string[];
  /** A confirmed tag selected in Rivedere, offered as «Solo il tag selezionato». */
  selectedId?: string | null;
}

/** How «Clip dai tag» picks: the tags of Rivedere, only the selected one, or by code as from the Montaggio. */
export type TagPick = "preset" | "selected" | "code";

export interface TagEntry {
  ev: TagEvent;
  rowKey: string;
  flagged: boolean;
}

export interface TagFilter {
  pick: TagPick;
  code: string;
  onlyFlagged: boolean;
  preset?: TagPreset | null;
}

/** The tags of «Clip dai tag», in the order of the entries (by video and time). */
export function pickTags<T extends TagEntry>(entries: T[], f: TagFilter): T[] {
  const confirmed = entries.filter((e) => isConfirmed(e.ev));
  if (f.pick === "selected" && f.preset?.selectedId) return confirmed.filter((e) => e.ev.id === f.preset!.selectedId);
  if (f.pick === "preset" && f.preset) {
    const wanted = new Set(f.preset.ids);
    return confirmed.filter((e) => wanted.has(e.ev.id));
  }
  return confirmed.filter((e) => (!f.code || e.rowKey === f.code) && (!f.onlyFlagged || e.flagged));
}

/** The confirmed tags among those Rivedere shows: proposals are never exported as tags. */
export function rivedereTags(shown: { ev: TagEvent }[], selectedId: string | null): TagPreset {
  const ids = shown.filter((i) => isConfirmed(i.ev)).map((i) => i.ev.id);
  const selected = selectedId && shown.some((i) => i.ev.id === selectedId && isConfirmed(i.ev)) ? selectedId : null;
  return { ids, selectedId: selected };
}

/** Why a source cannot be chosen ("" when it can): an empty montage leaves only «Clip dai tag». */
export function sourceProblem(source: ExportSource, montageItems: number, tags: number): string {
  if (source === "tags") return tags ? "" : "Non ci sono tag confermati.";
  return montageItems ? "" : "Il montaggio è vuoto: aggiungi clip nel Montaggio.";
}

/** The source the window opens on: the one asked for if possible, otherwise the first that can export. */
export function firstSource(asked: ExportSource | undefined, montageItems: number, tags: number): ExportSource {
  if (asked && !sourceProblem(asked, montageItems, tags)) return asked;
  if (!sourceProblem("sequence", montageItems, tags)) return "sequence";
  return "tags";
}
