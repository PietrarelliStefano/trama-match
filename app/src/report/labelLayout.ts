/**
 * Where the labels of the players of a formation picture go so that they do not cover each other or another
 * player's shirt: each label tries the place under its shirt first, then above, beside and further away (with a
 * leader line). Pure: sizes come measured from the canvas.
 */
export interface LabelBox {
  /** The shirt's centre and half sizes. */
  ax: number;
  ay: number;
  rx: number;
  ry: number;
  /** The label's size. */
  w: number;
  h: number;
}

export interface PlacedLabel {
  /** Centre of the label. */
  x: number;
  y: number;
  /** Far from its shirt: a line joins them. */
  leader: boolean;
  /** Still over something (no free place was found). */
  overlaps: boolean;
}

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 });
const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** Candidate centres of a label around its shirt, nearest first: [dx, dy, leader]. */
function candidates(b: LabelBox, gap: number): [number, number, boolean][] {
  const below = b.ry + gap + b.h / 2;
  const side = b.rx + gap + b.w / 2;
  return [
    [0, below, false],
    [0, -below, false],
    [side, 0, false],
    [-side, 0, false],
    [b.w * 0.35, below, false],
    [-b.w * 0.35, below, false],
    [0, below + b.h, true],
    [0, -below - b.h, true],
    [side, below, true],
    [-side, below, true],
    [side, -below, true],
    [-side, -below, true],
    [0, below + 2 * b.h, true],
    [0, -below - 2 * b.h, true],
  ];
}

export function placeLabels(boxes: LabelBox[], bounds: Bounds, gap = 2): PlacedLabel[] {
  const shirts = boxes.map((b) => rect(b.ax, b.ay, 2 * b.rx, 2 * b.ry));
  const placed: (Rect | null)[] = boxes.map(() => null);
  const out: PlacedLabel[] = boxes.map((b) => ({ x: b.ax, y: b.ay, leader: false, overlaps: false }));
  // From the top of the picture down, left to right: the same input always gives the same picture.
  const order = boxes.map((_, k) => k).sort((a, b) => boxes[a].ay - boxes[b].ay || boxes[a].ax - boxes[b].ax);
  for (const k of order) {
    const b = boxes[k];
    if (!b.w || !b.h) continue;
    let best: { r: Rect; x: number; y: number; leader: boolean; cost: number } | null = null;
    for (const [dx, dy, leader] of candidates(b, gap)) {
      // Kept inside the picture: a label at the edge slides in.
      const x = Math.min(bounds.x1 - b.w / 2, Math.max(bounds.x0 + b.w / 2, b.ax + dx));
      const y = Math.min(bounds.y1 - b.h / 2, Math.max(bounds.y0 + b.h / 2, b.ay + dy));
      const r = rect(x, y, b.w, b.h);
      let cost = 0;
      shirts.forEach((s, j) => {
        // Its own shirt counts too when the label was pushed back over it by the edge.
        cost += overlap(r, s) * (j === k ? 0.5 : 1);
      });
      for (const p of placed) if (p) cost += overlap(r, p);
      if (!best || cost < best.cost - 1e-9) best = { r, x, y, leader, cost };
      if (cost === 0) break;
    }
    if (!best) continue;
    placed[k] = best.r;
    out[k] = { x: best.x, y: best.y, leader: best.leader, overlaps: best.cost > 0 };
  }
  return out;
}
