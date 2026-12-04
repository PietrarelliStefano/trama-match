import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { apply, groundView, invert, type Mat } from "./ground";
import { defaults, drawGraphic, canGoUnder, glassInWindow, LENS_MARGIN, lensAt, basePoint, reshapePoints, sizeOf, withSize, timingAt, alphaAt, darkens, flashColor, hitTest, inLayer, interpolate, pointsAt, rebase, resize, sceneOf, settledAt, stateKey, trackHandles, translate } from "./graphics";
import {
  activeAt, applyTheme, bannerInfos, newTitleCard, seasonOf, setBanner, titleLabel, normalizeDoc, addGraphic, addGraphics, addItems, bendArrow, clipFromEvent, clipFromVideo, connectMarkers, emptyDoc, findGraphic, itemLength, mergeTrack, moveGraphic, newCard, patchGraphic, removeWithGroup, setDuration, setGroupFill, setKeyframe, straightenArrow, trackClock, insertFreeze, isStale, itemAt, layout, moveItem, removeGraphic,
  sourceTime, splitAt, totalLength, trimItem, updateItem, setFormat, type CardItem, type ClipItem, type Graphic, type SequenceDoc,
} from "./model";
import { updateGraphics } from "./model";
import { buildRequest, overlaySpans } from "./plan";
import { clampCenter, windowWidth } from "./crop";
import { darkFrom, dominantColor, lookFrom, luminance, studioLook, visibleAccent } from "./theme";
import { boxesAt, markPlayer, steadyMask, tracksAt, type Box, type BoxSample } from "./playerMask";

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
    const render = async (_: unknown, t: number) => {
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

describe("graphics that follow players", () => {
  const marker = (id: string, x: number, extra: Partial<Graphic> = {}): Graphic =>
    graphic({ id, type: "circle", points: [{ x, y: 0.5 }, { x: x + 0.03, y: 0.52 }], group: "g", ...extra });
  const line = graphic({ id: "l", type: "line", points: [{ x: 0.1, y: 0.5 }, { x: 0.5, y: 0.5 }], anchors: ["a", "b"], group: "g" });

  it("interpolates between keyframes and holds at the ends", () => {
    const keys = [{ t: 1, x: 0, y: 0 }, { t: 2, x: 1, y: 2 }];
    expect(interpolate(keys, 0)).toEqual({ x: 0, y: 0 });
    expect(interpolate(keys, 1.5)).toEqual({ x: 0.5, y: 1 });
    expect(interpolate(keys, 9)).toEqual({ x: 1, y: 2 });
  });

  it("moves a marker as a block, keeping its size", () => {
    const m = marker("a", 0.1, { tracks: { "0": [{ t: 0, x: 0.1, y: 0.5 }, { t: 2, x: 0.3, y: 0.6 }] } });
    const [c, e] = pointsAt(m, sceneOf([m], 1));
    expect(c.x).toBeCloseTo(0.2);
    expect(e.x - c.x).toBeCloseTo(0.03);
    expect(trackHandles(m, sceneOf([m], 0))).toHaveLength(1);
  });

  it("keeps lines attached to the markers they connect", () => {
    const a = marker("a", 0.1, { tracks: { "0": [{ t: 0, x: 0.2, y: 0.3 }] } });
    const pts = pointsAt(line, sceneOf([a, marker("b", 0.5), line], 1));
    expect(pts[0].x).toBeCloseTo(0.2);
    expect(pts[0].y).toBeCloseTo(0.3);
    expect(pts[1]).toEqual({ x: 0.5, y: 0.5 });
    expect(trackHandles(line, sceneOf([a, line], 1))).toHaveLength(0);
  });

  it("writes tracks in video time, so trimming a clip does not move them off the player", () => {
    const clip = { ...clipFromEvent(tag("a", 10, 14), "A"), speed: 0.5 } as ClipItem;
    expect(trackClock(clip, 2)).toBe(11);
    expect(trackClock({ ...clip, src_in: 10.5 }, 1)).toBe(11);
  });

  it("merges automatic tracks with what was refined by hand outside their span", () => {
    let g = setKeyframe(graphic(), 0, 1, { x: 0, y: 0 });
    g = setKeyframe(g, 0, 5, { x: 1, y: 1 });
    g = setKeyframe(g, 0, 1.005, { x: 0.5, y: 0.5 });
    expect(g.tracks!["0"]).toHaveLength(2);
    g = mergeTrack(g, 0, [{ t: 2, x: 0, y: 0 }, { t: 6, x: 0, y: 0 }]);
    expect(g.tracks!["0"].map((k) => k.t)).toEqual([1.005, 2, 6]);
  });

  it("draws a new layer only when the picture changes", () => {
    const still = marker("a", 0.1, { start: 0, duration: 2 });
    expect(overlaySpans([still], 2, 25)).toHaveLength(1);
    const moving = { ...still, tracks: { "0": [{ t: 0, x: 0, y: 0 }, { t: 2, x: 1, y: 1 }] } };
    expect(overlaySpans([moving], 2, 25).length).toBeGreaterThan(40);
    expect(overlaySpans([{ ...still, ring: true, glow: "white" }], 2, 25).length).toBeGreaterThan(40);
    expect(overlaySpans([], 2, 25, undefined, "cartello|")).toHaveLength(1);
  });
});

describe("linked markers", () => {
  const build = () => {
    const a = graphic({ id: "a", type: "circle", start: 0, duration: 3, points: [{ x: 0.1, y: 0.5 }, { x: 0.13, y: 0.52 }], group: "g" });
    const b = { ...a, id: "b", points: [{ x: 0.4, y: 0.5 }, { x: 0.43, y: 0.52 }] };
    const c = { ...a, id: "c", points: [{ x: 0.7, y: 0.5 }, { x: 0.73, y: 0.52 }] };
    const l = graphic({ id: "l", type: "line", start: 0.5, duration: 2.5, points: [a.points[0], b.points[0]], anchors: ["a", "b"], group: "g" });
    const doc = seq();
    return addGraphics(doc, doc.items[0].id, [l, a, b, c]);
  };

  it("change together: colour for all, style for the same kind, times by the same shift", () => {
    const doc = patchGraphic(build(), "a", { color: "#ffffff", ring: true, start: 1 });
    const get = (id: string) => findGraphic(doc, id)!.graphic;
    expect(get("l").color).toBe("#ffffff");
    expect(get("b").ring).toBe(true);
    expect(get("l").ring).toBeUndefined();
    expect(get("l").start).toBeCloseTo(1.5);
    expect(get("b").start).toBeCloseTo(1);
  });

  it("move and go away together", () => {
    const moved = moveGraphic(build(), "c", 0.1, 0);
    expect(findGraphic(moved, "a")!.graphic.points[0].x).toBeCloseTo(0.2);
    expect(removeWithGroup(build(), "l").items[0].graphics).toHaveLength(0);
  });

  it("can be connected by hand and given an area", () => {
    let doc = connectMarkers(build(), "c", "a");
    expect(doc.items[0].graphics[0].anchors).toEqual(["c", "a"]);
    doc = setGroupFill(doc, "g", true);
    const area = doc.items[0].graphics[0];
    expect(area.fillOnly && area.anchors).toEqual(["a", "b", "c"]);
    expect(setGroupFill(doc, "g", false).items[0].graphics.some((g) => g.fillOnly)).toBe(false);
  });

  it("closes the shape when the area is coloured, and opens it again without it", () => {
    const lines = (d: SequenceDoc) => d.items[0].graphics.filter((g) => g.type === "line");
    const open = build();
    const filled = setGroupFill(open, "g", true);
    expect(lines(filled)).toHaveLength(lines(open).length + 1);
    const closing = lines(filled).find((g) => g.closes)!;
    expect(closing.anchors).toEqual(["c", "a"]);
    expect(lines(setGroupFill(filled, "g", false))).toHaveLength(lines(open).length);
    // Not twice, nor over a line drawn by hand.
    const byHand = connectMarkers(open, "c", "a");
    expect(lines(setGroupFill(byHand, "g", true))).toHaveLength(lines(byHand).length);
    expect(lines(setGroupFill(setGroupFill(byHand, "g", true), "g", false))).toHaveLength(lines(byHand).length);
  });

  it("change size one by one or all together, as one step", () => {
    const doc = updateGraphics(build(), [["a", { width: 20 }], ["b", { width: 20 }]]);
    expect(findGraphic(doc, "a")!.graphic.width).toBe(20);
    expect(findGraphic(doc, "b")!.graphic.width).toBe(20);
    expect(findGraphic(doc, "c")!.graphic.width).toBe(6);
  });

  it("share ring thickness among markers, not with lines", () => {
    const doc = patchGraphic(build(), "a", { band: 0.5 });
    expect(findGraphic(doc, "c")!.graphic.band).toBe(0.5);
    expect(findGraphic(doc, "l")!.graphic.band).toBeUndefined();
  });
});

describe("sizes of shapes", () => {
  const ellipse = graphic({ type: "circle", points: [{ x: 0.5, y: 0.5 }, { x: 0.4, y: 0.6 }] });
  const box = graphic({ type: "rect", points: [{ x: 0.6, y: 0.2 }, { x: 0.8, y: 0.4 }] });

  it("set width and depth around the same centre", () => {
    expect(sizeOf(ellipse)!.w).toBeCloseTo(0.2);
    const wider = withSize(ellipse, 0.4, 0.2);
    expect(wider.points[0]).toEqual({ x: 0.5, y: 0.5 });
    expect(sizeOf(wider)!.w).toBeCloseTo(0.4);
    expect(sizeOf(wider)!.h).toBeCloseTo(0.2);
    const flat = withSize(box, 0.1, 0.05);
    expect((flat.points[0].x + flat.points[1].x) / 2).toBeCloseTo(0.7);
    expect(sizeOf(flat)!.h).toBeCloseTo(0.05);
    expect(sizeOf(graphic())).toBeNull();
  });

  it("can be reshaped while following a player, without moving the centre off him", () => {
    const tracks = { "0": [{ t: 0, x: 0.8, y: 0.6 }] };
    const tracked = { ...ellipse, tracks };
    expect(reshapePoints(tracked)).toEqual([1]);
    expect(reshapePoints(ellipse)).toEqual([0, 1]);
    expect(reshapePoints(graphic({ tracks }))).toEqual([]);
    const scene = sceneOf([tracked], 1);
    // Dragged 0.05 from the player's centre on screen: the same offset from the shape's own centre.
    const at = basePoint(tracked, { x: 0.85, y: 0.65 }, scene);
    expect(at.x).toBeCloseTo(0.55);
    expect(at.y).toBeCloseTo(0.55);
    expect(basePoint(ellipse, { x: 0.3, y: 0.3 }, sceneOf([ellipse], 1))).toEqual({ x: 0.3, y: 0.3 });
  });
});

describe("marks on the picture", () => {
  it("are picked on the mark, not on their bounding box", () => {
    const arrow = graphic({ points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] });
    expect(hitTest(arrow, { x: 0.5, y: 0.5 })).toBe(true);
    expect(hitTest(arrow, { x: 0.8, y: 0.2 })).toBe(false);
    const rotated = graphic({ type: "rect", fill: 0.3, rotation: Math.PI / 2, points: [{ x: 0.4, y: 0.45 }, { x: 0.6, y: 0.55 }] });
    expect(hitTest(rotated, { x: 0.5, y: 0.5 })).toBe(true);
    expect(hitTest(rotated, { x: 0.59, y: 0.5 })).toBe(false);
  });

  it("bend and straighten keeping what is tracked on the tip", () => {
    const arrow = graphic({ tracks: { "1": [{ t: 0, x: 1, y: 1 }] } });
    const curve = bendArrow(arrow, { x: 0.3, y: 0.1 });
    expect(curve.type).toBe("curve");
    expect(curve.points).toHaveLength(3);
    expect(curve.tracks!["2"]).toBeDefined();
    const back = straightenArrow(curve);
    expect(back.points).toHaveLength(2);
    expect(back.tracks!["1"]).toBeDefined();
  });

  it("enter from white when flashing", () => {
    expect(flashColor("#ff0000", 0)).toBe("#ffffff");
    expect(flashColor("#ff0000", 1)).toBe("#ff0000");
  });

  it("are shown at rest after being drawn", () => {
    expect(settledAt(graphic({ start: 1, duration: 4, fadeIn: 1, fadeOut: 1 }))).toBe(2);
    expect(settledAt(graphic({ start: 1, duration: 2, fadeIn: 1.6, fadeOut: 1.6 }))).toBe(2);
  });

  it("resize around their centre", () => {
    const m = graphic({ type: "circle", points: [{ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.6 }] });
    expect(resize(m, 2).points[1].x).toBeCloseTo(0.7);
  });
});

