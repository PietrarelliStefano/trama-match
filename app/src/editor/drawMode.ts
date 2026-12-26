/**
 * «Disegna» in the Montaggio (A5, PROGETTAZIONE.md §14.A5): the video large, the tools and the quick bar, the
 * inspector only on request. An interface state of `EditorPage`, never saved: these rules are pure and tested.
 *
 *   escapeStep({ drawing, details, tool, ... })  // what Esc does now
 *   canDraw({ items, presenting })               // D, «Disegna» and «Fermo immagine» may open it
 *   drawingWhere(item, index, local)             // «Fermo immagine 2 · 0:03»
 */
import { formatTime } from "../lib/format";
import type { Item } from "./model";

export interface EscapeState {
  drawing: boolean;
  /** The full inspector open over the video («Dettagli»). */
  details: boolean;
  tool: boolean;
  presenting: boolean;
  cardMenu: boolean;
  tracking: boolean;
}

/**
 * What Esc does, first match wins: out of «Presenta», the «Cartello» menu, the choice of what to follow, then
 * in Disegna «Dettagli» → the tool (locked too) → out of Disegna (the selection stays); outside it the tool,
 * then the selection, as before.
 */
export type EscapeStep = "present" | "cardMenu" | "tracking" | "details" | "tool" | "leave" | "deselect";

export function escapeStep(s: EscapeState): EscapeStep {
  if (s.presenting) return "present";
  if (s.cardMenu) return "cardMenu";
  if (s.tracking) return "tracking";
  if (s.drawing && s.details) return "details";
  if (s.tool) return "tool";
  return s.drawing ? "leave" : "deselect";
}

/** Disegna opens only on a montage with something in it, and not while presenting. */
export const canDraw = (s: { items: number; presenting: boolean }): boolean => s.items > 0 && !s.presenting;

const KIND: Record<Item["kind"], string> = { clip: "Clip", freeze: "Fermo immagine", card: "Cartello" };

/** Where the drawing goes: the element under the playhead, its number in the montage, the time inside it. */
export function drawingWhere(item: Pick<Item, "kind"> | null, index: number, local: number | null): string {
  if (!item || index < 0) return "";
  const at = local === null ? "" : ` · ${formatTime(local)}`;
  return `${KIND[item.kind]} ${index + 1}${at}`;
}
