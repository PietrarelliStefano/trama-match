import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { alphaAt, hitTest, stateKey, translate } from "./graphics";
import {
  activeAt, addGraphic, addItems, clipFromEvent, emptyDoc, insertFreeze, isStale, itemAt, layout, moveItem, removeGraphic,
  sourceTime, splitAt, totalLength, trimItem, updateItem, type ClipItem, type Graphic, type SequenceDoc,
} from "./model";
import { buildRequest, overlaySpans } from "./plan";

const tag = (id: string, start: number, end: number): TagEvent => ({
  id, video_id: "v1", kind: "event", moment: "", owner: "home", attack_phase: "", defense_phase: "", code: "tiro",
  at: start + 1, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
});

const graphic = (extra: Partial<Graphic> = {}): Graphic => ({
  id: "g1", type: "arrow", start: 1, duration: 2, fadeIn: 0, fadeOut: 0, color: "#ffd400", width: 6,
  points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.3 }], ...extra,
});

function seq(): SequenceDoc {
  return addItems(emptyDoc(), [clipFromEvent(tag("a", 10, 14), "A"), clipFromEvent(tag("b", 30, 36), "B")]);
}

describe("sequence layout", () => {
  it("places items back to back", () => {
    const placed = layout(seq());
    expect(placed.map((p) => [p.start, p.end])).toEqual([[0, 4], [4, 10]]);
    expect(totalLength(placed)).toBe(10);
  });

  it("overlaps items on a dissolve and slows clips down", () => {
    let doc = seq();
    doc = updateItem(doc, doc.items[1].id, { transition: "dissolve", transition_duration: 1 });
    doc = updateItem(doc, doc.items[0].id, { speed: 0.5 });
    const placed = layout(doc);
    expect(placed.map((p) => [p.start, p.end, p.overlapIn])).toEqual([[0, 8], [7, 13, 1]].map((x) => (x.length === 2 ? [...x, 0] : x)));
    expect(activeAt(placed, 7.5).map((p) => p.index)).toEqual([0, 1]);
    expect(itemAt(placed, 7.5)?.index).toBe(1);
    expect(sourceTime(placed[0], 2)).toBe(11);
  });
});

describe("editing", () => {
  it("moves items", () => {
    const doc = moveItem(seq(), 1, 0);
    expect(doc.items.map((i) => i.label)).toEqual(["B", "A"]);
  });

  it("trims inside the video and keeps a minimum length", () => {
    let doc = seq();
    const id = doc.items[0].id;
    doc = trimItem(doc, id, "start", -20, 100);
    expect((doc.items[0] as ClipItem).src_in).toBe(0);
    doc = trimItem(doc, id, "end", 200, 100);
    expect((doc.items[0] as ClipItem).src_out).toBe(100);
    doc = trimItem(doc, id, "start", 500, 100);
    expect((doc.items[0] as ClipItem).src_in).toBeCloseTo(99.8);
  });

  it("splits at the playhead and keeps graphics where they were", () => {
    let doc = seq();
    doc = addGraphic(doc, doc.items[1].id, graphic({ id: "early", start: 0.5 }));
    doc = addGraphic(doc, doc.items[1].id, graphic({ id: "late", start: 3 }));
    const { doc: split, second } = splitAt(doc, 6.5); // 2.5 s into B
    expect(split.items).toHaveLength(3);
    const [, b1, b2] = split.items as ClipItem[];
    expect([b1.src_in, b1.src_out, b2.src_in, b2.src_out]).toEqual([30, 32.5, 32.5, 36]);
    expect(b2.id).toBe(second);
    expect(b1.graphics.map((g) => g.id)).toEqual(["early"]);
    expect(b2.graphics.map((g) => [g.id, g.start])).toEqual([["late", 0.5]]);
  });

  it("inserts a freeze frame of the picture under the playhead", () => {
    const { doc, freeze } = insertFreeze(seq(), 6, 3);
    expect(doc.items.map((i) => i.kind)).toEqual(["clip", "clip", "freeze", "clip"]);
    const f = doc.items[2];
    expect(f.id).toBe(freeze);
    expect(f.kind === "freeze" && [f.at, f.duration]).toEqual([32, 3]);
    expect(totalLength(layout(doc))).toBe(13);
  });

  it("removes graphics", () => {
    let doc = seq();
    doc = addGraphic(doc, doc.items[0].id, graphic());
    expect(removeGraphic(doc, "g1").items[0].graphics).toEqual([]);
  });

  it("notices when the source tag changed", () => {
    const doc = seq();
    const events = new Map([["a", tag("a", 10, 14)], ["b", tag("b", 29, 36)]]);
    expect(doc.items.map((i) => isStale(i, events))).toEqual([false, true]);
  });
});

describe("graphics", () => {
  it("fades in and out", () => {
    const g = graphic({ fadeIn: 0.5, fadeOut: 0.5 });
    expect(alphaAt(g, 0.9)).toBe(0);
    expect(alphaAt(g, 1.25)).toBeCloseTo(0.5);
    expect(alphaAt(g, 2)).toBe(1);
    expect(alphaAt(g, 2.75)).toBeCloseTo(0.5);
    expect(alphaAt(g, 3.1)).toBe(0);
  });
  it("hit-tests and moves", () => {
    const g = graphic();
    expect(hitTest(g, { x: 0.3, y: 0.25 })).toBe(true);
    expect(hitTest(g, { x: 0.8, y: 0.8 })).toBe(false);
    expect(translate(g, 0.1, 0).points[0].x).toBeCloseTo(0.3);
  });
  it("timer changes key every second", () => {
    const t = graphic({ type: "timer", start: 0, duration: 3 });
    expect(stateKey(t, 0.2)).toBe(stateKey(t, 0.9));
    expect(stateKey(t, 0.2)).not.toBe(stateKey(t, 1.1));
  });
});

describe("render plan", () => {
  it("draws one layer for a static graphic and a few for fades", () => {
    expect(overlaySpans([graphic()], 4, 25)).toEqual([{ start: 1, end: 3, at: 1.02 }]);
    const faded = overlaySpans([graphic({ fadeIn: 0.2 })], 4, 25);
    expect(faded.length).toBe(6); // 5 fade frames + steady part
    expect(faded[faded.length - 1].end).toBe(3);
    expect(overlaySpans([], 4, 25)).toEqual([]);
  });

  it("builds the request with layers and no transitions for single clips", async () => {
    let doc = seq();
    doc = updateItem(doc, doc.items[1].id, { transition: "dissolve", transition_duration: 1 });
    doc = addGraphic(doc, doc.items[1].id, graphic());
    const output = { width: 1920, height: 1080, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: true };
    const drawn: number[] = [];
    const render = async (_: Graphic[], t: number) => {
      drawn.push(t);
      return "UE5H";
    };
    const seqReq = await buildRequest(doc.items, { name: "Montaggio", mode: "sequence", folder: "", output }, render);
    expect(seqReq.items.map((i) => [i.src_in, i.src_out, i.transition])).toEqual([[10, 14, "cut"], [30, 36, "dissolve"]]);
    expect(seqReq.items[1].overlays).toEqual([{ start: 1, end: 3, file: "i1_0.png" }]);
    expect(Object.keys(seqReq.files)).toEqual(["i1_0.png"]);
    const clips = await buildRequest(doc.items, { name: "x", mode: "clips", folder: "", output }, render);
    expect(clips.items[1].transition).toBe("cut");
    expect(drawn).toHaveLength(2);
  });
});
