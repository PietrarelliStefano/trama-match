/**
 * The panels of Prepara («Video · Rose · Colori · Regole AI · Dati esterni · Trama»): the last one opened is remembered between
 * launches. A2: the items of the preparation list open them, and the summary of a ready match links to them.
 */
import { useSyncExternalStore } from "react";
import type { GaraTab } from "../../screens/workStatus";

export const GARA_TABS: { id: GaraTab; label: string }[] = [
  { id: "video", label: "Video" },
  { id: "rose", label: "Rose" },
  { id: "aspetto", label: "Colori" },
  { id: "regole", label: "Regole AI" },
  { id: "dati", label: "Dati esterni" },
  { id: "trama", label: "Trama" },
];
const KEY = "trama-match.gara.tab";

export const isGaraTab = (value: unknown): value is GaraTab => GARA_TABS.some((t) => t.id === value);

function read(): GaraTab {
  try {
    const saved = localStorage.getItem(KEY);
    return isGaraTab(saved) ? saved : "video";
  } catch {
    return "video";
  }
}

let current: GaraTab | null = null;
const listeners = new Set<() => void>();

export const garaTab = (): GaraTab => (current ??= read());

let requested = false;

/** A panel asked for from outside the page (the «next step», a finished job): Prepara opens on it, not on the list. */
export function requestGaraTab(tab: GaraTab): void {
  requested = true;
  setGaraTab(tab);
}

/** Whether a panel was asked for since the last call: read once by Prepara when it opens. */
export function takeGaraRequest(): boolean {
  const was = requested;
  requested = false;
  return was;
}

/** Opens a panel of Prepara. */
export function setGaraTab(tab: GaraTab): void {
  if (garaTab() === tab) return;
  current = tab;
  try {
    localStorage.setItem(KEY, tab);
  } catch {
    // Storage unavailable: the section is just not remembered.
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function useGaraTab(): GaraTab {
  return useSyncExternalStore(subscribe, garaTab);
}
