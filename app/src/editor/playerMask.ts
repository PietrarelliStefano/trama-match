/**
 * Where the players are, pixel by pixel, so that graphics can lie on the pitch under them.
 * Same algorithm as `engine/trama_match/vision/playermask.py`, which does it for the export:
 * inside each person's box a pixel belongs to the player if it differs from the local pitch
 * colour (the median of the box's border); white pixels where the calibration says a pitch line
 * runs are dropped, unless the player is on both sides of them. Keep them in step: the common golden test
 * (`goldenMasks.test.ts`, `tests/golden-masks/`) fails when the two give different pixels; OpenCV's own
 * operations (HSV, elliptic kernels, rounding) are repeated exactly in `opencv.ts`.
 */
import { apply, type GroundView, type Mat } from "./ground";
import { circle, ellipse, saturationOf, type Kernel } from "./opencv";
import { keyBoth, KEY_HEIGHT, KEY_WIDTH, type KeyRequest } from "./pitchKey";
import { presentedTime, presentedTimeOf } from "./videoFrames";

export { presentedTime };


export const COLOR_DISTANCE = 55;
// What was player in the frame before stays so down to here: a pixel near the threshold does not blink.
const KEEP_DISTANCE = 35;
// A piece of the box this much smaller than its largest is a speck of noise.
const MIN_SPECK = 0.08;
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
const PRECISE_AFTER_MS = 350;
// Frames further apart than this have nothing to hand on to each other.
const KEEP_GAP_S = 0.2;
// From frame to frame the mask moves with its player: what becomes player shows at once, so that a graphic never lies on
// a leg, what stops being so fades. Half of what still trembles is the limbs moving: slower than this and trails appear.
const RISE = 0.8;
const FALL = 0.25;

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
  return [...tracksAt(samples, t).values()];
}

/** The boxes of `boxesAt`, by track. */
export function tracksAt(samples: BoxSample[], t: number): Map<number, Box> {
  const byTrack = (s: BoxSample) => new Map(s.boxes.map((x): [number, Box] => [x[0], asBox(x)]));
  if (!samples.length) return new Map();
  let hi = 0;
  while (hi < samples.length && samples[hi].t < t) hi++;
  if (hi === 0) return byTrack(samples[0]);
  if (hi >= samples.length) return byTrack(samples[samples.length - 1]);
  const [a, b] = [samples[hi - 1], samples[hi]];
  const span = b.t - a.t;
  if (span > MAX_GAP_S || b.cut) return byTrack(t - a.t <= b.t - t ? a : b);
  const f = span > 0 ? (t - a.t) / span : 0;
  const second = new Map(b.boxes.map((x) => [x[0], x]));
  const out = new Map<number, Box>();
  for (const x of a.boxes) {
    const o = second.get(x[0]);
    out.set(x[0], o ? [x[1] + (o[1] - x[1]) * f, x[2] + (o[2] - x[2]) * f, x[3] + (o[3] - x[3]) * f, x[4] + (o[4] - x[4]) * f] : asBox(x));
  }
  for (const x of b.boxes) if (!out.has(x[0])) out.set(x[0], asBox(x));
  return out;
}

/**
 * The mask with its noise from frame to frame taken down: around each player seen in both frames, `to` (a copy of
 * `now`) is blended with the previous mask, moved as the player moved. RGBA, alpha only; boxes normalised on the video,
 * which lies in the frame at (fx, fy) with size fw×fh. As `steadied` in the engine's `playermask.py`.
 */
export function steadyMask(now: Uint8ClampedArray, then: Uint8ClampedArray, to: Uint8ClampedArray, w: number, h: number, tracks: Map<number, Box>, before: Map<number, Box>, fx = 0, fy = 0, fw = w, fh = h) {
  for (const [track, [x1, y1, x2, y2]] of tracks) {
    const old = before.get(track);
    if (!old) continue;
    const [bw, bh] = [(x2 - x1) * fw, (y2 - y1) * fh];
    const dx = Math.round((((x1 + x2) - (old[0] + old[2])) / 2) * fw);
    const dy = Math.round((((y1 + y2) - (old[1] + old[3])) / 2) * fh);
    if (Math.abs(dx) > bw || Math.abs(dy) > bh) continue;   // not the same player: a track that jumped
    const X0 = Math.max(0, dx, Math.trunc(fx + x1 * fw - PAD_X * bw) - 2);
    const Y0 = Math.max(0, dy, Math.trunc(fy + y1 * fh - PAD_TOP * bh) - 2);
    const X1 = Math.min(w, w + dx, Math.trunc(fx + x2 * fw + PAD_X * bw) + 3);
    const Y1 = Math.min(h, h + dy, Math.trunc(fy + y2 * fh + PAD_BOTTOM * bh) + 3);
    for (let y = Y0; y < Y1; y++) {
      for (let x = X0; x < X1; x++) {
        const at = (y * w + x) * 4 + 3;
        const [a, b] = [now[at], then[((y - dy) * w + x - dx) * 4 + 3]];
        const share = a > b ? RISE : FALL;
        to[at] = a * share + b * (1 - share);
      }
    }
  }
}

