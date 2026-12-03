import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { addItems, bannerInfos, clipFromEvent, emptyDoc, newCard, normalizeDoc, setBanner, setFormat, updateItem } from "./model";
import { buildRequest } from "./plan";
import { clampCenter, cropCenterAt, cropFrames, outputSize, trackStretches, windowLeftPixels, windowPixels, windowWidth, type Crop, type VideoFormat } from "./crop";

describe("crop window", () => {
  it("has the format's shape at full height", () => {
    expect(windowWidth("16:9")).toBe(1);
    expect(windowWidth("1:1")).toBeCloseTo(0.5625);
    expect(windowWidth("9:16")).toBeCloseTo(0.3164, 4);
    expect(outputSize("9:16", 1080)).toEqual({ width: 1080, height: 1920 });
    expect(outputSize("9:16", 720)).toEqual({ width: 720, height: 1280 });
    expect(outputSize("1:1", 1080)).toEqual({ width: 1080, height: 1080 });
    expect(outputSize(undefined, 720)).toEqual({ width: 1280, height: 720 });
    // Same as render.Output.window.
    expect(windowPixels("9:16", 1080)).toBe(608);
    expect(windowPixels("9:16", 720)).toBe(406);
    expect(windowPixels("1:1", 1080)).toBe(1080);
  });

  it("stops at the edges of the frame", () => {
    const half = windowWidth("9:16") / 2;
    expect(clampCenter(0, "9:16")).toBeCloseTo(half);
    expect(clampCenter(1, "9:16")).toBeCloseTo(1 - half);
    expect(cropCenterAt({ x: 0.02 }, 3, "1:1")).toBeCloseTo(0.28125);
    expect(cropCenterAt({ x: 0.02 }, 3, "16:9")).toBe(0.5);
  });

  it("follows a track smoothly and holds before and after it", () => {
    const crop: Crop = { x: 0.5, follow: "player", track: [{ t: 10, x: 0.4 }, { t: 11, x: 0.6 }] };
    expect(cropCenterAt(crop, 9, "9:16")).toBeCloseTo(0.4);
    expect(cropCenterAt(crop, 12, "9:16")).toBeCloseTo(0.6);
    expect(cropCenterAt(crop, 10.5, "9:16")).toBeCloseTo(0.5, 2);
    // Fixed: the track is kept but not used.
    expect(cropCenterAt({ ...crop, follow: "fixed" }, 10.5, "9:16")).toBe(0.5);
  });

  it("jumps at a change of shot instead of sliding", () => {
    const track = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((t) => ({ t: 20 + t, x: t < 0.45 ? 0.3 : 0.7 }));
    // A player cannot cross 40% of the picture in 0.1 s: a change of shot.
    expect(trackStretches(track).length).toBe(2);
    const player: Crop = { x: 0.5, follow: "player", track };
    expect(cropCenterAt(player, 20.4, "9:16")).toBeCloseTo(0.3);
    expect(cropCenterAt(player, 20.5, "9:16")).toBeCloseTo(0.7);
    // The ball moves fast on a pass: only the changes of shot of the analysis cut it.
    const ball: Crop = { x: 0.5, follow: "ball", track };
    expect(cropCenterAt(ball, 20.45, "9:16")).toBeGreaterThan(0.35);
    expect(cropCenterAt(ball, 20.45, "9:16")).toBeLessThan(0.65);
    expect(cropCenterAt({ ...ball, cuts: [20.45] }, 20.4, "9:16")).toBeCloseTo(0.3);
    expect(cropCenterAt({ ...ball, cuts: [20.45] }, 20.5, "9:16")).toBeCloseTo(0.7);
  });

  it("gives a value per output frame, or one when the window stands still", () => {
    expect(cropFrames({ x: 0.3 }, 2, 25, "9:16", (t) => t)).toEqual([0.3]);
    const moving: Crop = { x: 0.5, follow: "player", track: [{ t: 0, x: 0.3 }, { t: 2, x: 0.7 }] };
    const frames = cropFrames(moving, 1, 25, "9:16", (t) => t * 2);
    expect(frames).toHaveLength(25);
    expect(frames[0]).toBeLessThan(frames[24]);
  });
});

const tag = (id: string, start: number, end: number): TagEvent => ({
  id, video_id: "v1", kind: "event", moment: "", owner: "home", attack_phase: "", defense_phase: "", code: "tiro",
  at: start + 1, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
});

