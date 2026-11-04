/**
 * Chroma key of the pitch: what is grass, where the field ends and what stands on it, without any analysis.
 * Same algorithm as `engine/matchmind/vision/pitchkey.py`, which does it for the export: keep them in step.
 * No fixed green: the frame's own grass colour comes first, then the colour around each pixel.
 * The field is the pitch's outline when the calibration knows it, as the grass's colour wobbles and climbs
 * green boards; what stands on it is only what is shaped like a person, and inside the analysis's boxes
 * the key says nothing: lines, shadows and patches of grass flickered in front of the graphic.
 */
import type { Mat } from "./ground";

export const KEY_WIDTH = 960;
export const KEY_HEIGHT = 540;
const SMALL = 4;
const HUE_MIN = 25;
const HUE_MAX = 95;
const SAT_MIN = 35;
const VAL_MIN = 35;
const MIN_GRASS = 0.3;
const HUE_MARGIN = 3;
const PEAK_SHARE = 0.9;
// Most of real grass is in a narrow band of hues: measured at most 28 on whole matches, 60 or more on a coloured test picture.
const CORE_SHARE = 0.7;
const MAX_CORE_BAND = 40;
const VAL_SHADOW = 0.55;
const SAT_SHADOW = 0.6;
const CLOSE_SMALL = 3;
const OPEN_SMALL = 5;
const BLOCK = 24;
const MIN_BLOCK_GRASS = 0.25;
export const KEY_COLOR_DISTANCE = 55;
const MIN_AREA = 28;
const LINE_SAT = 110;
const LINE_LONG = 5;
const LINE_VAL = 90;
const LINE_WIDTH = 2;
const LINE_MEAN_WIDTH = 3;
const BODY_MIN_HEIGHT = 14;
const BODY_MAX_HEIGHT = 140;
const BODY_MAX_WIDTH = 70;
const BODY_MIN_RATIO = 1.1;
const BODY_MIN_FILL = 0.3;
const FIELD_MARGIN = 1.5;
const EDGE_CLOSE = 2;
const BOX_MARGIN = 6;

type Disk = [number, number][];

function disk(radius: number): Disk {
  const out: Disk = [];
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) if (dx * dx + dy * dy <= radius * radius) out.push([dx, dy]);
  return out;
}

function dilate(on: Uint8Array, w: number, h: number, d: Disk): Uint8Array {
  const out = new Uint8Array(on.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on[y * w + x]) continue;
      for (const [dx, dy] of d) {
        const [X, Y] = [x + dx, y + dy];
        if (X >= 0 && X < w && Y >= 0 && Y < h) out[Y * w + X] = 1;
      }
    }
  }
  return out;
}

/** What is outside the image does not count against, as in OpenCV. */
function erode(on: Uint8Array, w: number, h: number, d: Disk): Uint8Array {
  const out = new Uint8Array(on.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on[y * w + x]) continue;
      let all = 1;
      for (const [dx, dy] of d) {
        const [X, Y] = [x + dx, y + dy];
        if (X >= 0 && X < w && Y >= 0 && Y < h && !on[Y * w + X]) {
          all = 0;
          break;
        }
      }
      out[y * w + x] = all;
    }
  }
  return out;
}

/** Writes hue (0..179), saturation and value (0..255) as OpenCV gives them. No tuples: this runs for every pixel. */
function writeHsv(out: Uint8Array, at: number, r: number, g: number, b: number) {
  const v = r > g ? (r > b ? r : b) : g > b ? g : b;
  const low = r < g ? (r < b ? r : b) : g < b ? g : b;
  const c = v - low;
  out[at + 2] = v;
  if (c === 0) {
    out[at] = 0;
    out[at + 1] = 0;
    return;
  }
  let h = (v === r ? (g - b) / c : v === g ? 2 + (b - r) / c : 4 + (r - g) / c) * 30;
  if (h < 0) h += 180;
  out[at] = Math.round(h) % 180;
  out[at + 1] = Math.round((255 * c) / v);
}

export interface GrassModel {
  hueLo: number;
  hueHi: number;
  satLo: number;
  valLo: number;
}