function median(values: number[]): number {
  const sorted = values.sort((p, q) => p - q);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Closes gaps in a small boolean image: dilation, then erosion, with what is outside not counting against. */
function closed(on: Uint8Array, w: number, h: number, disk: Kernel): Uint8Array {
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
  // A filled cv2.circle in the export.
  const reach = circle(Math.max(2, Math.round(LINE_REACH * scale)));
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
      const saturation = saturationOf(frame[i], frame[i + 1], frame[i + 2]);
      kept[at] = strip[at] && saturation < LINE_MAX_SATURATION && value > LINE_MIN_VALUE ? 0 : 1;
    }
  }
  // cv2.MORPH_CLOSE with an elliptic kernel in the export.
  const whole = closed(kept, w, h, ellipse(Math.max(1, Math.round(BODY_GAP * scale))));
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

/** Only the sizeable pieces: isolated specks come and go at each frame around the body. */
export function withoutSpecks(on: Uint8Array, w: number, h: number): Uint8Array {
  const labels = new Int32Array(on.length);
  const areas: number[] = [0];
  const stack: number[] = [];
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || labels[start]) continue;
    const label = areas.length;
    let area = 0;
    labels[start] = label;
    stack.push(start);
    while (stack.length) {
      const at = stack.pop()!;
      area++;
      const [x, y] = [at % w, Math.trunc(at / w)];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [X, Y] = [x + dx, y + dy];
          if (X < 0 || X >= w || Y < 0 || Y >= h) continue;
          const n = Y * w + X;
          if (on[n] && !labels[n]) {
            labels[n] = label;
            stack.push(n);
          }
        }
      }
    }
    areas.push(area);
  }
  if (areas.length <= 2) return on;
  const least = Math.max(1, MIN_SPECK * Math.max(...areas));
  const out = new Uint8Array(on.length);
  for (let i = 0; i < on.length; i++) if (labels[i] && areas[labels[i]] >= least) out[i] = 1;
  return out;
}

/** Softens the edges in a rectangle of an RGBA mask (the export blurs its mask the same way): a hard edge crawls on a bright graphic. */
export function softenEdges(from: Uint8ClampedArray, to: Uint8ClampedArray, w: number, h: number, X0: number, Y0: number, X1: number, Y1: number) {
  for (let y = Math.max(0, Y0); y < Math.min(h, Y1); y++) {
    for (let x = Math.max(0, X0); x < Math.min(w, X1); x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [X, Y] = [x + dx, y + dy];
          if (X >= 0 && X < w && Y >= 0 && Y < h) sum += from[(Y * w + X) * 4 + 3] * (dx && dy ? 1 : dx || dy ? 2 : 4);
        }
      }
      to[(y * w + x) * 4 + 3] = sum / 16;
    }
  }
}

/**
 * Marks as opaque in `out` (RGBA) the player's pixels of one box of `frame` (RGBA, same size).
 * The box is in pixels of the frame; `lines` are the pitch lines in pixels, when known.
 */
