/**
 * Pictures of the team report, drawn on a canvas at print resolution and handed to the preview and the PDF
 * as data URLs: vertical pitches (the team attacks up) with zone grids, heat, markers, formations.
 * The pitch is the suite's Trama pitch (identity 3.0, BRAND §13), inset on the paper of the page as the suite's match plan:
 * dark grass, opaque chalk lines; what is drawn on it is light. Titles and legends sit on the paper, in its ink.
 */
import { field, font, pitchObjects, swatches, ui } from "../../../vendor/trama/tokens";
import type { OverviewSlot, SquadRow } from "../api/types";
import { smooth } from "../ai/ai";
import type { DeliveryZone } from "../ai/patterns";
import { shortName } from "../analysis/lineupLayout";
import type { ShapePoint } from "./formations";
import { playerLine } from "./formations";
import { placeLabels, type LabelBox } from "./labelLayout";
import type { Grid, Pt2 } from "./zones";

const L = 105;
const W = 68;
const TRAMA = field.trama;
export const PRINT = {
  paper: field.paper,
  /** Words on the paper. */
  ink: ui.light.text,
  muted: ui.light.textMuted,
  grass: TRAMA.grass,
  line: TRAMA.line,
  /** Words and marks on the grass. */
  chalk: TRAMA.ink,
  /** Under the words on the grass, so that they read over any mark. */
  halo: pitchObjects.textOutline,
  /** The two shades of the maps: team A's light blue and the editor's green. */
  blue: TRAMA.teamA,
  green: swatches[3],
  darkText: TRAMA.teamAText,
  red: TRAMA.teamB,
  /** Bands of the formation pictures: in possession green, out of possession yellow (never amber, the brand's). */
  fp: swatches[3],
  fnp: field.teamN,
  opponent: pitchObjects.ink,
  ring: TRAMA.ring,
};
const CONDENSED = font.display;

/** Waits for the fonts of the pictures (bundled with the app): condensed on the pitch, Archivo for the headings. */
export async function pitchFonts(): Promise<void> {
  try {
    await Promise.all([
      document.fonts.load(`700 20px ${CONDENSED}`),
      document.fonts.load(`800 20px ${CONDENSED}`),
      document.fonts.load(`700 20px ${font.title}`),
    ]);
  } catch {
    /* the fallback font is fine */
  }
}

interface Frame {
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** Metres shown along the pitch (from the bottom): [from, to]. */
  from: number;
  to: number;
  /** Drawn turned round: the team's own goal at the top (conceded maps keep the attack of the opponents up). */
  turned: boolean;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = PRINT.paper;
  ctx.fillRect(0, 0, w, h);
  return [c, ctx];
}

/** The grass of the part shown, a little beyond the lines (the goals stand out of it). */
function surface(ctx: CanvasRenderingContext2D, f: Frame, margin = 10) {
  ctx.fillStyle = PRINT.grass;
  ctx.fillRect(f.x0 - margin, f.y0 - margin, f.w + 2 * margin, f.h + 2 * margin);
}

/** A patch of grass under a legend's marker, so that it looks as on the pitch. */
function chip(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.fillStyle = PRINT.grass;
  ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
}

/** Pixel of a point (x metres from the own goal, y from the left as the team attacks up). */
function px(f: Frame, x: number, y: number): [number, number] {
  const u = y / W;
  const v = (x - f.from) / (f.to - f.from);
  return f.turned ? [f.x0 + (1 - u) * f.w, f.y0 + v * f.h] : [f.x0 + u * f.w, f.y0 + f.h - v * f.h];
}

function fit(cw: number, ch: number, from: number, to: number, margin: number, turned = false): Frame {
  const ratio = W / (to - from);
  let w = cw - 2 * margin;
  let h = w / ratio;
  if (h > ch - 2 * margin) {
    h = ch - 2 * margin;
    w = h * ratio;
  }
  return { x0: (cw - w) / 2, y0: (ch - h) / 2, w, h, from, to, turned };
}

