/**
 * Exports whose graphics are being drawn in the page, before the engine has them (A1, `editor/exportRunner.ts`).
 * Kept here, apart from the runner, so that the job centre (`lib/jobs.ts`) can read them without importing the
 * editor.
 */
import { useSyncExternalStore } from "react";

export interface Preparing {
  /** `prep-<n>`: unique in this session. */
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  done: number;
  total: number;
  /** The share of the whole bar that goes to the graphics (exportProgress.prepShare). */
  share: number;
}

let list: Preparing[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const preparing = (): Preparing[] => list;

export function onPreparing(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const usePreparing = (): Preparing[] => useSyncExternalStore(onPreparing, preparing);

export function addPreparing(p: Preparing): void {
  list = [...list, p];
  emit();
}

export function updatePreparing(id: string, patch: Partial<Preparing>): void {
  list = list.map((p) => (p.id === id ? { ...p, ...patch } : p));
  emit();
}

export function removePreparing(id: string): void {
  list = list.filter((p) => p.id !== id);
  emit();
}

// «Annulla» on a preparation: the runner stops at its next graphic.
const stopped = new Set<string>();
export const cancelPreparing = (id: string): void => void stopped.add(id);
export const isStopped = (id: string): boolean => stopped.has(id);
export const forgetStopped = (id: string): void => void stopped.delete(id);
