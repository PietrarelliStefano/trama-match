/** Review of AI proposals: each action is one batch of ops, so one undo step. */
import type { EventOps, TagEvent } from "../api/types";
import { clearOverlaps, isConfirmed } from "../analysis/tagging";
import { rankedTag, type CodeRanking, type RankList } from "./patterns";

/**
 * Accepting turns proposals into tags. An accepted moment wins over the
 * confirmed moments it overlaps, as if the analyst had tagged it there;
 * imported ones (Sportscode) keep their exact cuts and may overlap.
 */
export function acceptOps(events: TagEvent[], accepted: TagEvent[]): EventOps {
  const current = new Map(events.filter((e) => isConfirmed(e)).map((e) => [e.id, e]));
  const upsert = new Map<string, TagEvent>();
  const deleted = new Set<string>();
  for (const p of [...accepted].sort((a, b) => a.start - b.start)) {
    const tag: TagEvent = { ...p, status: "confirmed" };
    const ops = p.kind === "moment" && p.origin !== "import" ? clearOverlaps([...current.values()], tag) : { upsert: [], delete: [] };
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

/**
 * New AI proposals replace the AI ones still waiting; accepted and rejected ones stay, and so do the imported
 * proposals (Sportscode), which are not the AI's to redo.
 */
export function replaceProposalsOps(events: TagEvent[], videoId: string, fresh: TagEvent[]): EventOps {
  const stale = events.filter((e) => e.video_id === videoId && e.status === "proposed" && e.origin !== "import").map((e) => e.id);
  return { upsert: fresh, delete: stale };
}

/** Proposals the queue shows, by time or by reliability (most reliable first). */
export function ordered(proposals: TagEvent[], by: "time" | "score"): TagEvent[] {
  const list = [...proposals];
  return by === "time" ? list.sort((a, b) => a.start - b.start) : list.sort((a, b) => (b.ai_score ?? 0) - (a.ai_score ?? 0) || a.start - b.start);
}

/** A group of the queue ordered by importance: one code's ranked proposals, or the rest (key ""). */
export interface QueueGroup {
  key: string;
  ranking: CodeRanking | null;
  /** In the list's order, with the ranking written into ai_score / ai_reason (kept when accepted). */
  items: TagEvent[];
}

/**
 * The queue by importance: per code, the proposals in the order of the chosen list (patterns.ts), the codes with
 * most proposals first; what has no ranking (AI proposals, codes still being ranked) last, by time.
 */
export function importanceGroups(proposals: TagEvent[], rankings: CodeRanking[], list: RankList): QueueGroup[] {
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const used = new Set<string>();
  const groups: QueueGroup[] = [];
  for (const r of rankings) {
    const items: TagEvent[] = [];
    for (const x of r[list]) {
      const p = byId.get(x.id);
      if (!p || used.has(p.id)) continue;
      used.add(p.id);
      items.push(rankedTag(p, x, list));
    }
    if (items.length) groups.push({ key: r.key, ranking: r, items });
  }
  groups.sort((a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key));
  const rest = proposals.filter((p) => !used.has(p.id)).sort((a, b) => a.start - b.start);
  if (rest.length) groups.push({ key: "", ranking: null, items: rest });
  return groups;
}

/**
 * The bulk actions of the queue at a threshold: only proposals with a score count, and imported ones (Sportscode)
 * are never thrown away in bulk (unranked they have no score; ranked, a low rank is not a reason to discard them).
 */
export function bulkTargets(list: TagEvent[], threshold: number): { reliable: TagEvent[]; doubtful: TagEvent[] } {
  const scored = list.filter((p) => p.ai_score != null);
  return {
    reliable: scored.filter((p) => p.ai_score! >= threshold),
    doubtful: scored.filter((p) => p.ai_score! < threshold && p.origin !== "import"),
  };
}