/** Pitch lines of the part shown (whole pitch or a half). */
function lines(ctx: CanvasRenderingContext2D, f: Frame, width = 2) {
  ctx.save();
  ctx.strokeStyle = PRINT.line;
  ctx.lineWidth = width * TRAMA.lineWeight;
  ctx.beginPath();
  ctx.rect(f.x0, f.y0, f.w, f.h);
  ctx.clip();
  const rect = (x0: number, y0: number, x1: number, y1: number) => {
    const [a, b] = px(f, x0, y0);
    const [c, d] = px(f, x1, y1);
    ctx.strokeRect(Math.min(a, c), Math.min(b, d), Math.abs(c - a), Math.abs(d - b));
  };
  rect(0, 0, L, W);
  const [, hy] = px(f, L / 2, 0);
  ctx.beginPath();
  ctx.moveTo(f.x0, hy);
  ctx.lineTo(f.x0 + f.w, hy);
  ctx.stroke();
  const scale = f.w / W;
  const [cx, cy] = px(f, L / 2, W / 2);
  ctx.beginPath();
  ctx.arc(cx, cy, 9.15 * scale, 0, Math.PI * 2);
  ctx.stroke();
  for (const end of [0, L]) {
    const s = end ? -1 : 1;
    rect(end, (W - 40.32) / 2, end + s * 16.5, W - (W - 40.32) / 2);
    rect(end, (W - 18.32) / 2, end + s * 5.5, W - (W - 18.32) / 2);
    const [sx, sy] = px(f, end + s * 11, W / 2);
    ctx.beginPath();
    ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = PRINT.line;
    ctx.fill();
    // Arc of the box.
    const [bx, by] = px(f, end + s * 11, W / 2);
    const up = (s > 0) !== f.turned;
    const a0 = Math.acos(5.5 / 9.15);
    ctx.beginPath();
    if (up) ctx.arc(bx, by, 9.15 * scale, -Math.PI / 2 - (Math.PI / 2 - a0), -Math.PI / 2 + (Math.PI / 2 - a0));
    else ctx.arc(bx, by, 9.15 * scale, Math.PI / 2 - (Math.PI / 2 - a0), Math.PI / 2 + (Math.PI / 2 - a0));
    ctx.stroke();
    // Goal.
    const [g0x, g0y] = px(f, end, W / 2 - 3.66);
    const [g1x] = px(f, end, W / 2 + 3.66);
    ctx.fillStyle = PRINT.line;
    ctx.fillRect(Math.min(g0x, g1x), g0y - 4, Math.abs(g1x - g0x), 8);
  }
  ctx.restore();
}

function arrowUp(ctx: CanvasRenderingContext2D, x: number, y0: number, y1: number, colour: string = PRINT.ink) {
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = colour;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x, y0);
  ctx.lineTo(x, y1 + 10);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, y1);
  ctx.lineTo(x - 7, y1 + 14);
  ctx.lineTo(x + 7, y1 + 14);
  ctx.fill();
  ctx.restore();
}

