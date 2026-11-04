/**
 * Where the players are, pixel by pixel, so that graphics can lie on the pitch under them.
 * Same algorithm as `engine/matchmind/vision/playermask.py`, which does it for the export:
 * inside each person's box a pixel belongs to the player if it differs from the local pitch
 * colour (the median of the box's border); white pixels where the calibration says a pitch line
 * runs are dropped, unless the player is on both sides of them. Keep them in step.
 */
import { apply, type GroundView, type Mat } from "./ground";
import { keyBoth, keyPixels, KEY_HEIGHT, KEY_WIDTH, type KeyRequest } from "./pitchKey";
import { presentedTime, presentedTimeOf } from "./videoFrames";

export { presentedTime };


export const COLOR_DISTANCE = 55;
const PAD_X = 0.25;
const PAD_TOP = 0.1;
const PAD_BOTTOM = 0.06;
const MAX_GAP_S = 1;
const WORK_WIDTH = 1280;
const WORK_HEIGHT = 720;
// For a 1920 px wide frame.
const LINE_REACH = 11;
const BODY_GAP = 5;
const MIN_PIECE = 40;
const LINE_MAX_SATURATION = 110;
const LINE_MIN_VALUE = 100;
const KEY_REUSE_S = 0.2;
// On a stopped picture the engine's mask (player shapes) replaces the quick one, after this pause.
const PRECISE_AFTER_MS = 150;

export type Box = [number, number, number, number];

export interface BoxSample {
  t: number;
  cut: boolean;
  /** [track, x1, y1, x2, y2], normalised on the video frame. */
  boxes: [number, number, number, number, number][];
}

const asBox = (b: BoxSample["boxes"][number]): Box => [b[1], b[2], b[3], b[4]];

/** Boxes at time t, moved between the two nearest samples. */
export function boxesAt(samples: BoxSample[], t: number): Box[] {
  if (!samples.length) return [];
  let hi = 0;
  while (hi < samples.length && samples[hi].t < t) hi++;
  if (hi === 0) return samples[0].boxes.map(asBox);
  if (hi >= samples.length) return samples[samples.length - 1].boxes.map(asBox);
  const [a, b] = [samples[hi - 1], samples[hi]];
  const span = b.t - a.t;
  if (span > MAX_GAP_S || b.cut) return (t - a.t <= b.t - t ? a : b).boxes.map(asBox);
  const f = span > 0 ? (t - a.t) / span : 0;
  const second = new Map(b.boxes.map((x) => [x[0], x]));
  const first = new Set(a.boxes.map((x) => x[0]));
  const out: Box[] = a.boxes.map((x) => {
    const o = second.get(x[0]);
    return o ? [x[1] + (o[1] - x[1]) * f, x[2] + (o[2] - x[2]) * f, x[3] + (o[3] - x[3]) * f, x[4] + (o[4] - x[4]) * f] : asBox(x);
  });
  for (const x of b.boxes) if (!first.has(x[0])) out.push(asBox(x));
  return out;
}

function median(values: number[]): number {
  const sorted = values.sort((p, q) => p - q);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function diskOffsets(radius: number): [number, number][] {
  const out: [number, number][] = [];
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) if (dx * dx + dy * dy <= radius * radius) out.push([dx, dy]);
  return out;
}

/** Closes gaps in a small boolean image: dilation, then erosion, with what is outside not counting against. */
function closed(on: Uint8Array, w: number, h: number, disk: [number, number][]): Uint8Array {
  const grown = new Uint8Array(on.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on[y * w + x]) continue;
      for (const [dx, dy] of disk) {
        const [X, Y] = [x + dx, y + dy];
        if (X >= 0 && X < w && Y >= 0 && Y < h) grown[Y * w + X] = 1;
      }
    }
  }
  const out = new Uint8Array(on.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      out[y * w + x] = disk.every(([dx, dy]) => {
        const [X, Y] = [x + dx, y + dy];
        return X < 0 || X >= w || Y < 0 || Y >= h || grown[Y * w + X];
      }) ? 1 : 0;
    }
  }
  return out;
}

