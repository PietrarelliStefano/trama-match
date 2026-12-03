/**
 * The night queue of several matches (F7): what the dialog in Gare shows, as pure functions.
 * The engine keeps the queue (`night_queue.py`, `$TRAMA_MATCH_HOME/coda.json`) and runs one job at a time.
 */
import type { QueueCandidate, QueueItem, QueueKind, QueueState, QueueSummary } from "../api/types";

export const KIND_LABELS: Record<QueueKind, string> = {
  analysis: "Pre-analisi AI",
  proxy: "Copia di lavoro",
  export: "Export",
};

export const STATUS_LABELS: Record<QueueItem["status"], string> = {
  waiting: "In attesa",
  running: "In corso",
  done: "Fatto",
  error: "Non riuscito",
  skipped: "Saltato",
};

/** The waiting items in a new order after moving one up (-1) or down (+1); the same order when it cannot move. */
export function moveItem(items: Pick<QueueItem, "id" | "status">[], id: string, delta: -1 | 1): string[] {
  const ids = items.filter((i) => i.status === "waiting").map((i) => i.id);
  const at = ids.indexOf(id);
  const to = at + delta;
  if (at < 0 || to < 0 || to >= ids.length) return ids;
  [ids[at], ids[to]] = [ids[to], ids[at]];
  return ids;
}

/** «1 h 05 min», «12 min», «40 s»: how long a job or the whole run took. */
export function durationText(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** «2 fatti, 1 non riuscito, 1 saltato · 1 ancora in coda»: the morning summary in one line. */
export function summaryText(summary: Pick<QueueSummary, "done" | "error" | "skipped" | "waiting">): string {
  const parts = [
    summary.done ? plural(summary.done, "fatto", "fatti") : "",
    summary.error ? plural(summary.error, "non riuscito", "non riusciti") : "",
    summary.skipped ? plural(summary.skipped, "saltato", "saltati") : "",
  ].filter(Boolean);
  const ended = parts.length ? parts.join(", ") : "nessun lavoro finito";
  return summary.waiting ? `${ended} · ${summary.waiting} ancora in coda` : ended;
}

/** The summary is worth showing in Gare: a run ended and the analyst has not looked at it yet. */
export function hasNewSummary(state: Pick<QueueState, "run"> | null): boolean {
  return !!state && state.run.state === "idle" && !!state.run.finished_at && !state.run.seen;
}

/** Jobs waiting or running: the number on the «Coda» button. */
export function pendingCount(state: Pick<QueueState, "items"> | null): number {
  return state ? state.items.filter((i) => i.status === "waiting" || i.status === "running").length : 0;
}

/** The line under a job: why it failed or was skipped, what is left to do, how long it took. */
export function itemDetail(item: Pick<QueueItem, "status" | "error" | "note" | "seconds" | "progress">): string {
  if (item.status === "running") return item.progress != null ? `${Math.round(item.progress * 100)}%` : "Avvio";
  if (item.status === "error" || item.status === "skipped") return item.error;
  if (item.status === "done") return [durationText(item.seconds), item.note].filter(Boolean).join(" · ");
  return item.note;
}

/** «Più gare…» (F7b): «2 video da analizzare · 1 h 30 min». */
export function candidateLine(c: Pick<QueueCandidate, "videos" | "seconds">): string {
  const what = c.videos === 1 ? "1 video da analizzare" : `${c.videos} video da analizzare`;
  const long = durationText(c.seconds);
  return long ? `${what} · ${long}` : what;
}

/** The warning next to a match with videos whose file is gone; empty when all are there. */
export function missingNote(c: Pick<QueueCandidate, "missing">): string {
  if (!c.missing) return "";
  return c.missing === 1 ? "1 video non trovato: verrà saltato" : `${c.missing} video non trovati: verranno saltati`;
}

/** The ticked matches in the order of the list (the order the queue gets them in). */
export function chosenInOrder(candidates: Pick<QueueCandidate, "project_id">[], ticked: ReadonlySet<string>): string[] {
  return candidates.map((c) => c.project_id).filter((id) => ticked.has(id));
}
