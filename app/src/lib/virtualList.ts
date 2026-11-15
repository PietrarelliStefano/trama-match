/**
 * Window maths of a long list drawn only where it is seen: rows of known heights (they may differ),
 * a scroll position and the height of the view. Pure, so the list component only measures and draws.
 */

/** Where each row starts; one more entry than rows, the last being the height of the whole list. */
export function offsetsOf(heights: readonly number[]): number[] {
  const out = new Array<number>(heights.length + 1);
  out[0] = 0;
  for (let i = 0; i < heights.length; i++) out[i + 1] = out[i] + Math.max(0, heights[i]);
  return out;
}

/** The row under `y` (the last one past the end, 0 before the start; -1 with no rows). */
export function rowAt(offsets: readonly number[], y: number): number {
  const n = offsets.length - 1;
  if (n <= 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface ListWindow {
  /** First and last row to draw (inclusive); first > last when there is nothing to draw. */
  first: number;
  last: number;
  /** Empty room to leave above and below the drawn rows, so the scroll bar keeps its size. */
  before: number;
  after: number;
}

/** The rows to draw for a scroll position: those in view plus `overscan` rows on each side. */
export function windowOf(offsets: readonly number[], scrollTop: number, viewport: number, overscan = 6): ListWindow {
  const n = offsets.length - 1;
  if (n <= 0) return { first: 0, last: -1, before: 0, after: 0 };
  const total = offsets[n];
  const top = Math.min(Math.max(0, scrollTop), Math.max(0, total - viewport));
  const first = Math.max(0, rowAt(offsets, top) - overscan);
  const last = Math.min(n - 1, rowAt(offsets, top + Math.max(0, viewport)) + overscan);
  return { first, last, before: offsets[first], after: total - offsets[last + 1] };
}

/** The scroll position that brings a row fully into view moving as little as possible (unchanged if it already is). */
export function scrollToShow(offsets: readonly number[], index: number, scrollTop: number, viewport: number): number {
  if (index < 0 || index >= offsets.length - 1) return scrollTop;
  const top = offsets[index];
  const bottom = offsets[index + 1];
  if (top < scrollTop || bottom - top >= viewport) return top;
  if (bottom > scrollTop + viewport) return bottom - viewport;
  return scrollTop;
}