/** Without the white pitch lines; `near` are points of the lines in pixels of the frame. */
function withoutLines(frame: Uint8ClampedArray, frameW: number, player: Uint8Array, X0: number, Y0: number, w: number, h: number, near: [number, number][]) {
  const scale = frameW / 1920;
  const strip = new Uint8Array(w * h);
  const reach = diskOffsets(Math.max(2, Math.round(LINE_REACH * scale)));
  for (const [px, py] of near) {
    const [cx, cy] = [Math.trunc(px) - X0, Math.trunc(py) - Y0];
    for (const [dx, dy] of reach) {
      const [X, Y] = [cx + dx, cy + dy];
      if (X >= 0 && X < w && Y >= 0 && Y < h) strip[Y * w + X] = 1;
    }
  }
  const kept = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = y * w + x;
      if (!player[at]) continue;
      const i = ((y + Y0) * frameW + x + X0) * 4;
      const value = Math.max(frame[i], frame[i + 1], frame[i + 2]);
      const low = Math.min(frame[i], frame[i + 1], frame[i + 2]);
      const saturation = value > 0 ? ((value - low) * 255) / value : 0;
      kept[at] = strip[at] && saturation < LINE_MAX_SATURATION && value > LINE_MIN_VALUE ? 0 : 1;
    }
  }
  const whole = closed(kept, w, h, diskOffsets(Math.max(1, Math.round(BODY_GAP * scale))));
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = kept[i] || (whole[i] && player[i]) ? 1 : 0;
  // Small pieces left by the cut go away.
  const seen = new Uint8Array(w * h);
  const smallest = MIN_PIECE * scale * scale;
  for (let start = 0; start < out.length; start++) {
    if (!out[start] || seen[start]) continue;
    const piece = [start];
    let onStrip = false;
    seen[start] = 1;
    for (let n = 0; n < piece.length; n++) {
      const at = piece[n];
      if (strip[at]) onStrip = true;
      const [x, y] = [at % w, Math.floor(at / w)];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [X, Y] = [x + dx, y + dy];
          if (X < 0 || X >= w || Y < 0 || Y >= h) continue;
          const next = Y * w + X;
          if (out[next] && !seen[next]) {
            seen[next] = 1;
            piece.push(next);
          }
        }
      }
    }
    if (piece.length < smallest && onStrip) for (const at of piece) out[at] = 0;
  }
  return out;
}

/**
 * Marks as opaque in `out` (RGBA) the player's pixels of one box of `frame` (RGBA, same size).
 * The box is in pixels of the frame; `lines` are the pitch lines in pixels, when known.
 */
export function markPlayer(frame: Uint8ClampedArray, out: Uint8ClampedArray, w: number, h: number, box: Box, lines?: [number, number][]) {
  const [x1, y1, x2, y2] = box;
  const [bw, bh] = [x2 - x1, y2 - y1];
  const X0 = Math.max(0, Math.floor(x1 - PAD_X * bw));
  const X1 = Math.min(w, Math.floor(x2 + PAD_X * bw) + 1);
  const Y0 = Math.max(0, Math.floor(y1 - PAD_TOP * bh));
  const Y1 = Math.min(h, Math.floor(y2 + PAD_BOTTOM * bh) + 1);
  if (X1 - X0 < 3 || Y1 - Y0 < 3) return;
  const border: [number[], number[], number[]] = [[], [], []];
  const take = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    border[0].push(frame[i]);
    border[1].push(frame[i + 1]);
    border[2].push(frame[i + 2]);
  };
  for (let x = X0; x < X1; x++) {
    take(x, Y0);
    take(x, Y1 - 1);
  }
  for (let y = Y0; y < Y1; y++) {
    take(X0, y);
    take(X1 - 1, y);
  }
  const [r, g, b] = [median(border[0]), median(border[1]), median(border[2])];
  const [pw, ph] = [X1 - X0, Y1 - Y0];
  let player = new Uint8Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const i = ((y + Y0) * w + x + X0) * 4;
      if (Math.abs(frame[i] - r) + Math.abs(frame[i + 1] - g) + Math.abs(frame[i + 2] - b) > COLOR_DISTANCE) player[y * pw + x] = 1;
    }
  }
  const margin = (LINE_REACH * w) / 1920;
  const near = lines?.filter(([x, y]) => x > X0 - margin && x < X1 + margin && y > Y0 - margin && y < Y1 + margin);
  if (near?.length) player = withoutLines(frame, w, player, X0, Y0, pw, ph, near);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) if (player[y * pw + x]) out[((y + Y0) * w + x + X0) * 4 + 3] = 255;
  }
}

