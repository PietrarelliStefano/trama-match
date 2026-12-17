/**
 * The two views of the code window (A3, PROGETTAZIONE.md §14.A3): «Essenziale» and «Completa». The level only
 * changes which buttons are in view and which descriptors are open in the clip: the codes, their keys and
 * everything that reads tags (Sportscode, proposals, ranking, report) never look at it.
 *
 *   const level = usePadLevel();            // remembered between launches
 *   const shown = padCodes(book, level);    // the buttons of the code window
 *   isEssentialGroup("esito")               // open in the clip also in «Essenziale»
 */
import { useSyncExternalStore } from "react";
import { inCodeWindow, type Codebook, type EventCode, type MomentCode } from "./codebook";

export type PadLevel = "essenziale" | "completa";

export const PAD_LEVELS: { id: PadLevel; label: string; title: string }[] = [
  { id: "essenziale", label: "Essenziale", title: "I quattro momenti, tiro, gol, ingresso in area, palle inattive e gioco fermo: gli altri tasti funzionano lo stesso" },
  { id: "completa", label: "Completa", title: "Tutti gli eventi, il segnaposto e le sottofasi con un tasto" },
];

/** The four moments, the set pieces and «gioco fermo»: their parents are not sub-phases. */
const ESSENTIAL_MOMENTS = new Set(["fase_possesso", "fase_non_possesso", "transizione_pos", "transizione_neg", "corner", "punizione", "rimessa_laterale", "rigore", "calcio_inizio", "gioco_fermo"]);
const ESSENTIAL_EVENTS = new Set(["tiro", "gol", "ingresso_area"]);

/** Descriptor groups open in the clip in «Essenziale»: the outcomes (zone, players, flags and note are apart). */
const ESSENTIAL_GROUPS = new Set(["esito", "esito_tr", "esito_pi", "rigore_esito", "tiro_esito", "cross_esito"]);

export const isEssentialGroup = (groupId: string): boolean => ESSENTIAL_GROUPS.has(groupId);

export interface PadCodes {
  moments: MomentCode[];
  events: EventCode[];
  /** The «segnaposto» (M), only in «Completa». */
  marker: EventCode | null;
}

/** The buttons of the code window at a level. Pure: the keys of every code keep working at both levels. */
export function padCodes(book: Codebook, level: PadLevel): PadCodes {
  const moments = book.moments.filter(inCodeWindow);
  const events = book.events.filter((c) => !c.disabled && c.kind === "event");
  const marker = book.events.find((c) => !c.disabled && c.kind === "marker") ?? null;
  if (level === "completa") return { moments, events, marker };
  return {
    moments: moments.filter((c) => ESSENTIAL_MOMENTS.has(c.id)),
    events: events.filter((c) => ESSENTIAL_EVENTS.has(c.id)),
    marker: null,
  };
}

// -- the remembered choice ------------------------------------------------------------------------------------

const KEY = "trama-match.pulsantiera.livello";
const listeners = new Set<() => void>();
let current: PadLevel | null = null;

function read(): PadLevel {
  try {
    return localStorage.getItem(KEY) === "completa" ? "completa" : "essenziale";
  } catch {
    return "essenziale";
  }
}

export const padLevel = (): PadLevel => (current ??= read());

export function setPadLevel(level: PadLevel): void {
  if (padLevel() === level) return;
  current = level;
  try {
    localStorage.setItem(KEY, level);
  } catch {
    // Storage unavailable: the level is just not remembered.
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const usePadLevel = (): PadLevel => useSyncExternalStore(subscribe, padLevel);