function percentile5(values: number[]): number {
  values.sort((a, b) => a - b);
  const at = (values.length - 1) * 0.05;
  const lo = Math.floor(at);
  return values[lo] + (values[Math.min(lo + 1, values.length - 1)] - values[lo]) * (at - lo);
}

/** The narrowest band around the peak, grown towards the fuller side, that holds `wanted` pixels. */
function band(hist: Int32Array, wanted: number): [number, number] {
  let peak = HUE_MIN;
  for (let h = HUE_MIN; h <= HUE_MAX; h++) if (hist[h] > hist[peak]) peak = h;
  let [lo, hi, held] = [peak, peak, hist[peak]];
  while (held < wanted) {
    const left = lo > HUE_MIN ? hist[lo - 1] : -1;
    const right = hi < HUE_MAX ? hist[hi + 1] : -1;
    if (left >= right) {
      lo--;
      held += left;
    } else {
      hi++;
      held += right;
    }
  }
  return [lo, hi];
}

/** The grass colour of a frame, from [h, s, v] triples; null when there is not enough grass. */
export function grassModel(hsv: Uint8Array): GrassModel | null {
  const size = hsv.length / 3;
  const hist = new Int32Array(180);
  let count = 0;
  for (let i = 0; i < size; i++) {
    const [h, s, v] = [hsv[i * 3], hsv[i * 3 + 1], hsv[i * 3 + 2]];
    if (h >= HUE_MIN && h <= HUE_MAX && s >= SAT_MIN && v >= VAL_MIN) {
      hist[h]++;
      count++;
    }
  }
  if (count < MIN_GRASS * size) return null;
  const [coreLo, coreHi] = band(hist, CORE_SHARE * count);
  if (coreHi - coreLo > MAX_CORE_BAND) return null;
  const [lo, hi] = band(hist, PEAK_SHARE * count);
  const [sats, vals]: [number[], number[]] = [[], []];
  for (let i = 0; i < size; i++) {
    const [h, s, v] = [hsv[i * 3], hsv[i * 3 + 1], hsv[i * 3 + 2]];
    if (h >= lo && h <= hi && s >= SAT_MIN && v >= VAL_MIN) {
      sats.push(s);
      vals.push(v);
    }
  }
  return {
    hueLo: Math.max(0, lo - HUE_MARGIN),
    hueHi: Math.min(179, hi + HUE_MARGIN),
    satLo: Math.max(SAT_MIN >> 1, Math.trunc(percentile5(sats) * SAT_SHADOW)),
    valLo: Math.max(VAL_MIN >> 1, Math.trunc(percentile5(vals) * VAL_SHADOW)),
  };
}

function isGrass(hsv: Uint8Array, i: number, m: GrassModel): boolean {
  return hsv[i * 3] >= m.hueLo && hsv[i * 3] <= m.hueHi && hsv[i * 3 + 1] >= m.satLo && hsv[i * 3 + 2] >= m.valLo;
}

