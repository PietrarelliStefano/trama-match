/**
 * What the Export page says about an export under way: the step in words and one bar that moves at about the
 * same pace from the first graphic to the last frame. Pure: the page and the tests read the same functions.
 *
 * An export has two halves. The page first draws the graphics (one PNG per layer, sent to the engine), then the
 * engine renders (`render.py`: each item, then the join). The engine's own progress is already weighted by what
 * each step costs (`render.item_cost`, `join_cost`); here the two halves are put on one bar.
 */
import type { ExportJob } from "../api/types";
import { itemLength, type Item } from "./model";

/** What a frame with a graphic under the players costs, compared with encoding one, and what the other frames of such an item add: `render.UNDER_COST`, `render.PASS_COST`. */
export const UNDER_COST = 8;
export const PASS_COST = 1;
/** Drawing and sending one layer costs about as much as encoding this many frames. */
export const LAYER_COST = 4;

/** Seconds of an item with at least one graphic under the players on screen. */
export function underSeconds(item: Item): number {
  if (item.kind === "card") return 0;
  const length = itemLength(item);
  const spans = item.graphics.filter((g) => g.under).map((g) => [Math.max(0, g.start), Math.min(length, g.start + g.duration)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let end = 0;
  for (const [a, b] of spans) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

/** How long the engine takes for these items, in frames to encode (`render.item_cost`). */
export function renderCost(items: Item[], fps = 25): number {
  return items.reduce((sum, it) => {
    const frames = Math.max(1, Math.round(itemLength(it) * fps));
    const heavy = it.kind !== "card" && it.graphics.some((g) => g.under || g.type === "lens");
    return sum + (heavy ? frames * (1 + PASS_COST) + Math.round(underSeconds(it) * fps) * UNDER_COST : frames);
  }, 0);
}

/** The share of the bar that goes to preparing `layers` graphics before the engine starts: 0…0,9. */
export function prepShare(layers: number, cost: number): number {
  if (layers <= 0) return 0;
  const prep = layers * LAYER_COST;
  return Math.min(0.9, prep / (prep + Math.max(1, cost)));
}

const clamp = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** The bar while the graphics are prepared. */
export function prepProgress(done: number, total: number, share: number): number {
  return total > 0 ? clamp(share * (done / total)) : 0;
}

/** The bar of a job the engine is rendering, after a preparation that took `share` of the whole. */
export function jobProgress(job: Pick<ExportJob, "status" | "progress">, share = 0): number {
  if (job.status === "done") return 1;
  if (job.status === "pending" || job.status === "queued") return clamp(share);
  return clamp(share + (1 - share) * clamp(job.progress));
}

/** «Preparo le grafiche 12/40». */
export function prepText(done: number, total: number): string {
  return total > 0 ? `Preparo le grafiche ${Math.min(done, total)}/${total}` : "Preparo le grafiche";
}

/** The step of a job in words: the engine's own («Clip 3 di 8», «Unisco») while it runs. */
export function stepText(job: Pick<ExportJob, "status" | "step">): string {
  switch (job.status) {
    case "queued": return "Nella coda delle gare: parte quando la avvii (Gare › Coda)";
    case "pending": return "In coda: parte appena finisce il lavoro in corso";
    case "running": return job.step || "Avvio";
    case "cancelled": return "Annullato: nessun file è stato lasciato nella cartella";
    default: return "";
  }
}

export const STATUS_LABELS: Record<ExportJob["status"], string> = {
  queued: "In attesa della coda",
  pending: "In coda",
  running: "In corso",
  done: "Pronto",
  error: "Errore",
  cancelled: "Annullato",
};

/** What the notice says when an export ends while the analyst is elsewhere. */
export function endNotice(job: { status: string; label: string; error?: string }): { text: string; tone: "ok" | "error" | "info" } | null {
  if (job.status === "done") return { text: `${job.label}: pronto`, tone: "ok" };
  if (job.status === "error") return { text: `${job.label}: non riuscito${job.error ? ` (${job.error})` : ""}`, tone: "error" };
  if (job.status === "cancelled") return { text: `${job.label}: annullato`, tone: "info" };
  return null;
}

/** Raised inside the preparation when the analyst presses «Annulla» before the engine has the job. */
export class PrepCancelled extends Error {
  constructor() {
    super("Export annullato");
  }
}

// The share of the bar each job of this session spent on its graphics: a job found already running has none.
const shares = new Map<string, number>();
export const rememberShare = (jobId: string, share: number) => void shares.set(jobId, share);
export const shareOf = (jobId: string) => shares.get(jobId) ?? 0;
