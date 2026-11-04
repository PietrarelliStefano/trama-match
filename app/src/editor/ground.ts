/**
 * The pitch plane as the camera sees it. Graphics lying on the ground are defined in metres
 * on the pitch and projected with these matrices, so they have the perspective of the picture
 * and stay put on the grass when the camera moves.
 */
import type { Point } from "./model";

/** Pitch metres → frame coordinates (0..1), 3×3 by rows. */
export type Mat = number[];

export interface GroundSample {
  t: number;
  G: Mat | null;
}

/** The matrix at a moment of the video, or null where the picture has no trustworthy calibration. */
export type GroundView = ((time: number) => Mat | null) & {
  /** The pitch lines in metres, closely spaced. */
  lines?: number[][];
};

const MAX_GAP_S = 1;

export function groundView(samples: GroundSample[], lines?: number[][]): GroundView {
  const view: GroundView = (time) => {
    if (!samples.length) return null;
    let hi = 0;
    while (hi < samples.length && samples[hi].t < time) hi++;
    const a = samples[hi - 1];
    const b = samples[hi];
    if (!a) return b.t - time <= MAX_GAP_S / 2 ? b.G : null;
    if (!b) return time - a.t <= MAX_GAP_S / 2 ? a.G : null;
    if (a.G && b.G && b.t - a.t <= MAX_GAP_S) {
      const f = (time - a.t) / Math.max(1e-6, b.t - a.t);
      const [ga, gb] = [a.G, b.G];
      return ga.map((v, i) => v + (gb[i] - v) * f);
    }
    const nearest = time - a.t <= b.t - time ? a : b;
    return Math.abs(nearest.t - time) <= MAX_GAP_S / 2 ? nearest.G : null;
  };
  view.lines = lines;
  return view;
}

export function apply(m: Mat, p: Point): Point {
  const w = m[6] * p.x + m[7] * p.y + m[8];
  return { x: (m[0] * p.x + m[1] * p.y + m[2]) / w, y: (m[3] * p.x + m[4] * p.y + m[5]) / w };
}

export function invert(m: Mat): Mat {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det, C / det, (b * g - a * h) / det, (a * e - b * d) / det];
}