/** The largest piece of `on`, with its holes filled. */
function filledLargest(on: Uint8Array, w: number, h: number): Uint8Array {
  const labels = new Int32Array(on.length);
  let [best, bestArea, next] = [0, 0, 0];
  const stack: number[] = [];
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || labels[start]) continue;
    next++;
    let area = 0;
    labels[start] = next;
    stack.push(start);
    while (stack.length) {
      const at = stack.pop()!;
      area++;
      const [x, y] = [at % w, Math.trunc(at / w)];
      for (const n of [x > 0 ? at - 1 : -1, x < w - 1 ? at + 1 : -1, y > 0 ? at - w : -1, y < h - 1 ? at + w : -1]) {
        if (n >= 0 && on[n] && !labels[n]) {
          labels[n] = next;
          stack.push(n);
        }
      }
    }
    if (area > bestArea) [best, bestArea] = [next, area];
  }
  // What the outside reaches without crossing the piece is not a hole.
  const outside = new Uint8Array(on.length);
  const push = (at: number) => {
    if (labels[at] !== best && !outside[at]) {
      outside[at] = 1;
      stack.push(at);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const at = stack.pop()!;
    const [x, y] = [at % w, Math.trunc(at / w)];
    if (x > 0) push(at - 1);
    if (x < w - 1) push(at + 1);
    if (y > 0) push(at - w);
    if (y < h - 1) push(at + w);
  }
  const out = new Uint8Array(on.length);
  if (best) for (let i = 0; i < out.length; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/** The grass colour around each pixel, RGB: mown stripes and shadows change it across the frame. */
function localGrass(rgba: Uint8ClampedArray, grass: Uint8Array, field: Uint8Array, w: number, h: number): Float32Array {
  const [rows, cols] = [Math.trunc(h / BLOCK) + 1, Math.trunc(w / BLOCK) + 1];
  const sums = new Float64Array(rows * cols * 3);
  const counts = new Float64Array(rows * cols);
  for (let y = 0; y < h; y++) {
    const row = Math.trunc(y / BLOCK) * cols;
    for (let x = 0; x < w; x++) {
      const at = y * w + x;
      if (!grass[at]) continue;
      const block = row + Math.trunc(x / BLOCK);
      counts[block]++;
      for (let c = 0; c < 3; c++) sums[block * 3 + c] += rgba[at * 4 + c];
    }
  }
  const colours = new Float64Array(rows * cols * 3);
  let known = new Uint8Array(rows * cols);
  let missing = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] >= MIN_BLOCK_GRASS * BLOCK * BLOCK) {
      known[i] = 1;
      for (let c = 0; c < 3; c++) colours[i * 3 + c] = sums[i * 3 + c] / counts[i];
    } else missing++;
  }
  // Blocks without grass take the average of the known ones around them, until all are filled.
  while (missing > 0 && missing < counts.length) {
    const nextKnown = known.slice();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (known[i]) continue;
        const sum = [0, 0, 0];
        let n = 0;
        for (let a = Math.max(0, r - 1); a <= Math.min(rows - 1, r + 1); a++) {
          for (let b = Math.max(0, c - 1); b <= Math.min(cols - 1, c + 1); b++) {
            const j = a * cols + b;
            if (!known[j]) continue;
            for (let k = 0; k < 3; k++) sum[k] += colours[j * 3 + k];
            n++;
          }
        }
        if (n) {
          for (let k = 0; k < 3; k++) colours[i * 3 + k] = sum[k] / n;
          nextKnown[i] = 1;
          missing--;
        }
      }
    }
    known = nextKnown;
  }
  // Each block's colour holds at its centre, and blends towards the next.
  const out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(Math.max((y + 0.5) / BLOCK - 0.5, 0), rows - 1);
    const r0 = Math.trunc(gy);
    const fy = gy - r0;
    const r1 = Math.min(r0 + 1, rows - 1);
    for (let x = 0; x < w; x++) {
      const gx = Math.min(Math.max((x + 0.5) / BLOCK - 0.5, 0), cols - 1);
      if (!field[y * w + x]) continue; // only what stands on the field needs it
      const c0 = Math.trunc(gx);
      const fx = gx - c0;
      const c1 = Math.min(c0 + 1, cols - 1);
      for (let k = 0; k < 3; k++) {
        const top = colours[(r0 * cols + c0) * 3 + k] * (1 - fx) + colours[(r0 * cols + c1) * 3 + k] * fx;
        const bottom = colours[(r1 * cols + c0) * 3 + k] * (1 - fx) + colours[(r1 * cols + c1) * 3 + k] * fx;
        out[(y * w + x) * 3 + k] = top * (1 - fy) + bottom * fy;
      }
    }
  }
  return out;
}

