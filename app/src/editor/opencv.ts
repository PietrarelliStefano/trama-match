/**
 * The few OpenCV operations the preview's masks repeat, computed exactly as OpenCV does them, so that the preview
 * (`playerMask.ts`, `pitchKey.ts`) gives the same pixels as the export (`vision/playermask.py`, `vision/pitchkey.py`).
 * The common golden test (`goldenMasks.test.ts`, `tests/golden-masks/`) fails when the two drift apart.
 */

/** OpenCV's cvRound: halves go to the even neighbour (resizing, kernels, the HSV tables). */
export function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

const HSV_SHIFT = 12;
// The tables of OpenCV's RGB2HSV_b: saturation and hue come from fixed-point products, not from floating point.
const SDIV = Int32Array.from({ length: 256 }, (_, v) => (v ? roundHalfEven((255 << HSV_SHIFT) / v) : 0));
const HDIV = Int32Array.from({ length: 256 }, (_, d) => (d ? roundHalfEven((180 << HSV_SHIFT) / (6 * d)) : 0));
const HALF = 1 << (HSV_SHIFT - 1);

/**
 * Writes hue (0..179), saturation and value (0..255) of one pixel at `out[at..at+2]`, exactly as
 * `cv2.cvtColor(…, COLOR_BGR2HSV)` gives them for 8-bit pictures. No tuples: this runs for every pixel.
 */
export function writeHsv(out: Uint8Array, at: number, r: number, g: number, b: number) {
  const v = r > g ? (r > b ? r : b) : g > b ? g : b;
  const low = r < g ? (r < b ? r : b) : g < b ? g : b;
  const diff = v - low;
  const raw = v === r ? g - b : v === g ? b - r + 2 * diff : r - g + 4 * diff;
  let h = (raw * HDIV[diff] + HALF) >> HSV_SHIFT;
  if (h < 0) h += 180;
  out[at] = h;
  out[at + 1] = (diff * SDIV[v] + HALF) >> HSV_SHIFT;
  out[at + 2] = v;
}

/** Saturation (0..255) of one pixel as OpenCV gives it. */
export function saturationOf(r: number, g: number, b: number): number {
  const v = r > g ? (r > b ? r : b) : g > b ? g : b;
  const low = r < g ? (r < b ? r : b) : g < b ? g : b;
  return ((v - low) * SDIV[v] + HALF) >> HSV_SHIFT;
}

export type Kernel = [number, number][];

/** Offsets of `cv2.getStructuringElement(MORPH_ELLIPSE, (2r+1, 2r+1))`: not the same as a disk of radius r from 2 up. */
export function ellipse(radius: number): Kernel {
  const out: Kernel = [];
  for (let dy = -radius; dy <= radius; dy++) {
    const dx = radius ? roundHalfEven(radius * Math.sqrt((radius * radius - dy * dy) / (radius * radius))) : 0;
    for (let x = -dx; x <= dx; x++) out.push([x, dy]);
  }
  return out;
}

/** Offsets of a filled `cv2.circle` of radius r (a disk: the same pixels, checked up to 12). */
export function circle(radius: number): Kernel {
  const out: Kernel = [];
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) if (dx * dx + dy * dy <= radius * radius) out.push([dx, dy]);
  return out;
}
