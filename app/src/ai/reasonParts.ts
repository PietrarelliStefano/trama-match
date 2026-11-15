/**
 * What the queue and the list of tags show of a ranking reason (patterns.ts writes it and reads it back with
 * `parseImportanceReason`): the outcome of the clip in words for the row, and place and effectiveness for a tag
 * accepted from the queue, also when it was ranked before the reason had its fixed layout.
 */
import { parseImportanceReason } from "./patterns";

/** «2ª della costante; questa: primo contatto vinto (dai tuoi tag); efficacia 60%» → «primo contatto vinto». */
export function clipOutcome(clip: string | null | undefined): string {
  const m = /(?:^|[;·]\s*)questa: ([^;·]+)/.exec(clip ?? "");
  return m ? m[1].replace(/\s*\(dai tuoi tag\)\s*$/, "").trim() : "";
}

export interface RankFigures {
  list: "forza" | "deboli";
  /** Place in the list, from 1. */
  position: number;
  /** Effectiveness of the clip 0..1, null when it was not read. */
  effectiveness: number | null;
}

/** Place and effectiveness written on a ranked tag; null when the text is not a ranking. */
export function rankFigures(reason: string | null | undefined): RankFigures | null {
  const parsed = parseImportanceReason(reason);
  if (parsed) return { list: parsed.list, position: parsed.position, effectiveness: parsed.effectiveness };
  // Ranked before the fixed layout: the two marks that were already there.
  const head = /(?:^| · )Punti (di forza|deboli) n\. (\d+)(?: · |$)/.exec(reason ?? "");
  if (!head) return null;
  const eff = /efficacia (\d+)\s?%/.exec(reason ?? "");
  return { list: head[1] === "di forza" ? "forza" : "deboli", position: Number(head[2]), effectiveness: eff ? Number(eff[1]) / 100 : null };
}