/** Reads the picture of a <video> and gives a canvas that is opaque where a graphic on the pitch must not show. */
export class PlayerMasker {
  private frame = document.createElement("canvas");
  private mask = document.createElement("canvas");
  /** What is on the mask canvas: the quick mask of a frame ("quick", with `key`) or the engine's ("precise:<address>"). */
  private shown = "";
  private key = "";
  // The pitch's chroma key costs more than the boxes: while playing it is not redone for every frame, and it is
  // kept in two versions, so that play and pause never show the other one's.
  private keyFrame = document.createElement("canvas");
  private keyEdge = document.createElement("canvas");   // the edge of the field alone: while playing, with boxes
  private keyFull = document.createElement("canvas");   // with what stands on the field: stopped, or without boxes
  private keyAt = { src: "", t: -1, has: false, edgeOnly: false };
  private keyWorker: Worker | null | undefined;
  private keyId = 0;     // only the answer to the latest request counts
  private keyBusy = false;
  private keyFor: "edge" | "full" = "edge";   // the version the request in the worker is for
  private precise: { url: string; picture: HTMLImageElement | null } | null = null;
  private preciseTimer = 0;

  constructor() {
    for (const c of [this.keyFrame, this.keyEdge, this.keyFull]) {
      c.width = KEY_WIDTH;
      c.height = KEY_HEIGHT;
    }
    for (const c of [this.frame, this.mask]) {
      c.width = WORK_WIDTH;
      c.height = WORK_HEIGHT;
    }
  }

  /** The mask for what the video shows now (16:9 frame), or null if there is no picture yet. */
  of(video: HTMLVideoElement, samples: BoxSample[], view?: GroundView | null, preciseUrl?: string | null): HTMLCanvasElement | null {
    if (video.readyState < 2 || !video.videoWidth) return null;
    const t = presentedTimeOf(video);
    const exact = this.preciseMask(video, preciseUrl);
    if (exact) return exact;
    const pitch = view?.lines ? view(t) : null;
    const key = `${video.currentSrc}:${t}:${samples.length}:${samples[0]?.t}:${!!pitch}:${video.paused}`;
    if (key === this.key && this.shown === "quick") return this.mask;
    const ctx = this.frame.getContext("2d", { willReadFrequently: true })!;
    const k = Math.min(WORK_WIDTH / video.videoWidth, WORK_HEIGHT / video.videoHeight);
    const [fw, fh] = [video.videoWidth * k, video.videoHeight * k];
    const [fx, fy] = [(WORK_WIDTH - fw) / 2, (WORK_HEIGHT - fh) / 2];
    ctx.drawImage(video, fx, fy, fw, fh);
    const data = ctx.getImageData(0, 0, WORK_WIDTH, WORK_HEIGHT).data;
    const out = new ImageData(WORK_WIDTH, WORK_HEIGHT);
    const lines = pitch && view?.lines
      ? view.lines.map(([x, y]): [number, number] => {
          const p = apply(pitch, { x, y });
          return [p.x * WORK_WIDTH, p.y * WORK_HEIGHT];
        })
      : undefined;
    const boxes = boxesAt(samples, t);
    for (const [x1, y1, x2, y2] of boxes) {
      markPlayer(data, out.data, WORK_WIDTH, WORK_HEIGHT, [fx + x1 * fw, fy + y1 * fh, fx + x2 * fw, fy + y2 * fh], lines);
    }
    const mask = this.mask.getContext("2d")!;
    mask.putImageData(out, 0, 0);
    // The calibration is in frame coordinates: it only serves the key when the video fills the frame.
    const keyCanvas = this.chromaKey(video, t, fx === 0 && fy === 0 ? pitch : null, boxes, samples.length > 0);
    if (keyCanvas) mask.drawImage(keyCanvas, fx, fy, fw, fh);
    this.key = key;
    this.shown = "quick";
    return this.mask;
  }

  /** The engine's mask for a stopped picture, once it has arrived; asked for after a short pause, once per frame. */
  private preciseMask(video: HTMLVideoElement, url?: string | null): HTMLCanvasElement | null {
    if (!url || !video.paused || video.seeking) {
      window.clearTimeout(this.preciseTimer);
      this.preciseTimer = 0;
      this.precise = null;
      return null;
    }
    if (this.precise?.url !== url) {
      window.clearTimeout(this.preciseTimer);
      const slot: { url: string; picture: HTMLImageElement | null } = { url, picture: null };
      this.precise = slot;
      this.preciseTimer = window.setTimeout(() => {
        const picture = new Image();
        picture.onload = () => {
          slot.picture = picture;
        };
        picture.src = url;
      }, PRECISE_AFTER_MS);
      return null;
    }
    const picture = this.precise.picture;
    if (!picture) return null;
    const id = `precise:${url}`;
    if (this.shown === id) return this.mask;   // drawn already: nothing changes while stopped
    const ctx = this.mask.getContext("2d")!;
    const k = Math.min(WORK_WIDTH / video.videoWidth, WORK_HEIGHT / video.videoHeight);
    const [fw, fh] = [video.videoWidth * k, video.videoHeight * k];
    ctx.clearRect(0, 0, WORK_WIDTH, WORK_HEIGHT);
    ctx.drawImage(picture, (WORK_WIDTH - fw) / 2, (WORK_HEIGHT - fh) / 2, fw, fh);
    this.shown = id;
    return this.mask;
  }

