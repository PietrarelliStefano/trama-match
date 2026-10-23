/** Review of AI proposals: each action is one batch of ops, so one undo step. */
import type { EventOps, TagEvent } from "../api/types";
import { clearOverlaps, isConfirmed } from "../analysis/tagging";

/**
 * Accepting turns proposals into tags. An accepted moment wins over the
 * confirmed moments it overlaps, as if the analyst had tagged it there.
 */
export function acceptOps(events: TagEvent[], accepted: TagEvent[]): EventOps {
  const current = new Map(events.filter((e) => isConfirmed(e)).map((e) => [e.id, e]));
  const upsert = new Map<string, TagEvent>();
  const deleted = new Set<string>();
  for (const p of [...accepted].sort((a, b) => a.start - b.start)) {
    const tag: TagEvent = { ...p, status: "confirmed" };
    const ops = p.kind === "moment" ? clearOverlaps([...current.values()], tag) : { upsert: [], delete: [] };
    for (const e of ops.upsert) {
      upsert.set(e.id, e);
      current.set(e.id, e);
    }
    for (const id of ops.delete) {
      upsert.delete(id);
      current.delete(id);
      deleted.add(id);
    }
    upsert.set(tag.id, tag);
    current.set(tag.id, tag);
  }
  return { upsert: [...upsert.values()], delete: [...deleted] };
}

/** Rejected proposals are kept (as rejected) so the AI does not propose them again. */
export function rejectOps(rejected: TagEvent[]): EventOps {
  return { upsert: rejected.map((p) => ({ ...p, status: "rejected" as const })), delete: [] };
}

/** New proposals replace the ones still waiting; accepted and rejected ones stay. */
export function replaceProposalsOps(events: TagEvent[], videoId: string, fresh: TagEvent[]): EventOps {
  const stale = events.filter((e) => e.video_id === videoId && e.status === "proposed").map((e) => e.id);
  return { upsert: fresh, delete: stale };
}

/** Proposals the queue shows, by time or by reliability (most reliable first). */
export function ordered(proposals: TagEvent[], by: "time" | "score"): TagEvent[] {
  const list = [...proposals];
  return by === "time" ? list.sort((a, b) => a.start - b.start) : list.sort((a, b) => (b.ai_score ?? 0) - (a.ai_score ?? 0) || a.start - b.start);
}
