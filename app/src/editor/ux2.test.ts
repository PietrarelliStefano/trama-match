import { describe, expect, it } from "vitest";
import type { ExportJob } from "../api/types";
import { endNotice, jobProgress, LAYER_COST, prepProgress, prepShare, PASS_COST, prepText, renderCost, stepText, underSeconds, UNDER_COST } from "./exportProgress";
import { barPlace, defaults } from "./graphics";
import {
  arrowAction, canNudge, controlsFor, DEFAULT_OPEN, durationEdit, groupOrder, groupSummary, hasOwnFades, loadOpen, NUDGE, NUDGE_BIG, offersFollow, OPEN_KEY, saveOpen,
  thicknessStep, type ControlId,
} from "./inspectorModel";
import { layout, moveGraphic, type ClipItem, type Graphic, type GraphicType, type Item, type SequenceDoc } from "./model";
import { ppsAt, zoomToSpan } from "./SequenceTimeline";
import { EDITOR_SHORTCUTS } from "./shortcuts";

const graphic = (type: GraphicType, extra: Partial<Graphic> = {}): Graphic => ({
  id: `g-${type}`, type, start: 1, duration: 4, fadeIn: 1, fadeOut: 1, points: [{ x: 0.4, y: 0.5 }, { x: 0.46, y: 0.58 }], ...defaults(type), width: defaults(type).width ?? 4, color: "#ffd400", ...extra,
});
const clip = (graphics: Graphic[] = [], extra: Partial<ClipItem> = {}): ClipItem => ({
  id: "c1", kind: "clip", video_id: "v", label: "Tiro", src_in: 10, src_out: 20, speed: 1, transition: "cut", transition_duration: 0.5, graphics, ...extra,
});
const onClip = { kind: "clip" as const, playersKnown: true };
const all = (g: Graphic, ctx = onClip) => {
  const shown = controlsFor(g, ctx);
  return [...shown.head, ...shown.follow, ...shown.look, ...shown.time];
};