describe("graphics under the players", () => {
  it("goes in its own layer of the export, with the spotlight's darkness in the other", async () => {
    const doc = seq();
    const item = { ...doc.items[0], graphics: [
      graphic({ id: "u", under: true, start: 0, duration: 1 }),
      graphic({ id: "o", start: 0, duration: 1 }),
      graphic({ id: "s", type: "spotlight", under: true, cone: true, start: 0, duration: 1, points: [{ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.55 }] }),
    ] };
    const asked: (string | undefined)[] = [];
    const req = await buildRequest([item], { name: "x", mode: "sequence", folder: "/x", output: { width: 320, height: 180, fps: 25, codec: "h264", quality: "alta", audio: true } },
      async (_, __, layer) => { asked.push(layer); return "AA"; });
    expect(req.items[0].under.length).toBeGreaterThan(0);
    expect(req.items[0].overlays.length).toBeGreaterThan(0);
    expect(asked).toContain("under");
    expect(asked).toContain("over");
    expect(req.items[0].under[0].file).not.toEqual(req.items[0].overlays[0].file);
  });

  it("moves boxes between samples and adds those seen in only one", () => {
    const samples = [
      { t: 1, cut: false, boxes: [[1, 0, 0, 0.1, 0.1], [2, 0.5, 0.5, 0.6, 0.6]] },
      { t: 2, cut: false, boxes: [[1, 0.2, 0, 0.3, 0.1], [3, 0.8, 0.8, 0.9, 0.9]] },
    ] as BoxSample[];
    const at = boxesAt(samples, 1.5);
    expect(at).toHaveLength(3);
    expect(at[0][0]).toBeCloseTo(0.1);
    expect(boxesAt(samples, 0)).toHaveLength(2);
    expect(boxesAt([{ ...samples[0] }, { ...samples[1], t: 5 }], 1.2)[0][0]).toBe(0);
    expect(boxesAt([{ ...samples[0] }, { ...samples[1], cut: true }], 1.8)[0][0]).toBeCloseTo(0.2);
  });

  it("cuts out what differs from the pitch around the player, whatever its colour", () => {
    const [w, h] = [20, 20];
    const frame = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) frame.set([70, 120, 50, 255], i * 4);
    const paint = (x: number, y: number, c: number[]) => frame.set([...c, 255], (y * w + x) * 4);
    paint(10, 8, [230, 240, 120]); // yellow shirt, greener than red
    paint(10, 10, [30, 80, 40]); // dark green shirt
    paint(10, 12, [75, 125, 55]); // pitch, slightly different
    const out = new Uint8ClampedArray(w * h * 4);
    markPlayer(frame, out, w, h, [6, 5, 14, 15]);
    const at = (x: number, y: number) => out[(y * w + x) * 4 + 3];
    expect(at(10, 8)).toBe(255);
    expect(at(10, 10)).toBe(255);
    expect(at(10, 12)).toBe(0);
    expect(at(1, 1)).toBe(0);
  });
});

