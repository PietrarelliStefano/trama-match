import { describe, expect, it } from "vitest";
import { offsetsOf, rowAt, scrollToShow, windowOf } from "./virtualList";

describe("virtual list", () => {
  const even = offsetsOf(new Array(400).fill(32)); // 400 proposals, 32 px each

  it("adds up the heights", () => {
    expect(offsetsOf([])).toEqual([0]);
    expect(offsetsOf([30, 58, 32])).toEqual([0, 30, 88, 120]);
    expect(even[400]).toBe(12800);
  });

  it("finds the row under a position", () => {
    const o = offsetsOf([30, 58, 32]);
    expect(rowAt(o, 0)).toBe(0);
    expect(rowAt(o, 29)).toBe(0);
    expect(rowAt(o, 30)).toBe(1);
    expect(rowAt(o, 87)).toBe(1);
    expect(rowAt(o, 88)).toBe(2);
    expect(rowAt(o, 5000)).toBe(2);
    expect(rowAt(o, -5)).toBe(0);
    expect(rowAt(offsetsOf([]), 10)).toBe(-1);
  });

  it("draws only the rows in view plus the overscan", () => {
    const w = windowOf(even, 3200, 320, 5); // rows 100..110 in view
    expect(w).toEqual({ first: 95, last: 115, before: 95 * 32, after: (400 - 116) * 32 });
    expect(w.last - w.first + 1).toBeLessThan(30);
    // The spacers and the drawn rows always add up to the whole list.
    expect(w.before + (w.last - w.first + 1) * 32 + w.after).toBe(even[400]);
  });

  it("stays inside the list at the ends and with nothing to draw", () => {
    expect(windowOf(even, 0, 320, 5)).toMatchObject({ first: 0, before: 0 });
    expect(windowOf(even, 999999, 320, 5)).toMatchObject({ last: 399, after: 0 });
    expect(windowOf(even, -50, 320, 0).first).toBe(0);
    expect(windowOf(offsetsOf([]), 0, 320)).toEqual({ first: 0, last: -1, before: 0, after: 0 });
    // A list shorter than the view is drawn whole.
    expect(windowOf(offsetsOf([32, 32]), 0, 320)).toEqual({ first: 0, last: 1, before: 0, after: 0 });
  });

  it("works with rows of different heights", () => {
    const o = offsetsOf([58, 32, 32, 120, 32, 58, 32]);
    const w = windowOf(o, 130, 100, 0); // 130..230: rows 3 (122..242)
    expect(w).toEqual({ first: 3, last: 3, before: 122, after: 122 });
  });

  it("scrolls just enough to show a row", () => {
    expect(scrollToShow(even, 10, 0, 320)).toBe(32 * 11 - 320); // below: its bottom at the bottom of the view
    expect(scrollToShow(even, 2, 640, 320)).toBe(64); // above: its top at the top
    expect(scrollToShow(even, 22, 640, 320)).toBe(640); // in view: nothing moves
    expect(scrollToShow(even, 400, 640, 320)).toBe(640); // no such row
    expect(scrollToShow(offsetsOf([500, 32]), 0, 100, 320)).toBe(0); // taller than the view: from its top
  });
});
