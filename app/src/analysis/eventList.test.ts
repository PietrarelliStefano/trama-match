import { describe, expect, it } from "vitest";
import { stepSelection } from "./reviewList";

describe("stepSelection (↑ ↓ in Eventi)", () => {
  const ids = ["a", "b", "c"];
  it("moves to the previous and the next tag, never past the ends", () => {
    expect(stepSelection(ids, "b", 1)).toBe(2);
    expect(stepSelection(ids, "b", -1)).toBe(0);
    expect(stepSelection(ids, "c", 1)).toBe(2);
    expect(stepSelection(ids, "a", -1)).toBe(0);
  });
  it("starts from the first (↓) or the last (↑) when nothing listed is selected", () => {
    expect(stepSelection(ids, null, 1)).toBe(0);
    expect(stepSelection(ids, null, -1)).toBe(2);
    expect(stepSelection(ids, "filtered-away", 1)).toBe(0);
    expect(stepSelection([], "a", 1)).toBeNull();
  });
});