describe("graphics on the ground", () => {
  // A camera: metres → frame, with things further up the picture smaller.
  const cam = (shift = 0): Mat => [0.008, 0.002, 0.1 + shift, 0, 0.012, 0.2, 0, 0.004, 1];
  const view = groundView([{ t: 0, G: cam() }, { t: 1, G: cam(0.1) }, { t: 2, G: null }, { t: 9, G: cam() }]);
  const onPitch = (g: Graphic, time: number) => pointsAt(g, sceneOf([g], time, view, time));

  it("inverts and applies the projection", () => {
    const p = { x: 30, y: 20 };
    const q = apply(invert(cam()), apply(cam(), p));
    expect(q.x).toBeCloseTo(30);
    expect(q.y).toBeCloseTo(20);
  });

  it("interpolates the camera and refuses where the picture has no calibration", () => {
    expect(view(0.5)![2]).toBeCloseTo(0.15);
    expect(view(1.9)).toBeNull();
    expect(view(5)).toBeNull();
    expect(groundView([])(1)).toBeNull();
  });

  it("stays on the same spot of the pitch when the camera moves", () => {
    const m = { x: 40, y: 30 };
    const start = apply(cam(), m);
    const g = graphic({ type: "arrow", ground: 0, points: [start, start] });
    const [at] = onPitch(g, 1);
    const expected = apply(cam(0.1), m);
    expect(at.x).toBeCloseTo(expected.x);
    expect(at.y).toBeCloseTo(expected.y);
    expect(onPitch({ ...g, ground: undefined }, 1)[0].x).toBeCloseTo(start.x);
  });

  it("stays where it was drawn when the picture has no calibration", () => {
    const p = { x: 0.4, y: 0.5 };
    const g = graphic({ type: "arrow", ground: 0, points: [p, p] });
    expect(onPitch(g, 5)[0]).toEqual(p);
  });

  it("is edited in the picture on screen without moving", () => {
    const p = { x: 0.4, y: 0.5 };
    const g = graphic({ type: "arrow", ground: 0, points: [p, p] });
    const scene = sceneOf([g], 1, view, 1);
    const moved = rebase(g, scene);
    expect(moved.ground).toBe(1);
    expect(moved.points[0].x).toBeCloseTo(onPitch(g, 1)[0].x);
    expect(onPitch(moved, 1)[0].x).toBeCloseTo(moved.points[0].x);
  });

  it("a tracked marker follows its player and keeps its size in metres", () => {
    const [c, e] = [apply(cam(), { x: 40, y: 30 }), apply(cam(), { x: 42, y: 30 })];
    const pos = apply(cam(0.1), { x: 50, y: 30 });
    const g = graphic({ type: "circle", ground: 0, points: [c, e], tracks: { "0": [{ t: 1, ...pos }] } });
    const scene = sceneOf([g], 1, view, 1);
    const [cNow, eNow] = pointsAt(g, scene);
    expect(cNow.x).toBeCloseTo(pos.x);
    const back = invert(cam(0.1));
    const [a, b] = [apply(back, cNow), apply(back, eNow)];
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(2);
  });

  it("makes a new layer as the camera moves, and is picked on its true shape", () => {
    const c = apply(cam(), { x: 40, y: 30 });
    const e = apply(cam(), { x: 42, y: 31 });
    const g = graphic({ type: "circle", start: 0, duration: 1, ground: 0, fill: 0.3, points: [c, e] });
    expect(overlaySpans([g], 1, 25, (t) => t, "", [g], view).length).toBeGreaterThan(10);
    expect(overlaySpans([g], 1, 25).length).toBe(1);
    const scene = sceneOf([g], 0, view, 0);
    expect(hitTest(g, c, 0.002, scene)).toBe(true);
    expect(hitTest(g, { x: c.x + 0.2, y: c.y }, 0.002, scene)).toBe(false);
  });

  it("makes a graphic fully visible on the frame it is made on, without moving from there", () => {
    const seen = (local: number, length: number, fade: number, after: number) => {
      const t = timingAt(local, length, fade, after);
      return { ...t, alpha: alphaAt(graphic(t), local), settled: settledAt(graphic(t)) };
    };
    expect(seen(5, 20, 0.9, 4)).toMatchObject({ start: 4.1, fadeIn: 0.9, alpha: 1 });
    expect(seen(5, 20, 0.9, 4).settled).toBeCloseTo(5);
    // At the start of the item there is no time to fade in.
    expect(seen(0, 20, 0.9, 4)).toMatchObject({ start: 0, fadeIn: 0, duration: 4, alpha: 1 });
    expect(seen(0.3, 20, 0.9, 4)).toMatchObject({ start: 0, alpha: 1 });
    // At its end there is no time to stay or fade out, and it still shows.
    expect(seen(20, 20, 0.9, 4).alpha).toBe(1);
    expect(seen(19.8, 20, 0.5, 4).alpha).toBe(1);
    expect(seen(0, 8, 0, Infinity).duration).toBe(8);
  });

  it("has a spotlight whose edge is a band of the base, from none to thick", () => {
    const fills: string[] = [];
    const strokes: number[] = [];
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get: (t, k) => {
        if (k === "fill") return (rule?: string) => fills.push(rule ?? "");
        if (k === "stroke") return () => strokes.push(1);
        if (k === "createRadialGradient" || k === "createLinearGradient") return () => ({ addColorStop: () => undefined });
        return k in t ? t[k] : () => undefined;
      },
      set: (t, k, v) => { t[k] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    const base = graphic({ type: "spotlight", start: 0, duration: 1, cone: false, darken: false, points: [{ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.55 }] });
    const count = (g: Graphic) => {
      fills.length = strokes.length = 0;
      drawGraphic(ctx, g, 0.5, 320, 180);
      return { bands: fills.filter((f) => f === "evenodd").length, lines: strokes.length };
    };
    expect(defaults("spotlight").band).toBeGreaterThan(0);
    expect(count({ ...base, band: 0.3 })).toEqual({ bands: 1, lines: 0 });
    expect(count({ ...base, band: 0 })).toEqual({ bands: 0, lines: 0 });
    expect(count({ ...base, band: undefined })).toEqual({ bands: 0, lines: 1 });
  });

  it("has a spotlight that only darkens on request; old ones without a cone keep doing it", () => {
    expect(darkens(graphic({ type: "spotlight", cone: true, darken: false }))).toBe(false);
    expect(darkens(graphic({ type: "spotlight", cone: true }))).toBe(false);
    expect(darkens(graphic({ type: "spotlight" }))).toBe(true);
    expect(darkens(graphic({ type: "spotlight", cone: true, darken: true }))).toBe(true);
    const under = graphic({ type: "spotlight", under: true, cone: true, darken: false });
    expect(inLayer(under, "under")).toBe(true);
    // The shaft of light stays in front of the players: cut around them it would show every error of the mask.
    expect(inLayer(under, "over")).toBe(true);
    expect(inLayer({ ...under, cone: false }, "over")).toBe(false);
    expect(inLayer({ ...under, cone: false, darken: true }, "over")).toBe(true);
    expect(inLayer(graphic({ type: "circle", under: true, beam: true }), "over")).toBe(true);
    expect(inLayer(graphic({ type: "circle", under: true }), "over")).toBe(false);
  });
});

describe("the player mask from frame to frame", () => {
  const [w, h] = [40, 40];
  const alpha = (points: [number, number, number][]) => {
    const a = new Uint8ClampedArray(w * h * 4);
    for (const [x, y, v] of points) a[(y * w + x) * 4 + 3] = v;
    return a;
  };
  const at = (a: Uint8ClampedArray, x: number, y: number) => a[(y * w + x) * 4 + 3];
  const box = (x: number): Box => [x / w, 0.25, (x + 10) / w, 0.75];

  it("shows at once what becomes player, and lets go slowly of what stops being so", () => {
    const [now, then] = [alpha([[15, 20, 255]]), alpha([[18, 20, 255]])];
    const to = now.slice();
    steadyMask(now, then, to, w, h, new Map([[1, box(10)]]), new Map([[1, box(10)]]));
    expect(at(to, 15, 20)).toBe(204);
    expect(at(to, 18, 20)).toBe(191);
  });

  it("moves with the player, so that a still body does not smear", () => {
    const [now, then] = [alpha([[17, 20, 255]]), alpha([[13, 20, 255]])];
    const to = now.slice();
    steadyMask(now, then, to, w, h, new Map([[1, box(14)]]), new Map([[1, box(10)]]));
    expect(at(to, 17, 20)).toBe(255);
    expect(at(to, 13, 20)).toBe(0);
  });

  it("leaves alone who was not there before, and who jumped too far to be the same", () => {
    const [now, then] = [alpha([]), alpha([[15, 20, 255]])];
    const to = now.slice();
    steadyMask(now, then, to, w, h, new Map([[2, box(10)]]), new Map([[1, box(10)]]));
    expect(at(to, 15, 20)).toBe(0);
    steadyMask(now, then, to, w, h, new Map([[1, box(28)]]), new Map([[1, box(10)]]));
    expect(to.every((v) => v === 0)).toBe(true);
  });

  it("gives the same boxes by track as without", () => {
    const samples: BoxSample[] = [
      { t: 0, cut: false, boxes: [[1, 0, 0, 0.2, 0.2], [2, 0.5, 0.5, 0.6, 0.6]] },
      { t: 1, cut: false, boxes: [[1, 0.2, 0, 0.4, 0.2], [3, 0.7, 0.7, 0.8, 0.8]] },
    ];
    const tracks = tracksAt(samples, 0.5);
    expect(tracks.get(1)![0]).toBeCloseTo(0.1);
    expect([...tracks.keys()]).toEqual([1, 2, 3]);
    expect(boxesAt(samples, 0.5)).toEqual([...tracks.values()]);
  });
});

describe("pitch lines in the player mask", () => {
  const [w, h] = [1280, 720];
  const scene = () => {
    const frame = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) frame.set([70, 120, 50, 255], i * 4);
    const paint = (x0: number, y0: number, x1: number, y1: number, c: number[]) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) frame.set([...c, 255], (y * w + x) * 4);
    };
    paint(638, 0, 642, h, [235, 240, 235]); // a white line, top to bottom
    paint(625, 330, 650, 400, [230, 240, 120]); // a yellow shirt over it
    paint(637, 366, 643, 372, [240, 240, 240]); // something white on the player, right on the line
    return frame;
  };
  const line: [number, number][] = Array.from({ length: 180 }, (_, i) => [640, i * 4]);
  const box: Box = [600, 300, 670, 420];
  const at = (out: Uint8ClampedArray, x: number, y: number) => out[(y * w + x) * 4 + 3];

  it("stays when nothing says a line runs there", () => {
    const out = new Uint8ClampedArray(w * h * 4);
    markPlayer(scene(), out, w, h, box);
    expect(at(out, 640, 305)).toBe(255);
    expect(at(out, 630, 350)).toBe(255);
  });

  it("goes away, while the player stays whole", () => {
    const out = new Uint8ClampedArray(w * h * 4);
    markPlayer(scene(), out, w, h, box, line);
    expect(at(out, 640, 305)).toBe(0);
    expect(at(out, 640, 415)).toBe(0);
    expect(at(out, 630, 350)).toBe(255);
    expect(at(out, 640, 340)).toBe(255);
    expect(at(out, 640, 369)).toBe(255); // white, but with the player around it
  });
});