/** The heading of a picture, on the paper: Archivo, as the suite's titles in canvases. */
function heading(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size = 22) {
  ctx.save();
  ctx.fillStyle = PRINT.ink;
  ctx.font = `700 ${size}px ${font.title}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** A figure or a word on the grass: condensed, as the suite's texts on the pitch. */
function title(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size = 22, colour: string = PRINT.chalk) {
  ctx.save();
  ctx.fillStyle = colour;
  ctx.font = `700 ${size}px ${CONDENSED}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** `hex` laid over the grass at strength t (0 = grass, 1 = the colour). */
const mix = (hex: string, t: number) => {
  const a = parseInt(hex.slice(1), 16);
  const b = parseInt(PRINT.grass.slice(1), 16);
  const ch = (shift: number) => Math.round(((b >> shift) & 255) + (((a >> shift) & 255) - ((b >> shift) & 255)) * t);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
};

export interface GridOptions {
  palette?: "blue" | "green";
  percent?: boolean;
  title?: string;
  /** Opponents' actions on the team's defensive half: drawn turned round (the team's goal at the bottom). */
  turned?: boolean;
  width?: number;
}

/** A zone grid on the part of the pitch it covers, each cell shaded by its count, with the count or share. */
export function gridImage(g: Grid, o: GridOptions = {}): string {
  const half = g.xs[0] >= L / 2 - 0.1;
  // Turned: the opponents' actions in the team's frame, its own goal at the bottom.
  const [from, to] = half ? (o.turned ? [0, L / 2] : [L / 2, L]) : [0, L];
  const width = o.width ?? 620;
  const head = o.title ? 44 : 10;
  const ratio = W / (to - from);
  const height = Math.round((width - 60) / ratio + head + 20);
  const [c, ctx] = canvas(width, height);
  const f = { ...fit(width, height - head, from, to, 26), turned: false };
  f.y0 += head - 6;
  const flip = (x: number, y: number): [number, number] => (o.turned ? [L - x, W - y] : [x, y]);
  surface(ctx, f);
  const max = Math.max(1, ...g.counts.flat());
  const colour = o.palette === "green" ? PRINT.green : PRINT.blue;
  for (let r = 0; r < g.counts.length; r++) {
    for (let k = 0; k < g.counts[r].length; k++) {
      const n = g.counts[r][k];
      const [ax, ay] = px(f, ...flip(g.xs[r], g.ys[k]));
      const [bx, by] = px(f, ...flip(g.xs[r + 1], g.ys[k + 1]));
      const x = Math.min(ax, bx);
      const y = Math.min(ay, by);
      const w = Math.abs(bx - ax);
      const h = Math.abs(by - ay);
      if (n) {
        ctx.fillStyle = mix(colour, 0.25 + 0.75 * (n / max));
        ctx.fillRect(x, y, w, h);
      }
      ctx.strokeStyle = PRINT.line;
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
      if (n || o.percent) {
        const text = o.percent ? `${Math.round((100 * n) / (g.total || 1))}%` : String(n);
        const dark = n / max > 0.55;
        title(ctx, text, x + w / 2, y + h / 2, Math.min(34, Math.max(18, h * 0.4)), dark ? PRINT.darkText : PRINT.chalk);
      }
    }
  }
  lines(ctx, f);
  if (o.turned) {
    // The opponents attack downwards, towards the team's goal.
    ctx.save();
    ctx.translate(0, 2 * f.y0 + f.h);
    ctx.scale(1, -1);
    arrowUp(ctx, 12, f.y0 + f.h * 0.75, f.y0 + f.h * 0.4);
    ctx.restore();
  } else arrowUp(ctx, 12, f.y0 + f.h * 0.75, f.y0 + f.h * 0.4);
  if (o.title) heading(ctx, o.title, width / 2, 22, 20);
  return c.toDataURL("image/png");
}

/** Density of points on the whole pitch (smoothed), in the model's light blue or green. */
export function heatImage(points: Pt2[], o: { palette?: "blue" | "green"; title?: string; width?: number } = {}): string {
  const width = o.width ?? 520;
  const head = o.title ? 40 : 8;
  const height = Math.round((width - 52) * (L / W) + head + 20);
  const [c, ctx] = canvas(width, height);
  const f = fit(width, height - head, 0, L, 22);
  f.y0 += head - 4;
  surface(ctx, f);
  const grid = new Float32Array(L * W);
  for (const p of points) {
    const i = Math.min(L - 1, Math.max(0, Math.floor(p.x)));
    const j = Math.min(W - 1, Math.max(0, Math.floor(p.y)));
    grid[j * L + i] += 1;
  }
  const s = smooth(grid, 5);
  const max = Math.max(1e-6, ...s);
  const colour = o.palette === "green" ? PRINT.green : PRINT.blue;
  const cw = f.w / W;
  const chh = f.h / L;
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < L; i++) {
      const v = s[j * L + i] / max;
      if (v < 0.04) continue;
      ctx.fillStyle = mix(colour, Math.min(1, 0.08 + v * 0.9));
      const [x, y] = px(f, i + 1, j);
      ctx.fillRect(x, y, cw + 0.6, chh + 0.6);
    }
  }
  lines(ctx, f, 1.6);
  arrowUp(ctx, 10, f.y0 + f.h * 0.6, f.y0 + f.h * 0.4);
  if (o.title) heading(ctx, o.title, width / 2, 20, 18);
  return c.toDataURL("image/png");
}

