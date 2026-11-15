import { describe, expect, it } from "vitest";
import { alphaAt, defaultFade, newTiming, settledAt } from "./graphics";
import { clickSelection, NO_SELECTION, selectedVisible } from "./binSelection";
import { addItems, cardIndex, insertFreeze, itemAt, layout, newCard, newTitleCard, playheadFor, type ClipItem, type Graphic, type SequenceDoc } from "./model";
import { History } from "./saving";
import { EDITOR_SHORTCUTS, RESERVED_KEYS, TOOLS, TOOL_KEYS, TOOL_NAMES, toolOfCode } from "./shortcuts";
import { barLabel } from "./SequenceTimeline";

const clip = (id: string, src_in: number, src_out: number, speed = 1): ClipItem => ({
  id, kind: "clip", video_id: "v", label: id, src_in, src_out, speed, transition: "cut", transition_duration: 0.5, graphics: [],
});
const doc = (...items: SequenceDoc["items"]): SequenceDoc => ({ version: 1, items });

describe("playhead after a freeze frame (U6)", () => {
  // Awkward times and speeds: the cut is rounded to the millisecond, so the freeze does not start exactly at the playhead.
  const cases: [number, number, number, number][] = [[12.3456, 40.1, 1, 7.7777], [3.3333, 20, 0.75, 4.1239], [0.1, 9.87654, 1.5, 2.0001], [5, 15, 1, 0.05], [5, 15, 1, 9.95]];
  it.each(cases)("clip %f–%f at %f×, playhead %f: lands inside the new freeze", (a, b, speed, t) => {
    const before = doc(clip("a", 1, 4.2), clip("b", a, b, speed), clip("c", 0, 3));
    const at = layout(before)[1].start + t;
    const res = insertFreeze(before, at, 3);
    expect(res.freeze).not.toBeNull();
    const placed = layout(res.doc);
    const where = playheadFor(placed, res.freeze!)!;
    expect(itemAt(placed, where)?.item.id).toBe(res.freeze);
    const p = placed.find((x) => x.item.id === res.freeze)!;
    expect(where - p.start).toBeGreaterThan(0.5);
    expect(p.end - where).toBeGreaterThan(1);
  });

  it("without moving, the playhead can be left on the clip before: this is what U6 saw", () => {
    const before = doc(clip("b", 12.3456, 40.1));
    const res = insertFreeze(before, 7.778, 3);
    const placed = layout(res.doc);
    expect(placed.find((p) => p.item.id === res.freeze)!.start).toBeGreaterThan(7.778);
    expect(itemAt(placed, 7.778)?.item.kind).toBe("clip");
  });

  it("a short freeze: never past its first third", () => {
    const res = insertFreeze(doc(clip("b", 0, 10)), 5, 1.2);
    const placed = layout(res.doc);
    const p = placed.find((x) => x.item.id === res.freeze)!;
    expect(playheadFor(placed, res.freeze!)! - p.start).toBeCloseTo(0.4);
  });
});

describe("a graphic drawn on a freeze frame (U6)", () => {
  const types: Graphic["type"][] = ["arrow", "disc", "text", "lens", "spotlight"];
  it.each(types)("%s lasts the whole freeze and is fully visible where it was drawn", (type) => {
    for (const local of [0.001, 1, 2.2, 2.99]) {
      const timing = newTiming("freeze", local, 3, defaultFade(type));
      expect(timing.start).toBe(0);
      expect(timing.duration).toBe(3);
      const g = { ...timing, id: "g", type, color: "#fff", width: 6, points: [] } as Graphic;
      expect(alphaAt(g, local)).toBeCloseTo(1, 2);
      expect(settledAt(g)).toBeLessThanOrEqual(local + 1e-6);
    }
  });

  it("on a clip it stays a few seconds around the playhead, as before", () => {
    const timing = newTiming("clip", 6, 20, 1);
    expect(timing).toEqual({ start: 5, duration: 5, fadeIn: 1, fadeOut: 1 });
  });

  it("times are whole milliseconds: nothing like 0.0004474391 reaches the inspector", () => {
    const timing = newTiming("freeze", 2.9995525609, 3, 1);
    expect(String(timing.fadeOut).length).toBeLessThanOrEqual(5);
  });
});