/** Pieces of the foreground shaped like a person: lines (thin on average, whatever their colour), shadows and specks go away. */
function keepBodies(on: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(on.length);
  const seen = new Uint8Array(on.length);
  const stack: number[] = [];
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || seen[start]) continue;
    const piece: number[] = [];
    let [x0, x1, y0, y1] = [w, 0, h, 0];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const at = stack.pop()!;
      piece.push(at);
      const [x, y] = [at % w, Math.trunc(at / w)];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [X, Y] = [x + dx, y + dy];
          if (X < 0 || X >= w || Y < 0 || Y >= h) continue;
          const n = Y * w + X;
          if (on[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    const [pw, ph] = [x1 - x0 + 1, y1 - y0 + 1];
    const person = piece.length >= MIN_AREA && piece.length / Math.max(pw, ph) >= LINE_MEAN_WIDTH && ph >= BODY_MIN_HEIGHT && ph <= BODY_MAX_HEIGHT
      && pw <= BODY_MAX_WIDTH && ph >= pw * BODY_MIN_RATIO && piece.length / (pw * ph) >= BODY_MIN_FILL;
    if (person) for (const at of piece) out[at] = 1;
  }
  return out;
}

/** The pitch's outline with a margin, from metres → frame 0..1. */
export function fieldFromPitch(pitch: Mat, w: number, h: number): Uint8Array {
  const [x0, y0, x1, y1] = [-FIELD_MARGIN, -FIELD_MARGIN, 105 + FIELD_MARGIN, 68 + FIELD_MARGIN];
  const points: [number, number][] = [];
  const add = (x: number, y: number) => {
    // A corner behind the camera does not project: only that piece is lost.
    const d = pitch[6] * x + pitch[7] * y + pitch[8];
    if (d > 1e-6) points.push([((pitch[0] * x + pitch[1] * y + pitch[2]) / d) * w, ((pitch[3] * x + pitch[4] * y + pitch[5]) / d) * h]);
  };
  const n = 40;
  for (let i = 0; i < n; i++) add(x0 + ((x1 - x0) * i) / n, y0);
  for (let i = 0; i < n; i++) add(x1, y0 + ((y1 - y0) * i) / n);
  for (let i = 0; i < n; i++) add(x1 - ((x1 - x0) * i) / n, y1);
  for (let i = 0; i < n; i++) add(x0, y1 - ((y1 - y0) * i) / n);
  const out = new Uint8Array(w * h);
  if (points.length < 3) return out;
  // Row by row, between the crossings of the outline.
  for (let y = 0; y < h; y++) {
    const row = y + 0.5;
    const cuts: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const [a, b] = [points[i], points[(i + 1) % points.length]];
      if (a[1] <= row !== b[1] <= row) cuts.push(a[0] + ((row - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    cuts.sort((p, q) => p - q);
    for (let c = 0; c + 1 < cuts.length; c += 2) {
      for (let x = Math.max(0, Math.ceil(cuts[c] - 0.5)); x < Math.min(w, Math.ceil(cuts[c + 1] - 0.5)); x++) out[y * w + x] = 1;
    }
  }
  return out;
}

/** The outline without what is not grass and reaches its edge or is wider than a person: the calibration can be
 * metres off on one side, and a graphic would climb the boards and the benches. Lines are joined over, so they do not count. */
function dropWhatIsNotPitch(outline: Uint8Array, grass: Uint8Array, w: number, h: number): void {
  const edge = disk(EDGE_CLOSE);
  const joined = erode(dilate(grass, w, h, edge), w, h, edge);
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  /** The piece from `start`, with its width; pieces reached from outside are dropped as they are found. */
  const grow = (start: number): number[] => {
    const piece: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      piece.push(i);
      const x = i % w;
      for (const n of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (n >= 0 && n < seen.length && !seen[n] && (!joined[n] || !outline[n])) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    return piece;
  };
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] || (joined[i] && outline[i])) continue;
    const piece = grow(i);
    let [lo, hi, outside] = [w, -1, false];
    for (const p of piece) {
      lo = Math.min(lo, p % w);
      hi = Math.max(hi, p % w);
      outside ||= !outline[p];
    }
    if (outside || hi - lo + 1 > BODY_MAX_WIDTH) for (const p of piece) outline[p] = 0;
  }
}

/** A pale piece much longer than its mean width is a line, however wide it gets near the camera. */
function dropLongPale(on: Uint8Array, hsv: Uint8Array, w: number, h: number) {
  const white = (i: number) => on[i] && hsv[i * 3 + 1] < LINE_SAT && hsv[i * 3 + 2] > LINE_VAL;
  const seen = new Uint8Array(on.length);
  const stack: number[] = [];
  for (let start = 0; start < on.length; start++) {
    if (seen[start] || !white(start)) continue;
    const piece: number[] = [];
    let [x0, x1, y0, y1] = [w, 0, h, 0];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const at = stack.pop()!;
      piece.push(at);
      const [x, y] = [at % w, Math.trunc(at / w)];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [X, Y] = [x + dx, y + dy];
          if (X < 0 || X >= w || Y < 0 || Y >= h) continue;
          const n = Y * w + X;
          if (!seen[n] && white(n)) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    const long = Math.max(x1 - x0 + 1, y1 - y0 + 1);
    if (long * long >= LINE_LONG * piece.length) for (const at of piece) on[at] = 0;
  }
}

export interface PitchKey {
  /** The grass with what stands on it. */
  field: Uint8Array;
  /** What is on the field and is not grass or a pitch line. */
  foreground: Uint8Array;
}

/** Key of an RGBA frame of KEY_WIDTH × KEY_HEIGHT; null when it has no pitch to speak of (a close-up, the stands). */
export function pitchKey(rgba: Uint8ClampedArray, w = KEY_WIDTH, h = KEY_HEIGHT, pitch: Mat | null = null): PitchKey | null {
  const [sw, sh] = [Math.trunc(w / SMALL), Math.trunc(h / SMALL)];
  const smallHsv = new Uint8Array(sw * sh * 3);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let [r, g, b] = [0, 0, 0];
      for (let dy = 0; dy < SMALL; dy++) {
        for (let dx = 0; dx < SMALL; dx++) {
          const i = ((y * SMALL + dy) * w + x * SMALL + dx) * 4;
          r += rgba[i];
          g += rgba[i + 1];
          b += rgba[i + 2];
        }
      }
      const n = SMALL * SMALL;
      writeHsv(smallHsv, (y * sw + x) * 3, Math.round(r / n), Math.round(g / n), Math.round(b / n));
    }
  }
  const model = grassModel(smallHsv);
  if (!model) return null;
  let field: Uint8Array;
  if (pitch) field = fieldFromPitch(pitch, w, h);
  else {
  // The field's shape, from the grass joined across lines and players, without what only touches it.
  const smallGrass = new Uint8Array(sw * sh);
  for (let i = 0; i < smallGrass.length; i++) smallGrass[i] = isGrass(smallHsv, i, model) ? 1 : 0;
  const [close, open] = [disk(CLOSE_SMALL), disk(OPEN_SMALL)];
  const joined = erode(dilate(smallGrass, sw, sh, close), sw, sh, close);
  const smallField = filledLargest(dilate(erode(joined, sw, sh, open), sw, sh, open), sw, sh);
  // Blended up, or the edge of the field would be a staircase of the small frame's pixels.
  field = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(Math.max((y + 0.5) / SMALL - 0.5, 0), sh - 1);
    const r0 = Math.trunc(gy);
    const r1 = Math.min(r0 + 1, sh - 1);
    const fy = gy - r0;
    for (let x = 0; x < w; x++) {
      const gx = Math.min(Math.max((x + 0.5) / SMALL - 0.5, 0), sw - 1);
      const c0 = Math.trunc(gx);
      const c1 = Math.min(c0 + 1, sw - 1);
      const fx = gx - c0;
      const top = smallField[r0 * sw + c0] * (1 - fx) + smallField[r0 * sw + c1] * fx;
      const bottom = smallField[r1 * sw + c0] * (1 - fx) + smallField[r1 * sw + c1] * fx;
      field[y * w + x] = top * (1 - fy) + bottom * fy > 0.5 ? 1 : 0;
    }
  }
  }
  const hsv = new Uint8Array(w * h * 3);
  const grass = new Uint8Array(w * h);
  for (let i = 0; i < grass.length; i++) {
    writeHsv(hsv, i * 3, rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    grass[i] = isGrass(hsv, i, model) ? 1 : 0;
  }
  if (pitch) dropWhatIsNotPitch(field, grass, w, h);
  // What stands on it: far from the grass around it, and not a thin pale line.
  const local = localGrass(rgba, grass, field, w, h);
  const on = new Uint8Array(w * h);
  const pale = new Uint8Array(w * h);
  for (let i = 0; i < on.length; i++) {
    if (!field[i]) continue;
    const distance = Math.abs(rgba[i * 4] - local[i * 3]) + Math.abs(rgba[i * 4 + 1] - local[i * 3 + 1]) + Math.abs(rgba[i * 4 + 2] - local[i * 3 + 2]);
    if (distance > KEY_COLOR_DISTANCE) {
      on[i] = 1;
      if (hsv[i * 3 + 1] < LINE_SAT && hsv[i * 3 + 2] > LINE_VAL) pale[i] = 1;
    }
  }
  const body = disk(LINE_WIDTH);
  const thick = dilate(dilate(erode(pale, w, h, body), w, h, body), w, h, body);
  for (let i = 0; i < on.length; i++) if (pale[i] && !thick[i]) on[i] = 0;
  dropLongPale(on, hsv, w, h);
  return { field, foreground: keepBodies(on, w, h) };
}