/** High recoveries on the attacking half: circles, filled when the action led to a shot. */
export function recoveriesImage(points: (Pt2 & { shot: boolean })[], width = 640): string {
  const height = Math.round((width - 60) * (L / 2 / W) + 70);
  const [c, ctx] = canvas(width, height);
  const f = fit(width, height - 50, L / 2, L, 26);
  f.y0 += 10;
  surface(ctx, f);
  lines(ctx, f, 1.6);
  const [, lineY] = px(f, 65, 0);
  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = PRINT.line;
  ctx.beginPath();
  ctx.moveTo(f.x0, lineY);
  ctx.lineTo(f.x0 + f.w, lineY);
  ctx.stroke();
  ctx.restore();
  for (const p of points) {
    const [x, y] = px(f, p.x, p.y);
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = p.shot ? PRINT.ring : PRINT.blue;
    ctx.fillStyle = p.shot ? PRINT.blue : PRINT.grass;
    ctx.fill();
    ctx.stroke();
  }
  // Legend.
  const ly = height - 20;
  ctx.font = `600 17px ${font.text}`;
  ctx.textBaseline = "middle";
  ctx.lineWidth = 2;
  chip(ctx, f.x0 + 20, ly, 13);
  chip(ctx, f.x0 + 220, ly, 13);
  ctx.beginPath();
  ctx.arc(f.x0 + 20, ly, 8, 0, Math.PI * 2);
  ctx.strokeStyle = PRINT.blue;
  ctx.stroke();
  ctx.fillStyle = PRINT.ink;
  ctx.fillText("Recupero alto", f.x0 + 40, ly);
  ctx.beginPath();
  ctx.arc(f.x0 + 220, ly, 8, 0, Math.PI * 2);
  ctx.fillStyle = PRINT.blue;
  ctx.fill();
  ctx.strokeStyle = PRINT.ring;
  ctx.stroke();
  ctx.fillStyle = PRINT.ink;
  ctx.fillText("Seguito da un tiro (15 s)", f.x0 + 240, ly);
  return c.toDataURL("image/png");
}