describe("magnifying lens", () => {
  const lens = (extra: Partial<Graphic> = {}) => graphic({ id: "m", type: "lens", start: 0, duration: 4, fadeIn: 0, fadeOut: 0, radius: 0.1, zoom: 2, points: [{ x: 0.3, y: 0.4 }, { x: 0.6, y: 0.2 }], ...extra });

  it("opens on the way in, with the zoom rising", () => {
    const g = lens({ fadeIn: 1 });
    expect(lensAt(g, 0)?.radius ?? 0).toBeCloseTo(0);
    const half = lensAt(g, 0.5)!;
    expect(half.radius).toBeGreaterThan(0);
    expect(half.radius).toBeLessThan(0.1);
    expect(half.zoom).toBeGreaterThan(1);
    expect(half.zoom).toBeLessThan(2);
    expect(lensAt(g, 2)!.zoom).toBe(2);
    expect(lensAt(g, 9)).toBeNull();
    expect(lensAt(graphic(), 1.5)).toBeNull();
  });

  it("keeps the glass at the same distance from the spot, which follows its player", () => {
    const g = lens({ tracks: { "0": [{ t: 0, x: 0.5, y: 0.5 }] } });
    const [target, center] = pointsAt(g, sceneOf([g], 1));
    expect(target).toEqual({ x: 0.5, y: 0.5 });
    expect(center.x).toBeCloseTo(0.8);
    expect(center.y).toBeCloseTo(0.3);
    expect(trackHandles(g, sceneOf([g], 1))).toEqual([{ index: 0, point: { x: 0.5, y: 0.5 } }]);
    expect(reshapePoints(g)).toEqual([]);
    expect(reshapePoints(lens())).toEqual([0]);
    // Still on its spot, a drag moves the glass away instead.
    expect(reshapePoints(lens({ points: [{ x: 0.3, y: 0.4 }, { x: 0.3, y: 0.4 }] }))).toEqual([]);
  });

  it("is picked on the glass, not on the spot", () => {
    const g = lens();
    expect(hitTest(g, { x: 0.6, y: 0.2 })).toBe(true);
    expect(hitTest(g, { x: 0.3, y: 0.4 })).toBe(false);
    expect(hitTest({ ...g, square: true }, { x: 0.69, y: 0.2 + 0.09 * (16 / 9) })).toBe(true);
    expect(hitTest(g, { x: 0.69, y: 0.2 + 0.09 * (16 / 9) })).toBe(false);
  });

  it("gives the engine its position for each frame it shows", async () => {
    const doc = seq();
    const item = { ...doc.items[0], graphics: [lens({ start: 1, duration: 1 })] };
    const req = await buildRequest([item], { name: "x", mode: "sequence", folder: "/x", output: { width: 320, height: 180, fps: 25, codec: "h264", quality: "alta", audio: true } }, async () => "AA");
    const [plan] = req.items[0].lenses;
    expect(plan.frames).toHaveLength(25);
    expect(plan.frames[0].slice(0, 7)).toEqual([25, 0.3, 0.4, 0.6, 0.2, 0.1, 2]);
    expect(req.items[0].overlays.length).toBeGreaterThan(0); // the rim
    const card = await buildRequest([newCard("Titolo")], { name: "x", mode: "sequence", folder: "/x", output: { width: 320, height: 180, fps: 25, codec: "h264", quality: "alta", audio: true } }, async () => "AA");
    expect(card.items[0].lenses).toEqual([]);
  });

  it("keeps its glass inside the window of a vertical montage", () => {
    const win = { left: 0.1, width: 0.3164 };
    const at = (g: Graphic) => lensAt(g, 2, { ...sceneOf([g], 2), window: win })!;
    // Inside: as on 16:9.
    const inside = lens({ points: [{ x: 0.2, y: 0.4 }, { x: 0.25, y: 0.2 }] });
    expect(at(inside)).toEqual(lensAt(inside, 2));
    // Out on the right: slides back to the side, with the margin; the spot stays.
    const out = at(lens());
    expect(out.center.x).toBeCloseTo(0.1 + 0.3164 - LENS_MARGIN - 0.1, 9);
    expect(out.center.y).toBeCloseTo(0.2, 9);
    expect(out.target).toEqual({ x: 0.3, y: 0.4 });
    expect(out.radius).toBe(0.1);
    // Out on the left, square: same rule.
    expect(at(lens({ square: true, points: [{ x: 0.3, y: 0.4 }, { x: 0, y: 0.2 }] })).center.x).toBeCloseTo(0.1 + LENS_MARGIN + 0.1);
    // Wider than the window: shrinks to fit, the zoom stays.
    const big = at(lens({ radius: 0.4 }));
    expect(big.radius).toBeCloseTo(0.3164 / 2 - LENS_MARGIN);
    expect(big.center.x).toBeCloseTo(0.1 + 0.3164 / 2);
    expect(big.zoom).toBe(2);
  });

  it("is picked and dragged where the window put it", () => {
    const scene = { ...sceneOf([], 2), window: { left: 0.1, width: 0.3164 } };
    const g = lens();
    const shown = 0.1 + 0.3164 - LENS_MARGIN - 0.1;
    expect(hitTest(g, { x: shown, y: 0.2 }, 0.015, scene)).toBe(true);
    expect(hitTest(g, { x: 0.6, y: 0.2 }, 0.015, scene)).toBe(false);
    const [spot, glass] = glassInWindow(g, scene).points;
    expect(spot).toEqual({ x: 0.3, y: 0.4 });
    expect(glass.x).toBeCloseTo(shown, 9);
    expect(glass.y).toBe(0.2);
    expect(glassInWindow(g, sceneOf([], 2))).toBe(g);
  });

  it("follows the window frame by frame in the export, and redraws the rim only when it moves", async () => {
    let doc = setFormat(seq(), "9:16");
    const clip = doc.items[0] as ClipItem;
    // The window pans from the left to the right of the picture while the lens shows.
    doc = updateItem(doc, clip.id, { crop: { x: 0.2, follow: "ball", track: [{ t: clip.src_in, x: 0.2 }, { t: clip.src_in + 4, x: 0.8 }] } });
    const item = { ...doc.items[0], graphics: [lens({ start: 0, duration: 4 })] };
    const req = await buildRequest([item], { name: "x", mode: "sequence", folder: "/x", output: { width: 320, height: 180, fps: 25, codec: "h264", quality: "alta", audio: true }, format: "9:16" }, async () => "AA");
    const frames = req.items[0].lenses[0].frames;
    const crops = req.items[0].crop!;
    frames.forEach(([n, , , x, , r]) => {
      const left = clampCenter(crops[n], "9:16") - windowWidth("9:16") / 2;
      expect(x - r).toBeGreaterThanOrEqual(left + LENS_MARGIN - 1e-4);
      expect(x + r).toBeLessThanOrEqual(left + windowWidth("9:16") - LENS_MARGIN + 1e-4);
    });
    // The glass moves with the window part of the time: more rims than one, fewer than the frames.
    expect(req.items[0].overlays.length).toBeGreaterThan(1);
    // On 16:9 the same lens asks exactly as before.
    const flat = await buildRequest([{ ...seq().items[0], graphics: [lens({ start: 0, duration: 4 })] }], { name: "x", mode: "sequence", folder: "/x", output: { width: 320, height: 180, fps: 25, codec: "h264", quality: "alta", audio: true } }, async () => "AA");
    expect(flat.items[0].lenses[0].frames.every(([, , , x]) => x === 0.6)).toBe(true);
    expect(flat.items[0].overlays).toHaveLength(1);
  });

  it("does not lie under the players", () => {
    expect(canGoUnder("lens")).toBe(false);
    expect(inLayer(lens(), "over")).toBe(true);
    expect(inLayer(lens(), "under")).toBe(false);
  });
});

