/** Time ranges of tagged moments, to filter heat maps by phase of play. */
import type { TagEvent } from "../api/types";
import type { Codebook, Momento, Team } from "../analysis/codebook";
import { readEvent } from "../analysis/perspective";

export type Range = [number, number];

export interface PhaseFilter {
  momento: Momento | null;
  /** A single moment type (`Reading.rowKey`), or null for the whole phase. */
  rowKey: string | null;
}

export interface PhaseOption {
  rowKey: string;
  name: string;
  count: number;
}

function finished(ev: TagEvent, videoId: string): boolean {
  return ev.kind === "moment" && ev.video_id === videoId && ev.end > ev.start;
}

/** Moment types tagged in this video for a phase, read for the analysed team. */
export function phaseOptions(events: TagEvent[], videoId: string, team: Team, book: Codebook, momento: Momento): PhaseOption[] {
  const byKey = new Map<string, PhaseOption>();
  for (const ev of events) {
    if (!finished(ev, videoId)) continue;
    const r = readEvent(ev, team, book);
    if (r.momento !== momento) continue;
    const o = byKey.get(r.rowKey) ?? { rowKey: r.rowKey, name: r.name, count: 0 };
    o.count += 1;
    byKey.set(r.rowKey, o);
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count);
}

/** Sorted, merged time ranges matching the filter (null = the whole video). */
export function phaseRanges(events: TagEvent[], videoId: string, team: Team, book: Codebook, filter: PhaseFilter): Range[] | null {
  if (!filter.momento) return null;
  const out: Range[] = [];
  for (const ev of events) {
    if (!finished(ev, videoId)) continue;
    const r = readEvent(ev, team, book);
    if (r.momento === filter.momento && (!filter.rowKey || r.rowKey === filter.rowKey)) out.push([ev.start, ev.end]);
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged: Range[] = [];
  for (const [a, b] of out) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

export function rangesLength(ranges: Range[]): number {
  return ranges.reduce((s, [a, b]) => s + (b - a), 0);
}

/** Whether t falls in one of the sorted ranges. */
export function inRanges(ranges: Range[], t: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < ranges[mid][0]) hi = mid - 1;
    else if (t > ranges[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}
