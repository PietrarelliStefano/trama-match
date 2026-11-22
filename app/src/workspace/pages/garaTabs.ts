/** The sections of the Gara page («Video · Rose · Dati esterni · Trama»): the last one opened is remembered between launches. */
import { useSyncExternalStore } from "react";
import type { GaraTab } from "../../screens/workStatus";

export const GARA_TABS: { id: GaraTab; label: string }[] = [
  { id: "video", label: "Video" },
  { id: "rose", label: "Rose" },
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

/** Opens a section of Gara, from the page itself or from outside (the «next step» of the match). */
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