describe("external clips", () => {
  it("are clips of the whole video, with no tag behind them", () => {
    const clip = clipFromVideo({ id: "v9", duration: 12.5, file_name: "Allenamento.mov" });
    expect(clip).toMatchObject({ kind: "clip", video_id: "v9", label: "Allenamento", src_in: 0, src_out: 12.5, speed: 1 });
    expect(isStale(clip, new Map())).toBe(false);
    const doc = addItems(emptyDoc(), [clip]);
    const cut = splitAt(doc, 5);
    expect(cut.doc.items).toHaveLength(2);
    expect(insertFreeze(doc, 3).freeze).not.toBeNull();
    expect(updateItem(doc, clip.id, { speed: 0.5 }).items[0]).toMatchObject({ speed: 0.5 });
    expect(itemLength(trimItem(doc, clip.id, "start", 2, 12.5).items[0])).toBeCloseTo(10.5);
  });
});

describe("freezes and cards", () => {
  it("keep graphics that lasted to the end when the length changes", () => {
    const doc = insertFreeze(seq(), 1, 3);
    const id = doc.freeze!;
    let d = addGraphic(doc.doc, id, graphic({ id: "x", start: 0, duration: 3 }));
    d = addGraphic(d, id, graphic({ id: "y", start: 0, duration: 1 }));
    d = setDuration(d, id, 5);
    expect(findGraphic(d, "x")!.graphic.duration).toBe(5);
    expect(findGraphic(d, "y")!.graphic.duration).toBe(1);
  });

  it("cards are placed like any item and cannot be frozen", () => {
    const card = newCard("Fase difensiva");
    const doc = addItems(seq(), [card], 0);
    const placed = layout(doc);
    expect(itemLength(card)).toBe(2.5);
    expect(placed[1].start).toBe(2.5);
    expect(sourceTime(placed[0], 1)).toBe(0);
    expect(insertFreeze(doc, 1).freeze).toBeNull();
    expect(splitAt(doc, 1).second).toBeNull();
  });
});