/**
 * Marks as opaque in `out` (RGBA) where a graphic on the pitch must not show: off the field, and on who stands on it.
 * `boxes` (normalised) are people another rule takes care of.
 */
export function inFrontOf(key: PitchKey, out: Uint8ClampedArray, boxes: [number, number, number, number][] = [], w = KEY_WIDTH, h = KEY_HEIGHT) {
  const foreground = key.foreground.slice();
  for (const [x0, y0, x1, y1] of boxes) {
    const [X0, X1] = [Math.max(0, Math.trunc(x0 * w) - BOX_MARGIN), Math.min(w, Math.trunc(x1 * w) + BOX_MARGIN)];
    const [Y0, Y1] = [Math.max(0, Math.trunc(y0 * h) - BOX_MARGIN), Math.min(h, Math.trunc(y1 * h) + BOX_MARGIN)];
    for (let y = Y0; y < Y1; y++) foreground.fill(0, y * w + X0, y * w + X1);
  }
  for (let i = 0; i < key.field.length; i++) if (!key.field[i] || foreground[i]) out[i * 4 + 3] = 255;
}

export interface KeyRequest {
  id: number;
  frame: ArrayBuffer;
  pitch: Mat | null;
  boxes: [number, number, number, number][];
  edgeOnly: boolean;
}