describe("inspector of a graphic: only what makes sense for its kind (U8)", () => {
  const TYPES: GraphicType[] = ["text", "arrow", "curve", "line", "disc", "circle", "rect", "zone", "spotlight", "lens", "freehand", "timer"];

  it("every kind has colour, times and, on a clip, «Segui» with the automatic follow", () => {
    for (const type of TYPES) {
      const shown = controlsFor(graphic(type), onClip);
      expect(shown.look, type).toContain("color");
      expect(shown.time, type).toEqual(["start", "duration", "here", "whole", "fadePresets"]);
      expect(shown.follow, type).toEqual(["auto", "manual"]);
    }
  });

  it("what each kind adds to the look", () => {
    const look = (type: GraphicType, extra: Partial<Graphic> = {}) => controlsFor(graphic(type, extra), onClip).look;
    expect(look("arrow")).toEqual(["color", "width", "dashed", "under", "ground"]);
    expect(look("curve")).toEqual(["color", "width", "dashed", "straighten", "under", "ground"]);
    expect(look("freehand")).toEqual(["color", "width", "dashed", "under", "ground"]);
    expect(look("disc")).toEqual(["color", "width", "fill", "under", "ground", "ring", "resize"]);
    expect(look("rect")).toEqual(["color", "width", "fill", "under", "ground", "flash", "rotation", "sizeWH", "resize"]);
    expect(look("circle")).toEqual(["color", "width", "fill", "under", "ground", "ring", "beam", "flash", "rotation", "sizeWH", "resize"]);
    expect(look("spotlight", { cone: true, darken: false })).toEqual(["color", "band", "under", "ground", "cone", "darken", "sizeWH", "resize"]);
    expect(look("spotlight", { darken: true })).toContain("fill");
    expect(look("lens")).toEqual(["color", "width", "zoom", "radius", "square", "lensReset"]);
    expect(look("text")).toEqual(["color", "size"]);
    expect(look("timer")).toEqual(["color", "size"]);
  });

  it("text and label stay above the groups", () => {
    expect(controlsFor(graphic("text"), onClip).head).toEqual(["text", "noBox"]);
    expect(controlsFor(graphic("circle"), onClip).head).toEqual(["label"]);
    expect(controlsFor(graphic("rect", { label: "2 contro 2" }), onClip).look).toContain("labelSize");
    expect(controlsFor(graphic("disc"), onClip).head).toEqual([]);
  });

  it("styles change what is offered: a ring has its band and its light, a beam nothing to rotate", () => {
    const ring = controlsFor(graphic("circle", { ring: true }), onClip).look;
    expect(ring).toContain("ringBand");
    expect(ring).toContain("glow");
    expect(ring).not.toContain("width");
    expect(ring).not.toContain("fill");
    const beam = controlsFor(graphic("circle", { beam: true }), onClip).look;
    expect(beam).not.toContain("rotation");
    expect(beam).not.toContain("width");
    expect(beam).toContain("fill");
  });

  it("on a card nothing lies on a pitch nor follows anyone; on a freeze positions are only given by hand", () => {
    const card = controlsFor(graphic("arrow"), { kind: "card", playersKnown: false });
    expect(card.look).toEqual(["color", "width", "dashed"]);
    expect(card.follow).toEqual([]);
    expect(controlsFor(graphic("disc"), { kind: "freeze", playersKnown: true }).follow).toEqual(["manual"]);
    expect(groupOrder("clip")).toEqual(["follow", "look", "time"]);
    expect(groupOrder("freeze")).toEqual(["look", "time", "follow"]);
  });

  it("what is tied to markers follows them: no tracking of its own, no arrows", () => {
    const line = graphic("line", { anchors: ["a", "b"], group: "g" });
    expect(controlsFor(line, onClip).follow).toEqual(["attached"]);
    expect(canNudge(line)).toBe(false);
    const area = graphic("zone", { fillOnly: true, group: "g" });
    expect(controlsFor(area, onClip).follow).toEqual(["attached"]);
    expect(controlsFor(area, onClip).look).toEqual(["color", "fill", "under", "ground"]);
    expect(canNudge(graphic("line", { anchors: ["a", null] }))).toBe(true);
  });

  it("a tracked graphic can be left still again; different fades show their two fields", () => {
    const tracked = graphic("disc", { tracks: { "0": [{ t: 1, x: 0.4, y: 0.5 }] } });
    expect(controlsFor(tracked, onClip).follow).toEqual(["auto", "manual", "clearTrack"]);
    expect(hasOwnFades(graphic("disc"))).toBe(false);
    expect(hasOwnFades(graphic("disc", { fadeIn: 1, fadeOut: 0 }))).toBe(true);
    expect(hasOwnFades(graphic("arrow", { fadeIn: 1.6, fadeOut: 1.6 }))).toBe(true);
    expect(controlsFor(graphic("disc", { fadeIn: 1, fadeOut: 0 }), onClip).time).toContain("fadeEach");
  });

  it("fewer controls than before for every kind (a circle had 32)", () => {
    // Counted as lines of the inspector, not as buttons: no kind shows a control of another kind.
    const never: Partial<Record<GraphicType, ControlId[]>> = {
      disc: ["rotation", "flash", "label", "sizeWH", "dashed", "zoom", "cone"],
      arrow: ["fill", "ring", "rotation", "resize", "size"],
      text: ["width", "under", "ground", "fill", "resize"],
      lens: ["under", "ground", "fill", "ring"],
    };
    for (const [type, ids] of Object.entries(never)) for (const id of ids!) expect(all(graphic(type as GraphicType)), `${type}/${id}`).not.toContain(id);
  });

  it("the open groups are remembered, and anything unreadable gives the defaults", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    expect(loadOpen(storage)).toEqual(DEFAULT_OPEN);
    expect(DEFAULT_OPEN).toEqual({ follow: true, look: true, time: false });
    saveOpen(storage, { follow: false, look: true, time: true });
    expect(loadOpen(storage)).toEqual({ follow: false, look: true, time: true });
    kept.set(OPEN_KEY, "{\"time\": true, \"look\": \"si\"}");
    expect(loadOpen(storage)).toEqual({ follow: true, look: true, time: true });
    kept.set(OPEN_KEY, "non json");
    expect(loadOpen(storage)).toEqual(DEFAULT_OPEN);
    expect(loadOpen(null)).toEqual(DEFAULT_OPEN);
    expect(loadOpen({ getItem: () => { throw new Error("private"); }, setItem: () => undefined })).toEqual(DEFAULT_OPEN);
  });

  it("a closed group still says the essential", () => {
    expect(groupSummary("time", graphic("disc"), 10, 0)).toBe("da 1,0 s · dura 4,0 s");
    expect(groupSummary("time", graphic("disc", { start: 0, duration: 10 }), 10, 0)).toBe("tutta la durata");
    expect(groupSummary("follow", graphic("disc"), 10, 0)).toBe("ferma");
    expect(groupSummary("follow", graphic("disc"), 10, 42)).toBe("42 posizioni");
    expect(groupSummary("follow", graphic("line", { anchors: ["a", "b"] }), 10, 0)).toBe("collegata ai pallini");
  });

  it("«follow the player?» is offered for what is put on a player", () => {
    expect(offersFollow(graphic("disc"))).toBe(true);
    expect(offersFollow(graphic("spotlight"))).toBe(true);
    expect(offersFollow(graphic("arrow"))).toBe(false);
    expect(offersFollow(graphic("circle", { group: "g" }))).toBe(false);
  });
});

