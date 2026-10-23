/**
 * Tagged items of a project, with undo/redo and saving in the background.
 * Every user action is one batch of ops: applied locally at once (tagging
 * must never wait for disk), then saved in order.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { api } from "../api/client";
import type { EventOps, TagEvent } from "../api/types";
import { applyOps, invertOps } from "./tagging";

interface Step {
  ops: EventOps;
  inverse: EventOps;
}

export interface StoreState {
  events: TagEvent[];
  loaded: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  error: string;
}

const HISTORY = 200;

export class AnalysisStore {
  private state: StoreState = { events: [], loaded: false, canUndo: false, canRedo: false, saving: false, error: "" };
  private listeners = new Set<() => void>();
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private queue: EventOps[] = [];
  private flushing = false;

  constructor(
    private projectId: string,
    private save: (projectId: string, ops: EventOps) => Promise<unknown> = api.applyEvents,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = () => this.state;

  get events() {
    return this.state.events;
  }

  load(events: TagEvent[]) {
    this.undoStack = [];
    this.redoStack = [];
    this.set({ events: applyOps([], { upsert: events, delete: [] }), loaded: true });
  }

  apply(ops: EventOps) {
    if (!ops.upsert.length && !ops.delete.length) return;
    const inverse = invertOps(this.state.events, ops);
    this.undoStack.push({ ops, inverse });
    if (this.undoStack.length > HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.commit(ops);
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return;
    this.redoStack.push(step);
    this.commit(step.inverse);
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return;
    this.undoStack.push(step);
    this.commit(step.ops);
  }

  fail(message: string) {
    this.set({ loaded: true, error: message });
  }

  /** Retry saving after an error. */
  retry() {
    this.set({ error: "" });
    void this.flush();
  }

  private commit(ops: EventOps) {
    this.set({ events: applyOps(this.state.events, ops) });
    this.queue.push(ops);
    void this.flush();
  }

  private async flush() {
    if (this.flushing) return;
    this.flushing = true;
    this.set({ saving: true });
    try {
      while (this.queue.length) {
        await this.save(this.projectId, this.queue[0]);
        this.queue.shift();
      }
      this.set({ error: "" });
    } catch (e) {
      this.set({ error: `Modifiche non salvate: ${(e as Error).message}` });
    } finally {
      this.flushing = false;
      this.set({ saving: this.queue.length > 0 });
    }
  }

  private set(patch: Partial<StoreState>) {
    this.state = {
      ...this.state,
      ...patch,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    };
    for (const l of this.listeners) l();
  }
}

export function useAnalysisStore(projectId: string) {
  const store = useMemo(() => new AnalysisStore(projectId), [projectId]);
  const state = useSyncExternalStore(store.subscribe, store.getState);
  useEffect(() => {
    let cancelled = false;
    api
      .listEvents(projectId)
      .then((events) => !cancelled && store.load(events))
      .catch((e: Error) => !cancelled && store.fail(`Tag non caricati: ${e.message}`));
    return () => {
      cancelled = true;
    };
  }, [projectId, store]);
  return { store, state };
}