export function markPlayer(frame: Uint8ClampedArray, out: Uint8ClampedArray, w: number, h: number, box: Box, lines?: [number, number][], previous?: Uint8ClampedArray | null) {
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
      const distance = Math.abs(frame[i] - r) + Math.abs(frame[i + 1] - g) + Math.abs(frame[i + 2] - b);
      if (distance > COLOR_DISTANCE || (previous && previous[i + 3] > 127 && distance > KEEP_DISTANCE)) player[y * pw + x] = 1;
    }
  }
  const margin = (LINE_REACH * w) / 1920;
  const near = lines?.filter(([x, y]) => x > X0 - margin && x < X1 + margin && y > Y0 - margin && y < Y1 + margin);
  if (near?.length) player = withoutLines(frame, w, player, X0, Y0, pw, ph, near);
  player = withoutSpecks(player, pw, ph);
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
  private keyAt = { src: "", t: -1, has: false };
  private keyWorker: Worker | null | undefined;
  private keyId = 0;     // only the answer to the latest request counts
  private keyBusy = false;
  private keepFrom: { src: string; t: number; alpha: Uint8ClampedArray; tracks: Map<number, Box> } | null = null;
  private precise: { url: string; picture: HTMLImageElement | null } | null = null;
  private preciseTimer = 0;
  private preciseLoading = false;   // one at a time: each costs the engine a frame and a run of the model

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
    const tracks = tracksAt(samples, t);
    const boxes = [...tracks.values()];
    const kept = this.keepFrom;
    const follows = kept && kept.src === video.currentSrc && t > kept.t && t - kept.t < KEEP_GAP_S ? kept : null;
    const previous = follows ? follows.alpha : null;
    const soft = new ImageData(WORK_WIDTH, WORK_HEIGHT);
    for (const [x1, y1, x2, y2] of boxes) {
      const box: Box = [fx + x1 * fw, fy + y1 * fh, fx + x2 * fw, fy + y2 * fh];
      markPlayer(data, out.data, WORK_WIDTH, WORK_HEIGHT, box, lines, previous);
    }
    for (const [x1, y1, x2, y2] of boxes) {
      const [bw, bh] = [(x2 - x1) * fw, (y2 - y1) * fh];
      softenEdges(out.data, soft.data, WORK_WIDTH, WORK_HEIGHT, Math.floor(fx + x1 * fw - PAD_X * bw) - 1, Math.floor(fy + y1 * fh - PAD_TOP * bh) - 1, Math.ceil(fx + x2 * fw + PAD_X * bw) + 2, Math.ceil(fy + y2 * fh + PAD_BOTTOM * bh) + 2);
    }
    const steady = new ImageData(new Uint8ClampedArray(soft.data), WORK_WIDTH, WORK_HEIGHT);
    if (follows) steadyMask(soft.data, follows.alpha, steady.data, WORK_WIDTH, WORK_HEIGHT, tracks, follows.tracks, fx, fy, fw, fh);
    this.keepFrom = { src: video.currentSrc, t, alpha: steady.data, tracks };
    const mask = this.mask.getContext("2d")!;
    mask.putImageData(steady, 0, 0);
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
      this.precise = { url, picture: null };
      this.preciseTimer = window.setTimeout(() => this.loadPrecise(), PRECISE_AFTER_MS);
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

  /** Asks for the wanted mask, unless one is on its way: then the latest wanted is asked for when that is back. */
  private loadPrecise() {
    const wanted = this.precise;
    if (!wanted || wanted.picture || this.preciseLoading) return;
    this.preciseLoading = true;
    const picture = new Image();
    const done = (ok: boolean) => {
      this.preciseLoading = false;
      if (ok) wanted.picture = picture;
      if (this.precise && this.precise !== wanted) this.loadPrecise();
    };
    picture.onload = () => done(true);
    picture.onerror = () => done(false);
    picture.src = wanted.url;
  }

  /**
   * The key's canvas to put on the mask, refreshed if it is time; null when the frame has no pitch to speak of.
   * While playing it is not redone at every frame: what stands on the field would leave a trail behind the runners,
   * so with boxes to show them only the edge of the field is kept, which moves slowly. Both versions come from one
   * run, away from the page: on it a run costs 80 ms and more, and scrubbing would stumble. Until the answer the
   * last one stands, and a stopped picture is redone when it comes.
   */
  private chromaKey(video: HTMLVideoElement, t: number, pitch: Mat | null, boxes: Box[], hasBoxes: boolean): HTMLCanvasElement | null {
    const src = video.currentSrc;
    const edgeOnly = !video.paused && hasBoxes;
    const current = () => (this.keyAt.has ? (edgeOnly ? this.keyEdge : this.keyFull) : null);
    const near = src === this.keyAt.src && (video.paused ? t === this.keyAt.t : Math.abs(t - this.keyAt.t) < KEY_REUSE_S);
    if (near) return current();
    const worker = this.worker();
    if (worker && this.keyBusy) return src === this.keyAt.src ? current() : null;
    const ctx = this.keyFrame.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(video, 0, 0, KEY_WIDTH, KEY_HEIGHT);
    const frame = ctx.getImageData(0, 0, KEY_WIDTH, KEY_HEIGHT).data;
    const id = ++this.keyId;
    if (worker) {
      this.keyAt = { src, t, has: src === this.keyAt.src && this.keyAt.has };
      this.keyBusy = true;
      const request: KeyRequest = { id, frame: frame.buffer as ArrayBuffer, pitch, boxes };
      worker.postMessage(request, [request.frame]);
      return current();
    }
    const both = keyBoth(frame, pitch, boxes);
    this.keyAt = { src, t, has: !!both };
    if (both) this.putKey(both.edge, both.full);
    return current();
  }

  private putKey(edge: Uint8ClampedArray, full: Uint8ClampedArray) {
    this.keyEdge.getContext("2d")!.putImageData(new ImageData(edge, KEY_WIDTH, KEY_HEIGHT), 0, 0);
    this.keyFull.getContext("2d")!.putImageData(new ImageData(full, KEY_WIDTH, KEY_HEIGHT), 0, 0);
  }

  /** Stops the key's worker; the masker can still be used afterwards (a new worker starts when needed). */
  dispose(): void {
    this.keyWorker?.terminate();
    this.keyWorker = undefined;
    this.keyBusy = false;
  }

  /** The worker of the key; null where it cannot start, and the key is then done on the page. */
  private worker(): Worker | null {
    if (this.keyWorker !== undefined) return this.keyWorker;
    try {
      const worker = new Worker(new URL("./pitchKey.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<{ id: number; edge: ArrayBuffer | null; full: ArrayBuffer | null }>) => {
        this.keyBusy = false;
        if (data.id !== this.keyId) return;
        this.keyAt = { ...this.keyAt, has: !!data.edge };
        if (data.edge && data.full) this.putKey(new Uint8ClampedArray(data.edge), new Uint8ClampedArray(data.full));
        this.key = "";   // the mask is put together again with this key at the next drawing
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
