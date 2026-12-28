import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { addGraphic, addItems, clipFromEvent, emptyDoc, insertFreeze, layout, type Graphic } from "./model";
import { buildRequest } from "./plan";
import { freezeHere, stillHint, stillName } from "./still";

const tag = (id: string, start: number, end: number): TagEvent => ({
  id, video_id: "v1", kind: "event", moment: "", owner: "home", attack_phase: "", defense_phase: "", code: "tiro",
  at: start + 1, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
});

const output = { width: 320, height: 180, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: false };

/** Two clips of 4 and 6 s, with a 3 s freeze at 2 s of the first: clip 0–2, freeze 2–5, clip 5–7, clip 7–13. */
function montage() {
  const doc = addItems(emptyDoc(), [clipFromEvent(tag("a", 10, 14), "A"), clipFromEvent(tag("b", 30, 36), "B")]);
  const { doc: withFreeze, freeze } = insertFreeze(doc, 2);
  return { doc: withFreeze, freeze: freeze! };
}

describe("freeze frame as a picture (F10a)", () => {
  it("is on only with the playhead on a freeze, or one selected", () => {
    const { doc, freeze } = montage();
    const placed = layout(doc);
    expect(freezeHere(placed, 1, null)).toBeNull();
    expect(freezeHere(placed, 6, null)).toBeNull();
    const here = freezeHere(placed, 3.5, null)!;
    expect(here.item.id).toBe(freeze);
    expect(here.local).toBeCloseTo(1.5);
    expect(here.number).toBe(1);
    // On a clip with the freeze selected: the freeze, in its middle.
    expect(freezeHere(placed, 6, freeze)?.local).toBeCloseTo(1.5);
    expect(freezeHere(placed, 6, doc.items[0].id)).toBeNull();
    expect(stillHint(null)).toBe("Fai prima un fermo immagine (F)");
    expect(stillHint(here)).toBe("");
  });

  it("is named after the montage and the freeze's number", () => {
    expect(stillName("Pressing alto", 2)).toBe("Pressing alto – fermo 2");
    expect(stillName(" ", 1)).toBe("Montaggio – fermo 1");
  });

  it("asks the engine for one frame, with the graphics as at the playhead", async () => {
    const { doc, freeze } = montage();
    // Fades in over the first second of the freeze: at the start it is not there yet.
    const arrow: Graphic = { id: "g", type: "arrow", start: 0, duration: 3, fadeIn: 1, fadeOut: 0.4, color: "#ffd400", width: 6,
      points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.3 }] };
    const withArrow = addGraphic(doc, freeze, arrow);
    const item = withArrow.items.find((it) => it.id === freeze)!;
    const drawnAt: number[] = [];
    const req = await buildRequest([item], { name: "M – fermo 1", mode: "still", folder: "/x", output, stillAt: 1.5 },
      async (_, local) => { drawnAt.push(local); return "AA"; });
    expect(req.mode).toBe("still");
    expect(req.items).toHaveLength(1);
    expect(req.items[0].kind).toBe("freeze");
    expect(req.items[0].duration).toBeCloseTo(1 / 25);
    expect(req.items[0].overlays).toEqual([{ start: 0, end: 0.04, file: "i0_0.png" }]);
    expect(drawnAt).toEqual([1.5]);
    // Before the arrow appears there is nothing to draw.
    const early = await buildRequest([{ ...item, graphics: [{ ...arrow, start: 2 }] }], { name: "x", mode: "still", folder: "/x", output, stillAt: 1 }, async () => "AA");
    expect(early.items[0].overlays).toEqual([]);
  });

  it("keeps one frame of a magnifier, as frame 0", async () => {
    const { doc, freeze } = montage();
    const lens: Graphic = { id: "m", type: "lens", start: 0, duration: 3, fadeIn: 0, fadeOut: 0, color: "#ffd400", width: 6, radius: 0.1, zoom: 2,
      points: [{ x: 0.3, y: 0.4 }, { x: 0.6, y: 0.2 }] };
    const item = addGraphic(doc, freeze, lens).items.find((it) => it.id === freeze)!;
    const req = await buildRequest([item], { name: "x", mode: "still", folder: "/x", output, stillAt: 1 }, async () => "AA");
    expect(req.items[0].lenses).toHaveLength(1);
    expect(req.items[0].lenses[0].frames).toHaveLength(1);
    expect(req.items[0].lenses[0].frames[0][0]).toBe(0);
  });

  it("cuts a vertical montage with one window", async () => {
    const { doc, freeze } = montage();
    const item = doc.items.find((it) => it.id === freeze)!;
    const req = await buildRequest([item], { name: "x", mode: "still", folder: "/x", output, format: "9:16", stillAt: 1 }, async () => "AA");
    expect(req.items[0].crop).toHaveLength(1);
    expect(req.output.crop_height).toBeGreaterThan(0);
  });
});