  /**
   * The key's canvas to put on the mask, refreshed if it is time; null when the frame has no pitch to speak of.
   * While playing it is not redone at every frame: what stands on the field would leave a trail behind the runners,
   * so with boxes to show them only the edge of the field is kept, which moves slowly. Stopped, both versions come
   * from one run on the page; playing, the edge comes from a worker, and until its answer the last one stands, which
   * after a pause is the one of that very frame.
   */
  private chromaKey(video: HTMLVideoElement, t: number, pitch: Mat | null, boxes: Box[], hasBoxes: boolean): HTMLCanvasElement | null {
    const src = video.currentSrc;
    const edgeOnly = !video.paused && hasBoxes;
    const current = () => (this.keyAt.has ? (edgeOnly ? this.keyEdge : this.keyFull) : null);
    const sameKind = src === this.keyAt.src && edgeOnly === this.keyAt.edgeOnly;
    if (!video.paused && sameKind && Math.abs(t - this.keyAt.t) < KEY_REUSE_S) return current();
    const worker = video.paused ? null : this.worker();
    if (worker && this.keyBusy) return src === this.keyAt.src ? current() : null;
    const ctx = this.keyFrame.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(video, 0, 0, KEY_WIDTH, KEY_HEIGHT);
    const frame = ctx.getImageData(0, 0, KEY_WIDTH, KEY_HEIGHT).data;
    const id = ++this.keyId;
    if (worker) {
      // Done away from the page: until the answer the mask keeps what it has.
      this.keyAt = { src, t, has: src === this.keyAt.src && this.keyAt.has, edgeOnly };
      this.keyBusy = true;
      this.keyFor = edgeOnly ? "edge" : "full";
      const request: KeyRequest = { id, frame: frame.buffer as ArrayBuffer, pitch, boxes, edgeOnly };
      worker.postMessage(request, [request.frame]);
      return current();
    }
    if (video.paused) {
      const both = keyBoth(frame, pitch, boxes);
      this.keyAt = { src, t, has: !!both, edgeOnly };
      if (both) {
        this.keyEdge.getContext("2d")!.putImageData(new ImageData(both.edge, KEY_WIDTH, KEY_HEIGHT), 0, 0);
        this.keyFull.getContext("2d")!.putImageData(new ImageData(both.full, KEY_WIDTH, KEY_HEIGHT), 0, 0);
      }
      return current();
    }
    // Playing, with no worker to give it to: the one version that is wanted.
    const pixels = keyPixels(frame, pitch, boxes, edgeOnly);
    this.keyAt = { src, t, has: !!pixels, edgeOnly };
    if (pixels) (edgeOnly ? this.keyEdge : this.keyFull).getContext("2d")!.putImageData(new ImageData(pixels, KEY_WIDTH, KEY_HEIGHT), 0, 0);
    return current();
  }

  /** The worker of the key; null where it cannot start, and the key is then done on the page. */
  private worker(): Worker | null {
    if (this.keyWorker !== undefined) return this.keyWorker;
    try {
      const worker = new Worker(new URL("./pitchKey.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<{ id: number; pixels: ArrayBuffer | null }>) => {
        this.keyBusy = false;
        if (data.id !== this.keyId) return;
        this.keyAt = { ...this.keyAt, has: !!data.pixels };
        if (data.pixels) {
          const canvas = this.keyFor === "edge" ? this.keyEdge : this.keyFull;
          canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(data.pixels), KEY_WIDTH, KEY_HEIGHT), 0, 0);
        }
      };
      worker.onerror = () => {
        this.keyWorker = null;
        this.keyBusy = false;
      };
      this.keyWorker = worker;
    } catch {
      this.keyWorker = null;
    }
    return this.keyWorker;
  }
}