describe("vertical export plan", () => {
  const output = { width: 1920, height: 1080, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: true };
  const doc = () => {
    const base = addItems(emptyDoc(), [newCard("Titolo"), clipFromEvent(tag("a", 10, 12), "A")]);
    return setBanner(base, true, "Lazio");
  };

  it("keeps the format through saving; 16:9 is not written", () => {
    const vertical = setFormat(doc(), "9:16");
    expect(normalizeDoc(JSON.parse(JSON.stringify(vertical))).format).toBe("9:16");
    expect("format" in setFormat(vertical, "16:9")).toBe(false);
    expect(normalizeDoc({ ...vertical, format: "4:3" }).format).toBeUndefined();
  });

  it("asks a 16:9 montage exactly as before", async () => {
    const d = doc();
    const infos = bannerInfos(d);
    const drawn: string[] = [];
    const req = await buildRequest(d.items, { name: "x", mode: "sequence", folder: "", output }, async (it, _t, layer) => {
      drawn.push(`${it.kind}:${layer}`);
      return "png";
    }, undefined, undefined, undefined, (it) => infos.get(it.id) ?? null);
    expect(drawn).toEqual(["card:over", "clip:over"]);
    expect(req.output).toEqual(output);
    expect(req.items.every((it) => !("crop" in it) && !("post" in it))).toBe(true);
  });

  it("cuts the clips and draws the banner on the cut video", async () => {
    let d = setFormat(doc(), "9:16");
    const clip = d.items[1];
    d = updateItem(d, clip.id, { crop: { x: 0.2 } });
    const infos = bannerInfos(d);
    const drawn: string[] = [];
    const req = await buildRequest(d.items, { name: "x", mode: "sequence", folder: "", output, format: d.format }, async (it, _t, layer) => {
      drawn.push(`${it.kind}:${layer}`);
      return "png";
    }, undefined, undefined, undefined, (it) => infos.get(it.id) ?? null);
    expect(req.output).toMatchObject({ width: 1920, height: 1080, crop_width: 1080, crop_height: 1920 });
    expect(drawn).toEqual(["card:over", "clip:post"]);
    expect(req.items[0]).not.toHaveProperty("crop");
    expect(req.items[1].crop).toEqual([clampCenter(0.2, "9:16")].map((x) => Math.round(x * 1e5) / 1e5));
    expect(req.items[1].overlays).toEqual([]);
    expect(req.items[1].post).toEqual([{ start: 0, end: 2, file: "i1p_0.png" }]);
    expect("format" in req).toBe(false);
  });
});

/**
 * Golden case shared with the engine (as the masks of CM4): the window of each frame worked out here, and its left
 * edge in pixels, must be what `render.crop_positions` cuts. `GOLDEN_WRITE=1 npx vitest run src/editor/crop.test.ts` rewrites it.
 */
describe("golden case of the window (tests/golden-crop)", () => {
  const file = new URL("../../../tests/golden-crop/cases.json", import.meta.url);
  // A clip from 100 s to 102 s: a player crosses the picture, then the picture changes at 101 s.
  const track = Array.from({ length: 21 }, (_, i) => ({ t: 100 + i * 0.1, x: i < 10 ? 0.1 + i * 0.03 : 0.85 - (i - 10) * 0.02 }));
  const cases: { name: string; format: VideoFormat; height: number; crop: Crop; length: number; fps: number; src_in: number; speed: number }[] = [
    { name: "giocatore 9:16 1080, rallenty", format: "9:16", height: 1080, crop: { x: 0.5, follow: "player", track }, length: 4, fps: 25, src_in: 100, speed: 0.5 },
    { name: "pallone 1:1 720 con stacco", format: "1:1", height: 720, crop: { x: 0.5, follow: "ball", track, cuts: [101] }, length: 2, fps: 25, src_in: 100, speed: 1 },
    { name: "ferma al bordo 9:16 720", format: "9:16", height: 720, crop: { x: 0.01 }, length: 1, fps: 25, src_in: 100, speed: 1 },
  ];
  const made = cases.map((c) => {
    const centres = cropFrames(c.crop, c.length, c.fps, c.format, (t) => c.src_in + t * c.speed);
    return { ...c, centres, lefts: centres.map((x) => windowLeftPixels(x, c.format, c.height)) };
  });

  it("gives the same windows as the file", () => {
    if (process.env.GOLDEN_WRITE) {
      writeFileSync(file, `${JSON.stringify({ about: "F6: finestra di ritaglio per fotogramma (crop.test.ts la scrive, test_vertical_export.py la rilegge)", cases: made }, null, 1)}\n`);
    }
    expect(existsSync(file)).toBe(true);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { cases: typeof made };
    expect(made).toEqual(saved.cases);
    // The change of shot: the window jumps between two frames, it does not slide.
    const ball = made[1].lefts;
    const steps = ball.slice(1).map((x, i) => Math.abs(x - ball[i]));
    expect(Math.max(...steps)).toBeGreaterThan(100);
    expect(steps.filter((d) => d > 60)).toHaveLength(1);
    expect(made[2].lefts).toEqual([0]);
  });
});