describe("the bar near the drawing", () => {
  it("thicker and thinner mean what the graphic has: stroke, ring, edge, letters", () => {
    expect(thicknessStep(graphic("arrow", { width: 6 }), 1)).toEqual({ width: 8 });
    expect(thicknessStep(graphic("arrow", { width: 2 }), -1)).toEqual({ width: 2 });
    expect(thicknessStep(graphic("arrow", { width: 30 }), 1)).toEqual({ width: 30 });
    expect(thicknessStep(graphic("text", { size: 44 }), 1)).toEqual({ size: 50 });
    expect(thicknessStep(graphic("disc", { ring: true, band: 0.32 }), -1)).toEqual({ band: 0.26 });
    expect(thicknessStep(graphic("spotlight", { band: 0.06 }), 1)).toEqual({ band: 0.1 });
    expect(thicknessStep(graphic("zone", { fillOnly: true }), 1)).toBeNull();
    expect(thicknessStep(graphic("circle", { beam: true }), 1)).toBeNull();
  });

  it("«Tutta la clip» and «Fino a qui»", () => {
    const g = graphic("disc");
    expect(durationEdit(g, "whole", 10, null)).toEqual({ start: 0, duration: 10 });
    expect(durationEdit({ ...g, start: 0, duration: 10 }, "whole", 10, null)).toBeNull();
    expect(durationEdit(g, "untilHere", 10, 3.25)).toEqual({ duration: 2.25 });
    expect(durationEdit(g, "untilHere", 10, 0.5)).toBeNull(); // before it appears
    expect(durationEdit(g, "untilHere", 10, null)).toBeNull(); // the playhead is on another item
    expect(durationEdit(g, "untilHere", 10, 99)).toEqual({ duration: 9 });
  });

  it("goes above the graphic, below when there is no room, and never out of the picture", () => {
    const frame = { w: 640, h: 360 };
    const bar = { w: 300, h: 30 };
    expect(barPlace({ x0: 0.4, y0: 0.5, x1: 0.6, y1: 0.6 }, frame, bar)).toEqual({ x: 170, y: 136 });
    expect(barPlace({ x0: 0.4, y0: 0.05, x1: 0.6, y1: 0.2 }, frame, bar).y).toBe(86);
    expect(barPlace({ x0: 0, y0: 0.5, x1: 0.02, y1: 0.6 }, frame, bar).x).toBe(6);
    expect(barPlace({ x0: 0.98, y0: 0.5, x1: 1, y1: 0.6 }, frame, bar).x).toBe(334);
    // As tall as the picture: inside, at the top.
    expect(barPlace({ x0: 0.2, y0: 0, x1: 0.8, y1: 1 }, frame, bar).y).toBe(6);
  });
});