/**
 * Both versions of the mask from one run of the key: the edge of the field alone (what is kept while playing) and
 * with what stands on it (what is kept when stopped). Null when the frame has no pitch to speak of.
 */
export function keyBoth(rgba: Uint8ClampedArray, pitch: Mat | null, boxes: [number, number, number, number][]): { edge: Uint8ClampedArray; full: Uint8ClampedArray } | null {
  const found = pitchKey(rgba, KEY_WIDTH, KEY_HEIGHT, pitch);
  if (!found) return null;
  const edge = new Uint8ClampedArray(KEY_WIDTH * KEY_HEIGHT * 4);
  const full = new Uint8ClampedArray(KEY_WIDTH * KEY_HEIGHT * 4);
  inFrontOf({ ...found, foreground: new Uint8Array(found.field.length) }, edge, boxes);
  inFrontOf(found, full, boxes);
  return { edge, full };
}

/** The mask of a frame of the key's size; null when it has no pitch to speak of. `edgeOnly`: nothing of who stands on the field. */
export function keyPixels(rgba: Uint8ClampedArray, pitch: Mat | null, boxes: [number, number, number, number][], edgeOnly: boolean): Uint8ClampedArray | null {
  const found = pitchKey(rgba, KEY_WIDTH, KEY_HEIGHT, pitch);
  if (!found) return null;
  const out = new Uint8ClampedArray(KEY_WIDTH * KEY_HEIGHT * 4);
  inFrontOf(edgeOnly ? { ...found, foreground: new Uint8Array(found.field.length) } : found, out, boxes);
  return out;
}