function shirt(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, colour: string, keeper = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s / 20, s / 20);
  ctx.beginPath();
  ctx.moveTo(-6, -10);
  ctx.lineTo(-11, -7);
  ctx.lineTo(-14, -1);
  ctx.lineTo(-9, 1);
  ctx.lineTo(-8, -2);
  ctx.lineTo(-8, 11);
  ctx.lineTo(8, 11);
  ctx.lineTo(8, -2);
  ctx.lineTo(9, 1);
  ctx.lineTo(14, -1);
  ctx.lineTo(11, -7);
  ctx.lineTo(6, -10);
  ctx.quadraticCurveTo(0, -6, -6, -10);
  ctx.closePath();
  ctx.fillStyle = keeper ? PRINT.fp : colour;
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = PRINT.ring;
  ctx.stroke();
  ctx.restore();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, weight = 700, colour: string = PRINT.chalk, maxW = 240) {
  ctx.save();
  ctx.font = `${weight} ${size}px ${CONDENSED}`;
  let s = size;
  while (s > size * 0.65 && ctx.measureText(text).width > maxW) {
    s -= 1;
    ctx.font = `${weight} ${s}px ${CONDENSED}`;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 4;
  ctx.strokeStyle = PRINT.halo;
  ctx.lineJoin = "round";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = colour;
  ctx.fillText(text, x, y);
  ctx.restore();
}

export interface ShapeImageOptions {
  phase: "fp" | "fnp" | "lineup";
  colour: string;
  /** Strips above and below the pitch: "vs Genoa" / "FNP 1-4-4-2", "ROMA" / "FP 1-3-4-2-1". */
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  width?: number;
  /** Length of the pitch against the true one (SHAPE_SQUASH): shorter, two rows of line-ups fit a page. */
  squash?: number;
}

/** The pitch of the formation pictures is drawn a little shorter than true (as the model's): three stretches fit a page. */
const SHAPE_SQUASH = 0.86;

/**
 * A team's mean positions in one phase (or its line-up), with the opponents as small markers.
 * Every shirt is a place of the formation: its role is always written; number and surname only on the line-up
 * (ESPN says who started where) and, on mean positions, where the place is stably one player's (ShapePoint.stable).
 * Labels are moved off each other and off the shirts (labelLayout), smaller when the picture is crowded.
 */
export function shapeImage(players: ShapePoint[], opponents: { x: number; y: number }[], o: ShapeImageOptions): string {
  const width = o.width ?? 560;
  const strip = 34;
  const height = Math.round((width - 32) * (L / W) * (o.squash ?? SHAPE_SQUASH) + 2 * strip + 12);
  const [c, ctx] = canvas(width, height);
  // The phase as a band over the strip: green in possession, yellow out of it, none on the line-up.
  if (o.phase !== "lineup") {
    ctx.fillStyle = o.phase === "fp" ? PRINT.fp : PRINT.fnp;
    ctx.fillRect(0, 0, width, 6);
  }
  const f: Frame = { x0: 16, y0: strip + 6, w: width - 32, h: height - 2 * strip - 12, from: 0, to: L, turned: false };
  surface(ctx, f, 6);
  lines(ctx, f, 2.4);
  ctx.font = `700 22px ${CONDENSED}`;
  ctx.textBaseline = "middle";
  ctx.fillStyle = PRINT.red;
  ctx.textAlign = "left";
  ctx.fillText(o.topLeft, f.x0, strip / 2 + 2);
  ctx.textAlign = "right";
  ctx.fillText(o.topRight, f.x0 + f.w, strip / 2 + 2);
  ctx.fillStyle = PRINT.ink;
  ctx.textAlign = "left";
  ctx.fillText(o.bottomLeft, f.x0, height - strip / 2 - 2);
  ctx.textAlign = "right";
  ctx.fillText(o.bottomRight, f.x0 + f.w, height - strip / 2 - 2);
  const at = (p: { x: number; y: number }) => px(f, p.y * L, p.x * W);
  for (const p of opponents) {
    const [x, y] = at(p);
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fillStyle = PRINT.opponent;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = PRINT.ring;
    ctx.stroke();
  }
  const size = width / 15;
  const spots = players.map((p, k) => {
    const [x, y] = at(p);
    // The keeper is known as such; on mean positions the others carry a name only where the place is stable.
    const named = !!p.name && (o.phase === "lineup" || k === 0 || p.stable === true);
    const text = named ? `${p.number ?? ""} ${shortName(p.name)}`.trim() : p.role ?? "";
    return { p, x, y: y - 6, named, text };
  });
  // Labels: full size first, smaller if some still cover something.
  let font = 25;
  let layout: ReturnType<typeof placeLabels> = [];
  let widths: number[] = [];
  for (const tryFont of [25, 22, 19]) {
    font = tryFont;
    ctx.font = `700 ${font}px ${CONDENSED}`;
    widths = spots.map((s) => (s.text ? Math.min(175, ctx.measureText(s.text).width) + 6 : 0));
    const boxes: LabelBox[] = spots.map((s, k) => ({ ax: s.x, ay: s.y, rx: size * 0.62, ry: size * 0.52, w: widths[k], h: s.text ? font * 0.92 : 0 }));
    layout = placeLabels(boxes, { x0: f.x0 + 2, y0: f.y0 + 2, x1: f.x0 + f.w - 2, y1: f.y0 + f.h - 2 });
    if (!layout.some((l) => l.overlaps)) break;
  }
  spots.forEach((s, k) => {
    const l = layout[k];
    if (s.text && l.leader) {
      ctx.save();
      ctx.strokeStyle = PRINT.line;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(l.x, l.y);
      ctx.stroke();
      ctx.restore();
    }
  });
  spots.forEach((s, k) => {
    shirt(ctx, s.x, s.y, size, o.colour, k === 0 && s.p.y < 0.2);
    // The role inside the shirt of a named place, so that it is always there.
    if (s.named && s.p.role && s.p.role !== "P") {
      ctx.save();
      ctx.font = `700 ${Math.round(size * 0.36)}px ${CONDENSED}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = PRINT.chalk;
      ctx.fillText(s.p.role, s.x, s.y + 1);
      ctx.restore();
    }
  });
  spots.forEach((s, k) => {
    const l = layout[k];
    if (!s.text) return;
    if (s.p.changed) {
      ctx.save();
      ctx.strokeStyle = PRINT.red;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(l.x - widths[k] / 2 - 3, l.y - font * 0.56, widths[k] + 6, font * 1.12, 6);
      ctx.stroke();
      ctx.restore();
    }
    label(ctx, s.text, l.x, l.y, font, 700, s.named ? PRINT.chalk : PRINT.line, 175);
  });
  arrowUp(ctx, f.x0 + f.w - 22, f.y0 + f.h - 14, f.y0 + f.h - 56, PRINT.line);
  return c.toDataURL("image/png");
}

/** The probable formation of «Team overview»: starters with number, surname, height and foot, alternatives under. */
export function overviewImage(slots: OverviewSlot[], squad: SquadRow[], team: string, formation: string, colour: string, width = 1100): string {
  const strip = 70;
  const height = Math.round((width - 80) * (L / W) * 0.82 + strip + 30);
  const [c, ctx] = canvas(width, height);
  // A pitch a little shorter than true (as the model): the names need the room across.
  const f: Frame = { x0: 40, y0: 30, w: width - 80, h: height - strip - 40, from: 0, to: L, turned: false };
  surface(ctx, f, 14);
  lines(ctx, f, 3);
  const size = width / 22;
  slots.forEach((s) => {
    const x = f.x0 + s.x * f.w;
    const y = f.y0 + f.h - Math.min(0.94, Math.max(0.06, s.y)) * f.h;
    shirt(ctx, x, y - size * 0.55, size, colour, s.y < 0.12);
    label(ctx, playerLine(s.starter, squad, null, true), x, y + size * 0.42, 32, 800, PRINT.chalk, 330);
    s.alternatives.split("\n").filter(Boolean).slice(0, 3).forEach((alt, k) => {
      label(ctx, alt, x, y + size * 0.42 + 30 * (k + 1), 27, 700, PRINT.line, 330);
    });
  });
  ctx.font = `700 50px ${font.title}`;
  ctx.fillStyle = PRINT.ink;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(team, f.x0 - 10, height - strip / 2 + 4);
  ctx.textAlign = "right";
  ctx.font = `800 54px ${CONDENSED}`;
  ctx.fillText(formation ? `1-${formation}` : "", f.x0 + f.w + 10, height - strip / 2 + 4);
  arrowUp(ctx, f.x0 + f.w - 50, f.y0 + f.h - 20, f.y0 + f.h - 90, PRINT.line);
  return c.toDataURL("image/png");
}

const ZONE_SPOT: Record<DeliveryZone, [number, number]> = {
  corto: [100, 6], primo_palo: [101, 28], centro: [97, 34], secondo_palo: [101, 41], limite: [85, 34], lungo: [96, 54], indietro: [90, 26],
};
const ZONE_TEXT: Record<DeliveryZone, string> = {
  corto: "Corto", primo_palo: "1° palo", centro: "Centro", secondo_palo: "2° palo", limite: "Limite", lungo: "Lungo", indietro: "Indietro",
};

/** Corners from one side: where they were delivered (zone counts on the attacking half). */
export function deliveryImage(counts: Partial<Record<DeliveryZone, number>> & { total: number }, side: "left" | "right", headingText: string, width = 620): string {
  const height = Math.round((width - 60) * (L / 2 / W) * 0.75 + 70);
  const [c, ctx] = canvas(width, height);
  const f = fit(width, height - 50, L * 0.62, L, 24);
  f.y0 += 40;
  surface(ctx, f);
  lines(ctx, f, 1.6);
  const flag: [number, number] = side === "left" ? [L, 0] : [L, W];
  const max = Math.max(1, ...Object.entries(counts).filter(([k]) => k !== "total").map(([, v]) => v as number));
  for (const [zone, spot] of Object.entries(ZONE_SPOT) as [DeliveryZone, [number, number]][]) {
    const n = counts[zone] ?? 0;
    if (!n) continue;
    const y = side === "left" ? spot[1] : W - spot[1];
    const [ax, ay] = px(f, ...flag);
    const [bx, by] = px(f, spot[0], y);
    ctx.strokeStyle = PRINT.line;
    ctx.lineWidth = 1 + 4 * (n / max);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(bx, by, 14 + 12 * (n / max), 0, Math.PI * 2);
    ctx.fillStyle = mix(PRINT.blue, 0.35 + 0.65 * (n / max));
    ctx.fill();
    title(ctx, String(n), bx, by, 22, n / max > 0.6 ? PRINT.darkText : PRINT.chalk);
    label(ctx, ZONE_TEXT[zone], bx, by + 30, 16);
  }
  heading(ctx, headingText, width / 2, 20, 19);
  return c.toDataURL("image/png");
}