describe("arrow keys: the graphic or the playhead", () => {
  it("with a graphic selected on the picture they move it, the same distance on screen in every direction", () => {
    expect(arrowAction("ArrowRight", false, true)).toEqual({ kind: "nudge", dx: NUDGE, dy: 0 });
    expect(arrowAction("ArrowLeft", true, true)).toEqual({ kind: "nudge", dx: -NUDGE_BIG, dy: 0 });
    const down = arrowAction("ArrowDown", false, true);
    expect(down).toEqual({ kind: "nudge", dx: 0, dy: NUDGE * (16 / 9) });
    // 1920 × 0,002 = 1080 × 0,002 × 16/9: about 4 pixels of the export either way.
    expect(NUDGE * 1920).toBeCloseTo((down as { dy: number }).dy * 1080);
    expect(arrowAction("ArrowUp", true, true)).toEqual({ kind: "nudge", dx: 0, dy: -NUDGE_BIG * (16 / 9) });
  });

  it("otherwise ← → move the playhead as before, and ↑ ↓ do nothing", () => {
    expect(arrowAction("ArrowLeft", false, false)).toEqual({ kind: "seek", seconds: -1 });
    expect(arrowAction("ArrowRight", true, false)).toEqual({ kind: "seek", seconds: 5 });
    expect(arrowAction("ArrowUp", false, false)).toBeNull();
    expect(arrowAction("KeyA", false, true)).toBeNull();
  });

  it("a nudge moves the graphic and its track together, a group as one", () => {
    const tracked = graphic("disc", { tracks: { "0": [{ t: 1, x: 0.4, y: 0.5 }] } });
    const doc: SequenceDoc = { version: 1, items: [clip([tracked, graphic("circle", { id: "m1", group: "g" }), graphic("circle", { id: "m2", group: "g" })]) as Item] };
    const moved = moveGraphic(doc, tracked.id, NUDGE_BIG, 0).items[0].graphics[0];
    expect(moved.points[0].x).toBeCloseTo(0.41);
    expect(moved.tracks!["0"][0].x).toBeCloseTo(0.41);
    const group = moveGraphic(doc, "m1", 0, NUDGE).items[0].graphics;
    expect(group[1].points[0].y).toBeCloseTo(0.502);
    expect(group[2].points[0].y).toBeCloseTo(0.502);
    expect(group[0].points[0].y).toBe(0.5);
    expect(layout(doc)).toHaveLength(1);
  });

  it("the shortcuts window says the rule", () => {
    const row = EDITOR_SHORTCUTS.rows.find(([keys]) => keys === "← → ↑ ↓");
    expect(row?.[1]).toMatch(/grafica selezionata/);
    expect(row?.[1]).toMatch(/timeline/);
  });
});

describe("zoom of the timeline on what is selected (U17)", () => {
  const width = 1100;
  it("a clip of 8 s in a montage of 2 minutes fills the width, with room on both sides", () => {
    const { zoom, scrollLeft } = zoomToSpan(40, 48, width, 120);
    const pps = ppsAt(zoom, width, 120);
    const room = width - 40 - 72;
    expect(8 * pps).toBeGreaterThan(room * 0.8);
    expect(8 * pps).toBeLessThanOrEqual(room);
    // Its middle in the middle of the box.
    expect(44 * pps - scrollLeft).toBeCloseTo(room / 2, -1);
  });
  it("the whole montage: nothing to zoom, and «Adatta» is where it already is", () => {
    expect(zoomToSpan(0, 120, width, 120)).toEqual({ zoom: 0, scrollLeft: 0 });
    expect(ppsAt(0, width, 120)).toBeCloseTo((width - 112) / 120);
  });
  it("a very short graphic stops at the top zoom", () => {
    expect(zoomToSpan(10, 10.1, width, 120).zoom).toBe(1);
    expect(ppsAt(1, width, 120)).toBeCloseTo(120);
  });
});