describe("look of banner and title cards", () => {
  const project = { analysis_team: "away" as const, home_color: "#f5ec00", away_color: "#669c35", home_logo: "espn-1.png", away_logo: "espn-2.png" };

  it("comes from the analysed team by itself", () => {
    const look = studioLook(undefined, project);
    expect(look).toMatchObject({ side: "away", accent: "#669c35" });
    expect(look.logo).toContain("espn-2.png");
    expect(studioLook({ side: "home" }, project).accent).toBe("#f5ec00");
  });

  it("can be overridden, and goes back to the team", () => {
    expect(studioLook({ accent: "#123456", background: "#000000" }, project)).toMatchObject({ accent: "#123456", background: "#000000" });
    expect(studioLook({ noLogo: true }, project).logo).toBeNull();
    const own = studioLook({ logo: "data:x", logoAccent: "#ff0000" }, project);
    expect(own).toMatchObject({ logo: "data:x", accent: "#ff0000" });
    expect(studioLook({ logo: "data:x", logoAccent: "#ff0000", accent: "#00ff00" }, project).accent).toBe("#00ff00");
  });

  it("stays readable whatever the team's colour", () => {
    expect(visibleAccent("#000000")).not.toBe("#000000");
    expect(visibleAccent("#669c35")).toBe("#669c35");
    expect(luminance(lookFrom("home", "#ffffff", undefined, null).onAccent)).toBeLessThan(0.1);
    expect(lookFrom("home", "#1a2b8c", undefined, null).onAccent).toBe("#ffffff");
    expect(luminance(darkFrom("#f5ec00"))).toBeLessThan(0.05);
  });

  it("finds the main colour of a crest, ignoring white, black and see-through", () => {
    const px = (r: number, g: number, b: number, a = 255, n = 1) => Array.from({ length: n }, () => [r, g, b, a]).flat();
    const crest = [...px(255, 255, 255, 255, 50), ...px(0, 0, 0, 255, 50), ...px(9, 200, 9, 0, 80), ...px(200, 20, 30, 255, 10), ...px(20, 20, 200, 255, 3)];
    expect(dominantColor(crest)).toBe("#c8141e");
    expect(dominantColor(px(255, 255, 255, 255, 5))).toBeNull();
  });

  it("travels with the sequence and reaches the banner", () => {
    const doc = addItems({ ...emptyDoc(), banner: { on: true, team: "Sassuolo" }, theme: { accent: "#123456" } }, [clipFromEvent(tag("a", 1, 2), "A")]);
    expect(normalizeDoc(doc).theme).toEqual({ accent: "#123456" });
    const look = studioLook(doc.theme, project);
    expect(bannerInfos(doc, look).get(doc.items[0].id)?.look?.accent).toBe("#123456");
  });
});

