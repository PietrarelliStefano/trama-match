/**
 * The night queue (F7, docs/PROGETTAZIONE.md §3.0c): words and moves of the queue window, kept pure so they can be
 * tested, plus `useNightQueue`, which reads `/api/queue` at the same rhythm as the background jobs (lib/jobs.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { NightQueueState, QueueItem, QueueSummary } from "../api/types";
import { ACTIVE_MS, IDLE_MS } from "./jobs";

/** What «Avvia la pre-analisi» says: started now, or where it waits. */
export function positionMessage(position: number | undefined): string {
  if (!position || position <= 1) return "Pre-analisi avviata.";
  return `Pre-analisi in coda: ${position}ª. La coda si vede in Gare.`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "04:12" in the Mac's time from the engine's UTC time. */
export function clockOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The counts of a summary, in words: «5 pre-analisi fatte, 1 non riuscita, 1 saltata». */
export function summaryCounts(summary: Pick<QueueSummary, "items">): string {
  const n = (status: string) => summary.items.filter((i) => i.status === status).length;
  const done = n("done");
  const parts = [`${done} ${done === 1 ? "pre-analisi fatta" : "pre-analisi fatte"}`];
  if (n("failed")) parts.push(plural(n("failed"), "non riuscita", "non riuscite"));
  if (n("skipped")) parts.push(plural(n("skipped"), "saltata", "saltate"));
  return parts.join(", ");
}

/** The morning notice: «Coda finita alle 04:12: 5 pre-analisi fatte, 1 non riuscita». */
export function summaryHeadline(summary: QueueSummary): string {
  const at = clockOf(summary.finished_at);
  return `Coda finita${at ? ` alle ${at}` : ""}: ${summaryCounts(summary)}.`;
}

export const RESULT_LABELS = { done: "Fatta", failed: "Non riuscita", skipped: "Saltata" } as const;

/** "1 h 05 min", "12 min", "40 s": how long a pre-analysis took or has been running. */
export function formatSpan(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
}

export type Move = "up" | "down" | "top";

/** The ids of the waiting items after a move; the running one is never part of it and never moves. */
export function moved(items: Pick<QueueItem, "id" | "status">[], id: string, move: Move): string[] {
  const waiting = items.filter((i) => i.status !== "running").map((i) => i.id);
  const at = waiting.indexOf(id);
  if (at < 0) return waiting;
  const out = waiting.filter((x) => x !== id);
  const to = move === "top" ? 0 : move === "up" ? Math.max(0, at - 1) : Math.min(waiting.length - 1, at + 1);
  out.splice(to, 0, id);
  return out;
}

/** How many pre-analyses wait or run: the number on the «Coda» button. */
export const queueCount = (state: NightQueueState | null): number => state?.items.length ?? 0;

/** The queue, read again every 1,5 s while something runs and every 6 s otherwise (as the background jobs). */
export function useNightQueue(): { state: NightQueueState | null; reload: () => Promise<void>; set: (s: NightQueueState) => void } {
  const [state, setState] = useState<NightQueueState | null>(null);
  const live = useRef(true);
  const reload = useCallback(async () => {
    try {
      const next = await api.nightQueue();
      if (live.current) setState(next);
    } catch {
      /* engine busy or closing: the next round tries again */
    }
  }, []);
  useEffect(() => {
    live.current = true;
    let timer = 0;
    const round = async () => {
      if (typeof document === "undefined" || !document.hidden) await reload();
      if (live.current) timer = window.setTimeout(round, stateRef.current?.items.length ? ACTIVE_MS : IDLE_MS);
    };
    void round();
    return () => {
      live.current = false;
      window.clearTimeout(timer);
    };
  }, [reload]);
  const stateRef = useRef(state);
  stateRef.current = state;
  return { state, reload, set: setState };
}