describe("export: steps and one bar (U16)", () => {
  const job = (status: ExportJob["status"], progress = 0, step = ""): Pick<ExportJob, "status" | "progress" | "step"> => ({ status, progress, step });

  it("the words of each step", () => {
    expect(prepText(12, 40)).toBe("Preparo le grafiche 12/40");
    expect(prepText(0, 0)).toBe("Preparo le grafiche");
    expect(stepText(job("running", 0.3, "Clip 3 di 8"))).toBe("Clip 3 di 8");
    expect(stepText(job("running", 0.99, "Unisco"))).toBe("Unisco");
    expect(stepText(job("running"))).toBe("Avvio");
    expect(stepText(job("pending"))).toMatch(/^In coda/);
    expect(stepText(job("cancelled"))).toMatch(/nessun file/);
    expect(stepText(job("done"))).toBe("");
  });

  it("the cost of rendering counts frames, and what lies under the players several times", () => {
    const plain = clip([graphic("text")]);
    const under = clip([graphic("disc", { under: true })]);
    const lens = clip([graphic("lens")]);
    const freeze: Item = { id: "f", kind: "freeze", video_id: "v", label: "", at: 3, duration: 2, transition: "cut", transition_duration: 0.5, graphics: [] };
    expect(renderCost([plain])).toBe(250);
    // On screen from 1 s to 5 s: 100 frames masked one by one, all 250 through one more encoding.
    expect(underSeconds(under)).toBe(4);
    expect(renderCost([under])).toBe(250 * (1 + PASS_COST) + 100 * UNDER_COST);
    expect(renderCost([lens])).toBe(250 * (1 + PASS_COST));
    // Two graphics that overlap are masked once per frame; one past the end of the clip counts to the end.
    expect(underSeconds(clip([graphic("disc", { under: true }), graphic("rect", { under: true, start: 3, duration: 20 })]))).toBe(9);
    expect(renderCost([plain, freeze])).toBe(300);
  });

  it("the graphics take their share of the bar, then the engine the rest: no step back, no jump", () => {
    const cost = 750;
    const share = prepShare(40, cost);
    expect(share).toBeCloseTo((40 * LAYER_COST) / (40 * LAYER_COST + cost));
    expect(prepShare(0, cost)).toBe(0);
    expect(prepShare(100000, 10)).toBe(0.9);
    const bar = [
      ...Array.from({ length: 41 }, (_, done) => prepProgress(done, 40, share)),
      jobProgress(job("pending"), share),
      ...[0, 0.25, 0.5, 0.75, 0.999].map((p) => jobProgress(job("running", p), share)),
      jobProgress(job("done", 1), share),
    ];
    expect(bar[0]).toBe(0);
    expect(bar[bar.length - 1]).toBe(1);
    for (let i = 1; i < bar.length; i++) expect(bar[i]).toBeGreaterThanOrEqual(bar[i - 1]);
    // The end of the graphics is where the engine starts.
    expect(prepProgress(40, 40, share)).toBeCloseTo(jobProgress(job("running", 0), share));
    // A job found already running (another session) has the whole bar.
    expect(jobProgress(job("running", 0.4))).toBeCloseTo(0.4);
    expect(jobProgress(job("running", Number.NaN), 0.2)).toBeCloseTo(0.2);
  });

  it("the notice at the end, from any page", () => {
    expect(endNotice({ status: "done", label: "Export · Montaggio 1" })).toEqual({ text: "Export · Montaggio 1: pronto", tone: "ok" });
    expect(endNotice({ status: "error", label: "Export · M", error: "Video non trovato" })?.text).toBe("Export · M: non riuscito (Video non trovato)");
    expect(endNotice({ status: "cancelled", label: "Export · M" })?.tone).toBe("info");
    expect(endNotice({ status: "running", label: "x" })).toBeNull();
  });
});