describe("where a new card goes and where the playhead lands (U7)", () => {
  const base = doc(clip("a", 0, 5), clip("b", 0, 5), clip("c", 0, 5));
  const title = () => newTitleCard({ team: "Roma", competition: "Serie A", matchDate: "2026-10-16", credits: "" });

  it("a title opens the montage, wherever the playhead is", () => {
    expect(cardIndex(base, "title", 12)).toBe(0);
    expect(cardIndex(doc(), "title", 0)).toBe(0);
  });
  it("a title goes before the selected item", () => {
    expect(cardIndex(base, "title", 1, "c")).toBe(2);
    expect(cardIndex(base, "title", 1, "gone")).toBe(0);
  });
  it("the other cards go before the item under the playhead, or at the end", () => {
    expect(cardIndex(base, "card", 7)).toBe(1);
    expect(cardIndex(base, "lineup", 15)).toBe(3);
  });
  it("after the card under the playhead: title, then line-up, then the clips", () => {
    const withTitle = addItems(base, [title()], 0);
    expect(cardIndex(withTitle, "lineup", 0.001)).toBe(1);
    expect(cardIndex(withTitle, "card", 2.5)).toBe(1);
  });
  it.each([0, 1, 2, 3])("the playhead lands on the card inserted at %i", (at) => {
    const card = at === 0 ? title() : newCard();
    const next = addItems(base, [card], at);
    const placed = layout(next);
    expect(itemAt(placed, playheadFor(placed, card.id)!)?.item.id).toBe(card.id);
  });
  it("past a dissolve, where only the card is on screen", () => {
    const card = { ...newCard(), transition: "dissolve" as const, transition_duration: 0.5 };
    const placed = layout(addItems(base, [card], 1));
    const t = playheadFor(placed, card.id)!;
    expect(t).toBeGreaterThan(placed[1].start + 0.5);
    expect(itemAt(placed, t)?.item.id).toBe(card.id);
  });
  it("an item that is not there", () => expect(playheadFor(layout(base), "nope")).toBeNull());
});

describe("tool shortcuts (U9)", () => {
  it("every tool has its own letter", () => {
    const keys = TOOLS.map((t) => TOOL_KEYS[t]);
    expect(new Set(keys).size).toBe(TOOLS.length);
    for (const k of keys) expect(k).toMatch(/^[A-Z]$/);
    expect(Object.keys(TOOL_KEYS).sort()).toEqual([...TOOLS].sort());
  });
  it("no letter is one the Editor or the player already uses", () => {
    for (const t of TOOLS) expect(RESERVED_KEYS).not.toContain(TOOL_KEYS[t]);
  });
  it("key codes find their tool", () => {
    expect(toolOfCode("KeyA")).toBe("arrow");
    expect(toolOfCode("KeyT")).toBe("text");
    for (const k of RESERVED_KEYS) expect(toolOfCode(`Key${k}`)).toBeNull();
    expect(toolOfCode("Space")).toBeNull();
    expect(toolOfCode("Digit1")).toBeNull();
  });
  it("the list for the shortcuts window has no key twice and names every tool", () => {
    const keys = EDITOR_SHORTCUTS.rows.map(([k]) => k);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of TOOLS) expect(EDITOR_SHORTCUTS.rows).toContainEqual([TOOL_KEYS[t], `Strumento ${TOOL_NAMES[t].full}`]);
  });
});

