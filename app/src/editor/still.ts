/**
 * A freeze frame as a picture (F10a) and as a key moment of the report (F10b): which freeze the playhead is on,
 * and what the picture is called. Pure: the page only reads it.
 */
import type { FreezeItem, Item } from "./model";

export interface PlacedItem {
  item: Item;
  start: number;
  end: number;
}

export interface FreezeHere {
  item: FreezeItem;
  /** Where the playhead is inside it: the instant of its graphics. */
  local: number;
  /** Its number among the freezes of the montage, from 1. */
  number: number;
}

/** The freeze frame under the playhead, or the selected one; null on a clip or a card. */
export function freezeHere(placed: PlacedItem[], t: number, selectedId?: string | null): FreezeHere | null {
  const freezes = placed.filter((p) => p.item.kind === "freeze");
  const under = placed.find((p) => t >= p.start && t < p.end) ?? (placed.length && t >= placed[placed.length - 1].end ? placed[placed.length - 1] : undefined);
  let place = under?.item.kind === "freeze" ? under : undefined;
  let local = place ? Math.min(t, place.end) - place.start : 0;
  if (!place && selectedId) {
    place = freezes.find((p) => p.item.id === selectedId);
    // Selected but elsewhere: its graphics as they are once they have all appeared, in the middle.
    local = place ? (place.end - place.start) / 2 : 0;
  }
  if (!place) return null;
  return { item: place.item as FreezeItem, local: Math.max(0, local), number: freezes.indexOf(place) + 1 };
}

/** «<montaggio> – fermo <n>», the file name without the extension. */
export const stillName = (montage: string, number: number): string => `${montage.trim() || "Montaggio"} – fermo ${number}`;

/** Why the commands on a freeze are off, for the tooltip; empty when they can run. */
export const stillHint = (here: FreezeHere | null): string => (here ? "" : "Fai prima un fermo immagine (F)");