describe("crest and colours of a sequence", () => {
  const names = (side: "home" | "away") => (side === "home" ? "Frosinone" : "Sassuolo");
  const card = (over = {}) => {
    const c = newTitleCard({ team: "Frosinone", competition: "", matchDate: "", credits: "" });
    return { ...c, title: { ...c.title!, ...over } };
  };

  it("carries title cards along when the team changes", () => {
    const doc = addItems({ ...emptyDoc(), banner: { on: true, team: "Frosinone" } }, [card({ logo: "data:old" })]);
    const next = applyTheme(doc, { side: "away" }, names, "home");
    const title = (next.items[0] as CardItem).title!;
    expect(title.team).toBe("Sassuolo");
    expect(title.logo).toBeUndefined();
    expect(next.items[0].label).toBe("Sassuolo");
    expect(next.banner?.team).toBe("Sassuolo");
    expect(next.theme?.side).toBe("away");
  });

  it("keeps a name typed by hand, and what a change of colour does not concern", () => {
    const doc = addItems(emptyDoc(), [card({ team: "Prima squadra", logo: "data:old" })]);
    const team = applyTheme(doc, { side: "away" }, names, "home");
    expect((team.items[0] as CardItem).title!.team).toBe("Prima squadra");
    const colour = applyTheme(doc, { accent: "#123456" }, names, "home");
    expect((colour.items[0] as CardItem).title!.logo).toBe("data:old");
    expect(colour.items).toEqual(doc.items);
  });
});

describe("banner", () => {
  const on = (doc: SequenceDoc): SequenceDoc => ({ ...doc, banner: { on: true, team: "Lazio" } });

  it("is off by default and survives saving", () => {
    expect(bannerInfos(seq()).size).toBe(0);
    expect(normalizeDoc(on(seq())).banner).toEqual({ on: true, team: "Lazio" });
    expect(normalizeDoc({ items: [] }).banner).toBeUndefined();
  });

  it("numbers the clips and takes words from label and tag note", () => {
    const doc = on(addItems(emptyDoc(), [clipFromEvent({ ...tag("a", 10, 14), note: "Movimento di Noslin" }, "Prima pressione"), clipFromEvent(tag("b", 30, 36), "Blocco medio")]));
    const [a, b] = doc.items;
    expect(bannerInfos(doc).get(a.id)).toEqual({ number: 1, total: 2, title: "Prima pressione", text: "Movimento di Noslin", team: "Lazio" });
    expect(bannerInfos(doc).get(b.id)).toEqual({ number: 2, total: 2, title: "Blocco medio", text: "", team: "Lazio" });
  });

  it("skips cards and hidden clips in the count", () => {
    const base = seq();
    const doc = on(addItems({ ...base, items: [{ ...base.items[0], banner_hidden: true }, base.items[1]] }, [newCard()], 0));
    const infos = bannerInfos(doc);
    expect(infos.size).toBe(1);
    expect(infos.get(base.items[1].id)?.number).toBe(1);
    expect(infos.get(base.items[1].id)?.total).toBe(1);
  });

  it("keeps the number across a cut and a freeze frame of the same action", () => {
    const { doc: frozen } = insertFreeze(seq(), 2);
    const infos = bannerInfos(on(frozen));
    expect(frozen.items.map((it) => infos.get(it.id)?.number)).toEqual([1, 1, 1, 2]);
    expect(frozen.items.map((it) => infos.get(it.id)?.title)).toEqual(["A", "A", "A", "B"]);
    expect(infos.get(frozen.items[0].id)?.total).toBe(2);
  });

  it("gives separate tags separate numbers even when they touch", () => {
    const doc = on(addItems(emptyDoc(), [clipFromEvent(tag("a", 10, 14), "A"), clipFromEvent(tag("b", 14, 20), "B")]));
    expect(doc.items.map((it) => bannerInfos(doc).get(it.id)?.number)).toEqual([1, 2]);
  });

  it("fills in notes of older clips without overwriting, and keeps the team", () => {
    const base = seq();
    const edited = { ...base, items: [{ ...base.items[0], banner_text: "Mio testo" }, base.items[1]] };
    const doc = setBanner(edited, true, "Lazio", () => "Dal tag");
    expect(doc.items.map((it) => it.banner_text)).toEqual(["Mio testo", "Dal tag"]);
    expect(setBanner(doc, false, "Parma").banner).toEqual({ on: false, team: "Lazio" });
  });

  it("adds one layer per clip, none under the players", async () => {
    const doc = on(seq());
    const infos = bannerInfos(doc);
    const output = { width: 1920, height: 1080, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: true };
    const drawn: string[] = [];
    const req = await buildRequest(doc.items, { name: "x", mode: "sequence", folder: "", output }, async (it, _t, layer) => {
      drawn.push(`${it.label}:${layer}`);
      return "png";
    }, undefined, undefined, undefined, (it) => infos.get(it.id) ?? null);
    expect(drawn).toEqual(["A:over", "B:over"]);
    expect(req.items[0].overlays).toEqual([{ start: 0, end: 4, file: "i0_0.png" }]);
    expect(req.items[0].under).toEqual([]);
  });
});