describe("selection in the Bin (U17)", () => {
  const rows = ["a", "b", "c", "d", "e", "f"];
  it("a click selects one row, again clears it", () => {
    const one = clickSelection(NO_SELECTION, rows, "b");
    expect([...one.ids]).toEqual(["b"]);
    expect(clickSelection(one, rows, "b").ids.size).toBe(0);
  });
  it("⇧-click selects the range from the last clicked row, in both directions", () => {
    const one = clickSelection(NO_SELECTION, rows, "b");
    const down = clickSelection(one, rows, "e", { shift: true });
    expect([...down.ids]).toEqual(["b", "c", "d", "e"]);
    // The anchor stays: a second ⇧-click changes the range instead of growing it.
    expect([...clickSelection(down, rows, "a", { shift: true }).ids]).toEqual(["a", "b"]);
  });
  it("⇧-click with nothing selected selects that row", () => {
    expect([...clickSelection(NO_SELECTION, rows, "c", { shift: true }).ids]).toEqual(["c"]);
  });
  it("⌘-click adds or takes away one row and moves the anchor", () => {
    let sel = clickSelection(NO_SELECTION, rows, "a");
    sel = clickSelection(sel, rows, "d", { toggle: true });
    expect([...sel.ids].sort()).toEqual(["a", "d"]);
    sel = clickSelection(sel, rows, "a", { toggle: true });
    expect([...sel.ids]).toEqual(["d"]);
    expect([...clickSelection(sel, rows, "f", { shift: true }).ids]).toEqual(["d", "e", "f"]);
  });
  it("the range is made of the rows on screen: a filter in between leaves the hidden ones out", () => {
    const one = clickSelection(NO_SELECTION, rows, "a");
    const filtered = ["a", "c", "e"];
    expect([...clickSelection(one, filtered, "e", { shift: true }).ids]).toEqual(["a", "c", "e"]);
    // The anchor filtered away: the range starts from the clicked row.
    expect([...clickSelection({ ids: new Set(["b"]), anchor: "b" }, filtered, "e", { shift: true }).ids]).toEqual(["e"]);
  });
  it("what is added follows the order of the list", () => {
    const sel = { ids: new Set(["e", "a", "zz"]), anchor: "e" };
    expect(selectedVisible(sel, rows, (r) => r)).toEqual(["a", "e"]);
  });
});

describe("names of the undo steps (U17)", () => {
  it("undo and redo say what they take back and bring back", () => {
    const h = new History<number>();
    h.record(0, undefined, 0, "Fermo immagine");
    h.record(1, undefined, 10, "Disegna freccia");
    expect(h.undoLabel).toBe("Disegna freccia");
    expect(h.redoLabel).toBe("");
    expect(h.undo(2)).toBe(1);
    expect(h.undoLabel).toBe("Fermo immagine");
    expect(h.redoLabel).toBe("Disegna freccia");
    expect(h.redo(1)).toBe(2);
    expect(h.undoLabel).toBe("Disegna freccia");
  });
  it("a coalesced change keeps the name of its first step; a new change forgets what could be redone", () => {
    const h = new History<number>();
    h.record(0, "g:1:width", 0, "Spessore");
    h.record(1, "g:1:width", 100, "Spessore");
    expect(h.past).toEqual([0]);
    h.undo(2);
    h.record(0, undefined, 5000);
    expect(h.redoLabel).toBe("");
    expect(h.undoLabel).toBe("");
  });
  it("labels stay in step with the limit", () => {
    const h = new History<number>(2);
    ["a", "b", "c"].forEach((label, i) => h.record(i, undefined, i * 5000, label));
    expect(h.past).toEqual([1, 2]);
    h.undo(3);
    expect(h.undoLabel).toBe("b");
  });
});

describe("bars of the graphics in the timeline (U17)", () => {
  const g = (patch: Partial<Graphic>): Graphic => ({ id: "g", type: "arrow", start: 0, duration: 1, fadeIn: 0, fadeOut: 0, color: "#fff", width: 6, points: [], ...patch });
  it("kind, and words when there are any", () => {
    expect(barLabel(g({}))).toBe("Freccia");
    expect(barLabel(g({ type: "text", text: "  Linea\nalta " }))).toBe("Testo · Linea alta");
    expect(barLabel(g({ type: "rect", label: "2 contro 1" }))).toBe("Rettangolo · 2 contro 1");
    expect(barLabel(g({ type: "circle", group: "x" }))).toBe("Pallino");
    expect(barLabel(g({ type: "zone", group: "x", fillOnly: true }))).toBe("Area");
  });
});
