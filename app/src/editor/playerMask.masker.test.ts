/**
 * The preview's mask on a pretend page: a video that presents one frame at a time, canvases that remember
 * what was drawn on them. What it checks is the timing, not the pixels: how often the mask is made, which
 * key is on it after play and pause, how often the precise mask is drawn.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEY_HEIGHT as KH, KEY_WIDTH as KW } from "./pitchKey";
import { PlayerMasker, presentedTime, type BoxSample } from "./playerMask";

interface Call {
  op: "put" | "draw";
  canvas: FakeCanvas;
  from?: unknown;
}

class FakeCanvas {
  constructor(public width = 0, public height = 0, public log: Call[] = []) {}
  getContext() {
    const canvas = this;
    return {
      drawImage: (from: unknown) => canvas.log.push({ op: "draw", canvas, from }),
      putImageData: () => canvas.log.push({ op: "put", canvas }),
      clearRect: () => undefined,
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: w === KW && h === KH ? grassFrame() : new Uint8ClampedArray(w * h * 4) }),
    };
  }
}

/** Stands above, grass below, one player: the key finds a pitch, with something standing on it. */
function grassFrame(): Uint8ClampedArray {
  const out = new Uint8ClampedArray(KW * KH * 4);
  for (let y = 0; y < KH; y++) {
    for (let x = 0; x < KW; x++) {
      const c = y < 150 ? [60, 40, 45] : x % 120 < 60 ? [58, 110, 50] : [70, 130, 60];
      if (x >= 300 && x < 318 && y >= 250 && y < 295) [c[0], c[1], c[2]] = [245, 236, 0];
      out.set([...c, 255], (y * KW + x) * 4);
    }
  }
  return out;
}

class FakeVideo {
  readyState = 4;
  videoWidth = 1920;
  videoHeight = 1080;
  currentSrc = "a.mp4";
  paused = true;
  seeking = false;
  currentTime = 10;
  private callback: ((now: number, meta: { mediaTime: number }) => void) | null = null;
  requestVideoFrameCallback(cb: (now: number, meta: { mediaTime: number }) => void) {
    this.callback = cb;
    return 1;
  }
  /** The browser shows a new frame: the callback learns its time, and `currentTime` is somewhere around it. */
  present(mediaTime: number, currentTime = mediaTime) {
    this.currentTime = currentTime;
    const cb = this.callback;
    this.callback = null;
    cb?.(0, { mediaTime });
  }
}

const samples: BoxSample[] = [
  { t: 0, cut: false, boxes: [[1, 0.30, 0.45, 0.33, 0.55]] },
  { t: 100, cut: false, boxes: [[1, 0.50, 0.45, 0.53, 0.55]] },
];

let canvases: FakeCanvas[] = [];
beforeEach(() => {
  canvases = [];
  const g = globalThis as Record<string, unknown>;
  g.document = { createElement: () => { const c = new FakeCanvas(); canvases.push(c); return c; } };
  g.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  g.ImageData = class { constructor(public data: Uint8ClampedArray | number, public width: number, public height?: number) { if (typeof data === "number") this.data = new Uint8ClampedArray(data * (width as number) * 4); } };
});
afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  delete g.document;
  delete g.window;
  delete g.ImageData;
});

const asVideo = (v: FakeVideo) => v as unknown as HTMLVideoElement;
/** How many times the quick mask was made: it is the only thing put on the 1280×720 canvas. */
const madeMasks = () => canvases.filter((c) => c.width === 1280).reduce((n, c) => n + c.log.filter((e) => e.op === "put").length, 0);

