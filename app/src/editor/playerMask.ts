/**
 * Where the players are, pixel by pixel, so that graphics can lie on the pitch under them.
 * Same algorithm as `engine/matchmind/vision/playermask.py`, which does it for the export:
 * inside each person's box a pixel belongs to the player if it differs from the local pitch
 * colour (the median of the box's border). Keep them in step.
 */

export const COLOR_DISTANCE = 55;
const PAD_X = 0.25;
const PAD_TOP = 0.1;
const PAD_BOTTOM = 0.06;
const MAX_GAP_S = 1;
const WORK_WIDTH = 1280;
const WORK_HEIGHT = 720;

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

/**
 * Marks as opaque in `out` (RGBA) the player's pixels of one box of `frame` (RGBA, same size).
 * The box is in pixels of the frame.
 */
export function markPlayer(frame: Uint8ClampedArray, out: Uint8ClampedArray, w: number, h: number, box: Box) {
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
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      const i = (y * w + x) * 4;
      if (Math.abs(frame[i] - r) + Math.abs(frame[i + 1] - g) + Math.abs(frame[i + 2] - b) > COLOR_DISTANCE) out[i + 3] = 255;
    }
  }
}

/** Reads the picture of a <video> and gives a canvas that is opaque on the players. */
export class PlayerMasker {
  private frame = document.createElement("canvas");
  private mask = document.createElement("canvas");
  private key = "";

  constructor() {
    for (const c of [this.frame, this.mask]) {
      c.width = WORK_WIDTH;
      c.height = WORK_HEIGHT;
    }
  }

  /** The mask for what the video shows now (16:9 frame), or null if there is no picture yet. */
  of(video: HTMLVideoElement, samples: BoxSample[]): HTMLCanvasElement | null {
    if (video.readyState < 2 || !video.videoWidth) return null;
    const key = `${video.currentSrc}:${video.currentTime}:${samples.length}:${samples[0]?.t}`;
    if (key === this.key) return this.mask;
    const ctx = this.frame.getContext("2d", { willReadFrequently: true })!;
    const k = Math.min(WORK_WIDTH / video.videoWidth, WORK_HEIGHT / video.videoHeight);
    const [fw, fh] = [video.videoWidth * k, video.videoHeight * k];
    const [fx, fy] = [(WORK_WIDTH - fw) / 2, (WORK_HEIGHT - fh) / 2];
    ctx.drawImage(video, fx, fy, fw, fh);
    const data = ctx.getImageData(0, 0, WORK_WIDTH, WORK_HEIGHT).data;
    const out = new ImageData(WORK_WIDTH, WORK_HEIGHT);
    for (const [x1, y1, x2, y2] of boxesAt(samples, video.currentTime)) {
      markPlayer(data, out.data, WORK_WIDTH, WORK_HEIGHT, [fx + x1 * fw, fy + y1 * fh, fx + x2 * fw, fy + y2 * fh]);
    }
    this.mask.getContext("2d")!.putImageData(out, 0, 0);
    this.key = key;
    return this.mask;
  }
}