describe("title card", () => {
  const made = () => newTitleCard({ team: "Lazio", competition: "Serie A", matchDate: "2026-10-16", credits: "Rossi, Bianchi" });

  it("starts from the match and the remembered names", () => {
    const card = made();
    expect(card.duration).toBe(2);
    expect(card.label).toBe("Lazio");
    expect(card.title).toMatchObject({ eyebrow: "TEAM STUDIO · SERIE A 2026/27", team: "Lazio", credit_label: "MATCH ANALYSIS", credits: "Rossi, Bianchi" });
    expect(newTitleCard({ team: "", competition: "", matchDate: "", credits: "" }).title?.eyebrow).toBe("TEAM STUDIO");
  });

  it("finds the season: it starts in July", () => {
    expect(seasonOf("2027-01-20")).toBe("2026/27");
    expect(seasonOf("2026-07-01")).toBe("2026/27");
    expect(seasonOf("2026-06-30")).toBe("2025/26");
    expect(seasonOf("1999-09-01")).toBe("1999/00");
    expect(seasonOf("")).toBe("");
  });

  it("names itself in the timeline", () => {
    expect(titleLabel({ ...made().title!, phase: "FASE DI\nNON POSSESSO" })).toBe("Lazio · FASE DI NON POSSESSO");
    expect(titleLabel({ ...made().title!, team: "", phase: "" })).toBe("Titolo");
  });

  it("survives saving and does not count in the banner", () => {
    const card = { ...made(), title: { ...made().title!, logo: "data:image/png;base64,AAAA" } };
    const doc = addItems(seq(), [card], 0);
    const saved = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    expect(saved.items[0]).toMatchObject({ kind: "card", title: { logo: "data:image/png;base64,AAAA" } });
    const infos = bannerInfos({ ...saved, banner: { on: true, team: "Lazio" } });
    expect(infos.has(card.id)).toBe(false);
    expect(infos.size).toBe(2);
  });

  it("makes one layer", async () => {
    const output = { width: 1920, height: 1080, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: true };
    const req = await buildRequest([made()], { name: "x", mode: "sequence", folder: "", output }, async () => "png");
    expect(req.items[0].overlays).toEqual([{ start: 0, end: 2, file: "i0_0.png" }]);
  });
});

describe("punti seguiti: percorso stabile", () => {
  /** A runner at constant speed, with the box shaking up and down by 3 px at each sample, 5 times a second. */
  const shaky = Array.from({ length: 26 }, (_, i) => ({ t: i * 0.2, x: 0.1 + i * 0.01, y: 0.5 + (i % 2 ? 3 : -3) / 1080 }));

  it("toglie il tremolio del riquadro senza restare indietro", () => {
    const wobble = (f: (t: number) => number) => {
      let most = 0;
      for (let t = 1; t < 4; t += 0.04) most = Math.max(most, Math.abs(f(t + 0.04) - 2 * f(t) + f(t - 0.04)));
      return most * 1080;
    };
    const straight = (t: number) => {
      const i = Math.floor(t / 0.2);
      const f = t / 0.2 - i;
      return shaky[i].y + (shaky[i + 1].y - shaky[i].y) * f;
    };
    expect(wobble((t) => interpolate(shaky, t)!.y)).toBeLessThan(wobble(straight) / 3);
    // Along the direction of the run it stays with the player: a straight line stays that line.
    expect(interpolate(shaky, 2)!.x).toBeCloseTo(0.2, 3);
  });

  it("agli estremi della traccia arriva esattamente ai punti", () => {
    expect(interpolate(shaky, 0)).toEqual({ x: shaky[0].x, y: shaky[0].y });
    expect(interpolate(shaky, 5)).toEqual({ x: shaky[25].x, y: shaky[25].y });
  });

  it("un punto messo a mano resta dov'è", () => {
    const list = shaky.map((k, i) => (i === 10 ? { ...k, y: 0.6, hand: true } : k));
    expect(interpolate(list, 2)!.y).toBeCloseTo(0.6, 6);
    // Later than that, past the window, it is the steadied path again.
    expect(Math.abs(interpolate(list, 3)!.y - 0.5)).toBeLessThan(2 / 1080);
  });

  it("setKeyframe segna il punto come messo a mano", () => {
    const g = setKeyframe({ points: [{ x: 0, y: 0 }] } as Graphic, 0, 1, { x: 0.5, y: 0.5 });
    expect(g.tracks!["0"][0].hand).toBe(true);
  });
});