describe("la maschera dell'anteprima", () => {
  it("il tempo del fotogramma mostrato vince su currentTime, se vicino", () => {
    expect(presentedTime(10.04, 10.083)).toBe(10.04);
    expect(presentedTime(2, 10)).toBe(10);          // an old callback: the clock is what counts
    expect(presentedTime(undefined, 10)).toBe(10);
  });

  it("la fa una volta per fotogramma, non a ogni ridisegno", () => {
    const masker = new PlayerMasker();
    const video = new FakeVideo();
    video.paused = false;
    masker.of(asVideo(video), samples);   // the first look: it asks the browser to say which frames it shows
    video.present(10);
    masker.of(asVideo(video), samples);
    // Four redraws of the page, the video's clock moving between them, but still the same frame.
    for (const dt of [0.004, 0.012, 0.02, 0.03]) {
      video.currentTime = 10 + dt;
      masker.of(asVideo(video), samples);
    }
    expect(madeMasks()).toBe(1);
    video.present(10.04);
    masker.of(asVideo(video), samples);
    masker.of(asVideo(video), samples);
    expect(madeMasks()).toBe(2);
  });

  it("senza il callback dei fotogrammi usa l'orologio del video", () => {
    const masker = new PlayerMasker();
    const video = new FakeVideo();
    (video as unknown as { requestVideoFrameCallback?: unknown }).requestVideoFrameCallback = undefined;
    video.paused = false;
    masker.of(asVideo(video), samples);
    video.currentTime = 10.04;
    masker.of(asVideo(video), samples);
    expect(madeMasks()).toBe(2);
  });

  it("al play compare subito il key del solo bordo, non il vecchio con le persone", () => {
    const masker = new PlayerMasker();
    const video = new FakeVideo();
    video.present(10);
    masker.of(asVideo(video), samples);                 // paused: the key with what stands on the field
    const made = canvases.filter((c) => c.width === KW && c.log.some((e) => e.op === "put"));
    expect(made).toHaveLength(2);                        // both versions were made, from one run of the key
    const mask = canvases.find((c) => c.width === 1280 && c.log.some((e) => e.op === "put"))!;
    const composited = () => mask.log.filter((e) => e.op === "draw" && (e.from as FakeCanvas).width === KW).map((e) => e.from as FakeCanvas);
    const pausedKey = composited().at(-1)!;
    video.paused = false;
    video.present(10.04);
    masker.of(asVideo(video), samples);
    const playingKey = composited().at(-1)!;
    expect(pausedKey).toBe(made[1]);                     // stopped: the one with what stands on the field
    expect(playingKey).toBe(made[0]);                    // playing: the edge alone, from that very frame, at once
  });

  it("alla pausa il key torna completo", () => {
    const masker = new PlayerMasker();
    const video = new FakeVideo();
    video.paused = false;
    video.present(10);
    masker.of(asVideo(video), samples);
    video.paused = true;
    video.present(10.04);
    masker.of(asVideo(video), samples);
    const mask = canvases.find((c) => c.width === 1280 && c.log.some((e) => e.op === "put"))!;
    const used = mask.log.filter((e) => e.op === "draw" && (e.from as FakeCanvas).width === KW).map((e) => e.from as FakeCanvas);
    expect(new Set(used).size).toBe(2);                  // the edge while it played, the full one once stopped
  });

  it("a video fermo non ridisegna la maschera precisa a ogni ridisegno", () => {
    const masker = new PlayerMasker();
    const video = new FakeVideo();
    video.present(10);
    const timers: (() => void)[] = [];
    (globalThis as Record<string, unknown>).window = { setTimeout: (f: () => void) => timers.push(f), clearTimeout: () => undefined };
    const images: { onload: () => void }[] = [];
    (globalThis as Record<string, unknown>).Image = class { onload = () => undefined; set src(_: string) { images.push(this); } };
    masker.of(asVideo(video), samples, null, "/front-mask?t=10");
    timers.forEach((t) => t());
    images.forEach((i) => i.onload());
    const mask = canvases.find((c) => c.width === 1280)!;
    const precise = () => mask.log.filter((e) => e.op === "draw" && !(e.from instanceof FakeCanvas)).length;
    masker.of(asVideo(video), samples, null, "/front-mask?t=10");
    const first = precise();
    for (let i = 0; i < 20; i++) masker.of(asVideo(video), samples, null, "/front-mask?t=10");
    expect(first).toBe(1);
    expect(precise()).toBe(1);
    delete (globalThis as Record<string, unknown>).Image;
  });
});
