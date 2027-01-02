/**
 * Drawing of editor graphics. The same code draws the preview and the PNG
 * layers sent to the export, so the exported video matches the editor.
 */
import { apply, invert, type GroundView, type Mat } from "./ground";
import { lookFrom, luminance, mix, type StudioLook } from "./theme";
import type { BannerInfo, CardItem, TitleCard, Graphic, GraphicType, Keyframe, Point } from "./model";
import { fitName, type LineupCard } from "./lineupCard";
import type { NumbersCard } from "./numbersCard";
import { inkOn } from "../analysis/lineupLayout";
import { field, swatches } from "../../../vendor/trama/tokens";

export const GRAPHIC_LABELS: Record<GraphicType, string> = {
  text: "Testo",
  arrow: "Freccia",
  curve: "Freccia curva",
  line: "Linea",
  disc: "Cerchio",
  circle: "Zona",
  rect: "Rettangolo",
  zone: "Collega",
  spotlight: "Faretto",
  lens: "Lente",
  freehand: "Mano libera",
  timer: "Cronometro",
};

/** Colours offered for graphics: the suite's swatches (vendor/trama), with the default yellow first. */
export const PALETTE: string[] = [field.teamN, ...swatches.filter((c) => c !== field.teamN)];
/** Default colour of shapes and lines: the suite's yellow for markings (never amber for a team). */
const MARK = field.teamN;

export const CARD_BACKGROUND = "#15171c";

/** Size of a marker placed with a click: wider than tall, flat on the ground. */
export const MARKER_RX = 0.032;
export const MARKER_RY = MARKER_RX * 0.42 * (16 / 9);

/** Enter and exit of a new graphic, in seconds. Lines need longer to read as fluid. */
export function defaultFade(type: GraphicType): number {
  switch (type) {
    case "arrow":
    case "curve":
    case "line":
      return 1.6;
    case "text":
    case "timer":
      return 0;
    case "lens":
      return 0.4;
    default:
      return 1;
  }
}

/** Things on the ground go under the players; words stay readable on top. */
export const canGoUnder = (type: GraphicType) => type !== "text" && type !== "timer" && type !== "lens";

/** What a canvas layer holds: under the players, or over everything. */
export type Layer = "under" | "over";

export function defaults(type: GraphicType): Pick<Graphic, "color" | "width" | "size" | "fill" | "dashed" | "text" | "cone" | "darken" | "band"> {
  switch (type) {
    case "text":
      return { color: "#ffffff", width: 0, size: 44, text: "" };
    case "timer":
      return { color: "#ffffff", width: 0, size: 40 };
    case "zone":
    case "circle":
      return { color: MARK, width: 5, fill: 0.35, size: 34 };
    case "rect":
      return { color: MARK, width: 5, fill: 0.35, size: 34 };
    case "disc":
      return { color: MARK, width: 6, fill: 0 };
    case "spotlight":
      return { color: "#ffffff", width: 3, fill: 0.35, cone: true, darken: false, band: SPOT_BAND };
    case "lens":
      return { color: "#ffffff", width: 4 };
    default:
      return { color: MARK, width: 7, dashed: false };
  }
}

export const canRing = (g: Graphic) => g.type === "circle" || g.type === "disc";
export const canFlash = (g: Graphic) => g.type === "circle" || g.type === "rect" || g.type === "zone";
export const canRotate = (g: Graphic) => g.type === "circle" || g.type === "rect" || g.type === "zone";
export const canLabel = (g: Graphic) => g.type === "circle" || g.type === "rect";
export const isMarker = (g: Graphic) => (g.type === "circle" || g.type === "disc") && !g.beam;

/** Opacity of a graphic at item-local time, or 0 when not shown. */
export function alphaAt(g: Graphic, local: number): number {
  const t = local - g.start;
  if (t < 0 || t > g.duration) return 0;
  let a = 1;
  if (g.fadeIn > 0) a = Math.min(a, t / g.fadeIn);
  if (g.fadeOut > 0) a = Math.min(a, (g.duration - t) / g.fadeOut);
  return Math.max(0, Math.min(1, a));
}

/**
 * The times of a graphic made at `local` in an item `length` long: it fades in before that moment, so it is fully
 * visible on the very frame it was made on, where its points match the picture. `after` is how long it stays from there.
 */
export function timingAt(local: number, length: number, fade: number, after: number) {
  const start = Math.max(0, Math.min(local - fade, length - 0.5));
  const at = Math.max(0, local - start);
  const duration = Math.max(at, Math.min(at + after, length - start));
  return { start, duration, fadeIn: Math.min(fade, at), fadeOut: Math.min(fade, duration - at) };
}

/**
 * When a graphic drawn at `local` of an item appears and disappears. On a clip it is a few seconds around the
 * playhead (`timingAt`); a freeze frame or a card is one picture, so the graphic is there for all of it.
 * Either way it is fully visible at `local`: the fade-in ends there.
 */
export function newTiming(kind: "clip" | "freeze" | "card", local: number, length: number, fade: number) {
  if (kind === "clip") return timingAt(local, length, fade, 4);
  const at = Math.max(0, Math.min(local, length));
  return { start: 0, duration: length, fadeIn: ms(Math.min(fade, at)), fadeOut: ms(Math.max(0, Math.min(fade, length - at))) };
}

const ms = (t: number) => Math.round(t * 1000) / 1000;

/** The first local time at which a graphic is as visible as it gets. */
export function settledAt(g: Graphic): number {
  return g.fadeIn + g.fadeOut < g.duration ? g.start + g.fadeIn : g.start + (g.fadeIn * g.duration) / Math.max(0.001, g.fadeIn + g.fadeOut);
}

function timerText(g: Graphic, local: number): string {
  const s = Math.max(0, Math.floor(local - g.start));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// -- positions over time -------------------------------------------------------

/** The graphics of an item at a moment; lets a graphic find the markers it is attached to. */
export interface Scene {
  clock: number;
  byId: Map<string, Graphic>;
  /** The pitch as seen in this stretch of video, if known. */
  view?: GroundView | null;
  /** The moment of the video on screen. */
  time: number;
  /** The pitch as seen right now. */
  now: Mat | null;
  /** The window cut out of the frame in a vertical or square montage, as shares of the 16:9 frame. */
  window?: CutWindow;
}

export interface CutWindow {
  left: number;
  width: number;
}

export function sceneOf(graphics: Graphic[], clock: number, view?: GroundView | null, time = clock, window?: CutWindow): Scene {
  return { clock, byId: new Map(graphics.map((g) => [g.id, g])), view, time, now: view ? view(time) : null, ...(window ? { window } : {}) };
}

/** The old spotlights had no choice: without a cone they darken the picture. */
export const darkens = (g: Graphic) => g.type === "spotlight" && (g.darken ?? !g.cone);

interface GroundFrame {
  /** Pitch → frame, now. */
  now: Mat;
  /** Frame → pitch, now. */
  fromNow: Mat;
  /** Frame → pitch, in the picture the points refer to. */
  fromRef: Mat;
}

/** How to read a graphic on the ground now; null when it is flat, or the picture has no calibration. */
function groundFrame(g: Graphic, scene?: Scene): GroundFrame | null {
  if (g.ground === undefined || !scene?.now || !scene.view) return null;
  const ref = scene.view(g.ground);
  return ref ? { now: scene.now, fromNow: invert(scene.now), fromRef: invert(ref) } : null;
}

/** Where the glass of a lens is when the spot it magnifies is at `target`. */
const shifted = (g: Graphic, target: Point): Point => ({
  x: target.x + (g.points[1] ?? g.points[0]).x - g.points[0].x,
  y: target.y + (g.points[1] ?? g.points[0]).y - g.points[0].y,
});

export const LENS_RADIUS = 0.09;
export const LENS_ZOOM = 2;

export interface LensView {
  target: Point;
  center: Point;
  /** Half the size, as a share of the frame's width. */
  radius: number;
  zoom: number;
  square: boolean;
}

/** Room kept between the glass of a lens and the side of the window, as a share of the frame's width. */
export const LENS_MARGIN = 0.02;

/**
 * A lens at this moment, or null when not shown: on the way in it opens and the zoom rises.
 * In a vertical or square montage the glass slides sideways into the window, and shrinks when wider than it;
 * the spot it magnifies stays where it is.
 */
export function lensAt(g: Graphic, local: number, scene?: Scene): LensView | null {
  const alpha = alphaAt(g, local);
  if (g.type !== "lens" || alpha <= 0) return null;
  const k = easeOutCubic(alpha);
  const [target, center] = pointsAt(g, scene);
  const view = { target, center, radius: (g.radius ?? LENS_RADIUS) * k, zoom: 1 + ((g.zoom ?? LENS_ZOOM) - 1) * k, square: !!g.square };
  return scene?.window ? insideWindow(view, scene.window) : view;
}

/** The glass inside the window: both outlines are `radius` wide on each side, as shares of the frame's width. */
export function insideWindow(view: LensView, win: CutWindow): LensView {
  const radius = Math.max(0, Math.min(view.radius, win.width / 2 - LENS_MARGIN));
  const [lo, hi] = [win.left + LENS_MARGIN + radius, win.left + win.width - LENS_MARGIN - radius];
  const x = Math.min(hi, Math.max(lo, view.center.x));
  return radius === view.radius && x === view.center.x ? view : { ...view, radius, center: { x, y: view.center.y } };
}

/** Where the glass of a lens is drawn when fully open (for picking): inside the window, if there is one. */
function glassOf(g: Graphic, pts: Point[], scene?: Scene): { center: Point; radius: number } {
  const view = { target: pts[0], center: pts[1] ?? pts[0], radius: g.radius ?? LENS_RADIUS, zoom: 1, square: !!g.square };
  return scene?.window ? insideWindow(view, scene.window) : view;
}

/** The lens with its glass written where it is drawn: a drag starts from what is on screen, not from outside the window. */
export function glassInWindow(g: Graphic, scene?: Scene): Graphic {
  if (g.type !== "lens" || !scene?.window || g.points.length < 2) return g;
  // The glass is kept as an offset from the spot (`shifted`): the same offset, measured where it is drawn.
  const pts = pointsAt(g, scene);
  const dx = glassOf(g, pts, scene).center.x - pts[1].x;
  return dx === 0 ? g : { ...g, points: [g.points[0], { x: g.points[1].x + dx, y: g.points[1].y }] };
}

/** Same graphic, with its points written in the picture on screen: edits happen in this picture. */
export function rebase(g: Graphic, scene?: Scene): Graphic {
  const frame = groundFrame(g, scene);
  if (!frame || !scene) return g;
  if (g.type === "lens") {
    const target = apply(frame.now, apply(frame.fromRef, g.points[0]));
    return { ...g, points: [target, shifted(g, target)], ground: scene.time };
  }
  return { ...g, points: g.points.map((p) => apply(frame.now, apply(frame.fromRef, p))), ground: scene.time };
}

/** Half the time window, in seconds, over which a followed point is steadied. */
export const STEADY_S = 0.3;
// Gaussian weights of the samples across the window (σ = half the half-window).
const STEADY_TAPS = [-1, -2 / 3, -1 / 3, 0, 1 / 3, 2 / 3, 1].map((o) => ({ o, w: Math.exp(-(o * o) / (2 * 0.5 * 0.5)) }));
const STEADY_SUM = STEADY_TAPS.reduce((s, x) => s + x.w, 0);

/**
 * Where a followed point is at t. A track comes from a box 5 times a second, and the box shakes with the player's
 * stride: drawn as it is, a ring changes direction at every keyframe and wobbles around a runner. So the path is
 * averaged over ±STEADY_S, symmetrically so that it does not lag; the window narrows towards the ends of the track
 * and towards a keyframe placed by hand, and those are reached exactly.
 */
export function interpolate(keys: Keyframe[], t: number): Point | null {
  if (!keys.length) return null;
  let half = Math.min(STEADY_S, t - keys[0].t, keys[keys.length - 1].t - t);
  for (const k of keys) if (k.hand) half = Math.min(half, Math.abs(t - k.t));
  if (half <= 0.001) return along(keys, t);
  let [x, y] = [0, 0];
  for (const { o, w } of STEADY_TAPS) {
    const p = along(keys, t + o * half)!;
    x += p.x * w;
    y += p.y * w;
  }
  return { x: x / STEADY_SUM, y: y / STEADY_SUM };
}

/** The straight path between the keyframes, as they are. */
function along(keys: Keyframe[], t: number): Point | null {
  if (!keys.length) return null;
  if (t <= keys[0].t) return { x: keys[0].x, y: keys[0].y };
  const last = keys[keys.length - 1];
  if (t >= last.t) return { x: last.x, y: last.y };
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const [a, b] = [keys[lo], keys[hi]];
  const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

/** Shapes that follow one point as a block, keeping their size. */
export function movesAsBlock(g: Graphic): boolean {
  return g.type !== "arrow" && g.type !== "curve" && g.type !== "line" && !(g.type === "zone" && g.points.length <= 12);
}

/** The point a block follows. */
export function centerOf(type: GraphicType, pts: Point[]): Point {
  if (type === "disc" || type === "rect") {
    const [a, b] = [pts[0], pts[1] ?? pts[0]];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }
  if (type === "zone") {
    return { x: pts.reduce((n, p) => n + p.x, 0) / pts.length, y: pts.reduce((n, p) => n + p.y, 0) / pts.length };
  }
  return pts[0];
}

/** The points of a graphic at this moment: tracks first, then attachments to markers. */
export function pointsAt(g: Graphic, scene?: Scene): Point[] {
  let pts = g.points;
  const frame = groundFrame(g, scene);
  const follow = (p: Point) => (frame ? apply(frame.now, apply(frame.fromRef, p)) : p);
  if (g.type === "lens") {
    // The spot stays on its player or on the grass; the glass keeps its distance from the spot.
    const track = scene && g.tracks?.["0"] ? interpolate(g.tracks["0"], scene.clock) : null;
    const target = track ?? follow(pts[0]);
    return [target, shifted(g, target)];
  }
  if (scene && g.tracks && pts.length) {
    if (movesAsBlock(g)) {
      const pos = g.tracks["0"] ? interpolate(g.tracks["0"], scene.clock) : null;
      if (pos && frame) {
        // The shape keeps its size in metres around where the player is.
        const metres = pts.map((p) => apply(frame.fromRef, p));
        const c = apply(frame.fromRef, centerOf(g.type, pts));
        const at = apply(frame.fromNow, pos);
        pts = metres.map((m) => apply(frame.now, { x: m.x + at.x - c.x, y: m.y + at.y - c.y }));
      } else if (pos) {
        const c = centerOf(g.type, pts);
        pts = pts.map((p) => ({ x: p.x + pos.x - c.x, y: p.y + pos.y - c.y }));
      } else {
        pts = pts.map(follow);
      }
    } else {
      pts = pts.map((p, i) => (g.tracks![String(i)] ? (interpolate(g.tracks![String(i)], scene.clock) ?? follow(p)) : follow(p)));
    }
  } else if (frame) {
    pts = pts.map(follow);
  }
  if (scene && g.anchors) {
    pts = pts.map((p, i) => {
      const id = g.anchors![i];
      const marker = id ? scene.byId.get(id) : null;
      return marker ? centerOf(marker.type, pointsAt(marker, scene)) : p;
    });
  }
  return pts;
}

/** Where to grab a graphic in tracking mode, and which track each handle writes. */
export function trackHandles(g: Graphic, scene: Scene): { index: number; point: Point }[] {
  const pts = pointsAt(g, scene);
  if (movesAsBlock(g)) return [{ index: 0, point: centerOf(g.type, pts) }];
  return pts.map((point, index) => ({ index, point })).filter((h) => !g.anchors?.[h.index]);
}

/**
 * Everything that changes how a graphic looks at this time; equal keys mean
 * an identical picture, so the export only draws a new layer when it changes.
 */
export function stateKey(g: Graphic, local: number, scene?: Scene): string | null {
  const a = alphaAt(g, local);
  if (a <= 0.004) return null;
  let key = `${g.id}:${a.toFixed(2)}`;
  if (g.type === "timer") key += `:${timerText(g, local)}`;
  if (g.glow) key += `:${Math.floor(local * 25)}`;
  if (g.tracks || g.anchors?.some(Boolean) || (g.ground !== undefined && scene?.now)) key += `:${pointsAt(g, scene).map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(" ")}`;
  if (g.type === "lens" && scene?.window) {
    // The window may move the glass: the rim is drawn again only when it really moves.
    const v = lensAt(g, local, scene);
    if (v) key += `:w${v.center.x.toFixed(4)},${v.radius.toFixed(4)}`;
  }
  return key;
}

// -- colours -------------------------------------------------------------------

function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

function withAlpha(hex: string, a: number): string {
  const c = rgb(hex);
  return c ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})` : hex;
}

/** Towards white by `amount` (0 = same colour, 1 = white). */
export function lighten(hex: string, amount: number): string {
  const c = rgb(hex);
  if (!c) return hex;
  const h = (v: number) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, "0");
  return `#${h(c[0])}${h(c[1])}${h(c[2])}`;
}

/** Stays nearly white for most of the entrance, then bursts into the real colour. */
export const flashColor = (hex: string, a: number) => lighten(hex, 1 - Math.pow(Math.max(0, Math.min(1, a)), 2.2));

export const easeOutCubic = (x: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3);

// -- shapes --------------------------------------------------------------------

const px = (p: Point, w: number, h: number): [number, number] => [p.x * w, p.y * h];

function arrowHead(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45));
  ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45));
  ctx.closePath();
  ctx.fill();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const FONT = '600 {size}px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

interface Ellipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rot: number;
}

/** The ellipse of a marker in pixels, with a circle's growth at this moment. */
function markerShape(g: Graphic, pts: [number, number][], alpha: number): Ellipse {
  const [a, b] = [pts[0], pts[1] ?? pts[0]];
  if (g.type === "disc") {
    const r = Math.max(1, (Math.hypot(b[0] - a[0], b[1] - a[1]) / 2) * alpha);
    return { cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, rx: r, ry: r, rot: 0 };
  }
  return { cx: a[0], cy: a[1], rx: Math.abs(b[0] - a[0]) || 1, ry: Math.abs(b[1] - a[1]) || 1, rot: g.rotation ?? 0 };
}

/** Point on the edge of an ellipse on the side facing `from`. */
function ellipseEdge(e: Ellipse, from: [number, number]): [number, number] {
  let dx = from[0] - e.cx;
  let dy = from[1] - e.cy;
  if (Math.hypot(dx, dy) < 1e-6) return [e.cx, e.cy];
  const [cos, sin] = [Math.cos(-e.rot), Math.sin(-e.rot)];
  [dx, dy] = [dx * cos - dy * sin, dx * sin + dy * cos];
  const theta = Math.atan2(dy / e.ry, dx / e.rx);
  const [bx, by] = [e.rx * Math.cos(theta), e.ry * Math.sin(theta)];
  return [e.cx + bx * Math.cos(e.rot) - by * Math.sin(e.rot), e.cy + bx * Math.sin(e.rot) + by * Math.cos(e.rot)];
}

/** A line attached to a marker stops at its edge, so it never covers the player. */
function clipToMarkers(g: Graphic, pts: [number, number][], local: number, w: number, h: number, scene?: Scene): [number, number][] {
  if (!scene || !g.anchors || pts.length < 2) return pts;
  const out = [...pts];
  const ends: [number, number][] = [[0, 1], [pts.length - 1, pts.length - 2]];
  for (const [end, towards] of ends) {
    const id = g.anchors[end];
    const marker = id ? scene.byId.get(id) : null;
    if (!marker || marker.beam) continue;
    const a = alphaAt(marker, local);
    if (a <= 0) continue;
    const shape = markerShape(marker, pointsAt(marker, scene).map((p) => px(p, w, h)), marker.type === "disc" ? a : 1);
    out[end] = ellipseEdge(shape, pts[towards]);
  }
  return out;
}

function strokeOutlined(ctx: CanvasRenderingContext2D, color: string, width: number, trace: () => void) {
  const outline = Math.max(1, width * 0.1);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = width + outline * 2;
  ctx.beginPath();
  trace();
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function glowPhase(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return (h % 1000) / 1000;
}

/** Thickness of a ring, as a share of the marker's size. */
export const RING_BAND = 0.32;
/** The edge of a spotlight's base, as a share of its size: lying on the ground, in perspective. */
export const SPOT_BAND = 0.06;

const GLOW_PERIOD = 2.6;
const GLOW_TAIL = (70 * Math.PI) / 180;
const GLOW_STEPS = 22;

/** Small comet running around a ring; driven by time alone, so preview and export agree. */
function drawGlow(ctx: CanvasRenderingContext2D, e: Ellipse, ringW: number, color: string, local: number, phase: number, alpha: number) {
  const head = ((local / GLOW_PERIOD + phase) % 1) * Math.PI * 2;
  const dot = Math.max(2, ringW * 0.8);
  const [cos, sin] = [Math.cos(e.rot), Math.sin(e.rot)];
  ctx.fillStyle = color;
  for (let i = 0; i < GLOW_STEPS; i++) {
    const f = i / (GLOW_STEPS - 1);
    const angle = head - f * GLOW_TAIL;
    const [lx, ly] = [e.rx * Math.cos(angle), e.ry * Math.sin(angle)];
    ctx.globalAlpha = alpha * Math.pow(1 - f, 1.6);
    ctx.beginPath();
    ctx.arc(e.cx + lx * cos - ly * sin, e.cy + lx * sin + ly * cos, dot * (0.55 + 0.45 * (1 - f)), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = alpha;
}

const BEAM_HEIGHT = 0.42;
const CONE_HEIGHT = 0.6;

/**
 * Vertical beam rising from the ground, with a glow and a bright core at its
 * base. Soft edges come from stacked shapes: canvas filters are missing in the
 * Mac app's web view.
 */
function drawBeam(ctx: CanvasRenderingContext2D, e: Ellipse, color: string, peak: number, alpha: number, top: number, narrow = 0.55, baseRy = Math.max(6, e.rx * 0.32), part: "all" | "base" | "shaft" = "all") {
  const a = peak * alpha;
  if (a <= 0.01 || e.rx < 1) return;
  const radial = (rx: number, ry: number, inner: number) => {
    ctx.save();
    ctx.translate(e.cx, e.cy);
    ctx.scale(1, ry / rx);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    grad.addColorStop(0, withAlpha(color, inner));
    grad.addColorStop(1, withAlpha(color, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  if (part !== "shaft") radial(e.rx * 1.15, baseRy * 1.15, a);
  const steps = part === "base" ? 0 : 18;
  for (let i = 1; i <= steps; i++) {
    const widen = i / steps;
    const grad = ctx.createLinearGradient(e.cx, e.cy, e.cx, top);
    grad.addColorStop(0, withAlpha(color, (a * 0.85) / steps));
    grad.addColorStop(1, withAlpha(color, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(e.cx - e.rx * widen, e.cy);
    ctx.lineTo(e.cx - e.rx * narrow * widen, top);
    ctx.lineTo(e.cx + e.rx * narrow * widen, top);
    ctx.lineTo(e.cx + e.rx * widen, e.cy);
    ctx.closePath();
    ctx.fill();
  }
  if (part !== "shaft") radial(e.rx * 0.6, baseRy * 0.6, Math.min(1, a * 1.6));
  ctx.restore();
}

// Over the players the light veils them, and it must not hide them.
const SHAFT_OVER_PLAYERS = 0.6;

/**
 * A beam, split when its graphic goes under the players: the pool of light lies on the ground under them, the shaft
 * stays in the air in front of them. Cut around the whole body, a shaft shows every error of the mask along the
 * silhouette, at each frame, and a white or black one shows them most.
 */
function drawLight(ctx: CanvasRenderingContext2D, g: Graphic, layer: Layer | undefined, e: Ellipse, color: string, peak: number, alpha: number, top: number, narrow?: number, baseRy?: number) {
  const split = g.under ? layer : undefined;
  if (split === "over") drawBeam(ctx, e, color, peak * SHAFT_OVER_PLAYERS, alpha, top, narrow, baseRy, "shaft");
  else drawBeam(ctx, e, color, peak, alpha, top, narrow, baseRy, split === "under" ? "base" : "all");
}

function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, alpha: number) {
  if (alpha <= 0.05) return;
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.font = FONT.replace("600", "700").replace("{size}", String(size));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.globalAlpha = 0.6 * alpha;
  ctx.fillStyle = "#000";
  ctx.fillText(text, x + size * 0.06, y + size * 0.06);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = "#fff";
  ctx.fillText(text, x, y);
  ctx.restore();
}

// -- on the ground -------------------------------------------------------------

const ASPECT_RATIO = 16 / 9;
/** Stroke width on the ground, in metres per unit of `width`. */
const WIDTH_M = 0.045;

const toPx = (frame: GroundFrame, m: Point, w: number, h: number): [number, number] => {
  const p = apply(frame.now, m);
  return [p.x * w, p.y * h];
};

const unit = (v: Point): Point => {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
};

interface GroundEllipse {
  c: Point;
  u: Point;
  v: Point;
  a: number;
  b: number;
}

/**
 * A round shape as an ellipse in metres: the size drawn in the picture, read on the pitch at that
 * spot, with true right angles on the ground. The perspective then comes from the projection.
 */
function groundEllipse(g: Graphic, scene: Scene | undefined, frame: GroundFrame, grow = 1): GroundEllipse {
  const [p0, p1] = [g.points[0], g.points[1] ?? g.points[0]];
  const c0 = centerOf(g.type, g.points);
  let [dx, dy] = [Math.abs(p1.x - p0.x), Math.abs(p1.y - p0.y)];
  if (g.type === "disc") {
    const r = Math.hypot(dx * ASPECT_RATIO, dy) / 2;
    [dx, dy] = [r / ASPECT_RATIO, r];
  }
  const m0 = apply(frame.fromRef, c0);
  const side = apply(frame.fromRef, { x: c0.x + (dx || 1e-3), y: c0.y });
  const down = apply(frame.fromRef, { x: c0.x, y: c0.y + (dy || 1e-3) });
  const across = { x: side.x - m0.x, y: side.y - m0.y };
  const a = Math.max(0.2, Math.hypot(across.x, across.y));
  const rawB = Math.hypot(down.x - m0.x, down.y - m0.y);
  const b = g.type === "disc" ? a : Math.max(0.2, rawB);
  const base = unit(across);
  const rot = g.rotation ?? 0;
  const u = { x: base.x * Math.cos(rot) - base.y * Math.sin(rot), y: base.x * Math.sin(rot) + base.y * Math.cos(rot) };
  return { c: apply(frame.fromNow, centerOf(g.type, pointsAt(g, scene))), u, v: { x: -u.y, y: u.x }, a: a * grow, b: b * grow };
}

const onEllipse = (e: GroundEllipse, angle: number, k = 1, squash = 1): Point => ({
  x: e.c.x + k * (e.a * e.u.x * Math.cos(angle) + e.b * squash * e.v.x * Math.sin(angle)),
  y: e.c.y + k * (e.a * e.u.y * Math.cos(angle) + e.b * squash * e.v.y * Math.sin(angle)),
});

function traceEllipse(ctx: CanvasRenderingContext2D, e: GroundEllipse, frame: GroundFrame, w: number, h: number, k = 1, squash = 1) {
  for (let i = 0; i < 72; i++) {
    const [x, y] = toPx(frame, onEllipse(e, (i / 72) * Math.PI * 2, k, squash), w, h);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.closePath();
}

/** The ellipse in pixels that holds a shape on the ground: for what rises from it. */
function ellipseBox(e: GroundEllipse, frame: GroundFrame, w: number, h: number): Ellipse {
  const pts = Array.from({ length: 24 }, (_, i) => toPx(frame, onEllipse(e, (i / 24) * Math.PI * 2), w, h));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rx: (x1 - x0) / 2, ry: (y1 - y0) / 2, rot: 0 };
}

/** Where a line coming from `from` meets the edge of a marker on the ground. */
function edgeOnGround(e: GroundEllipse, from: Point): Point {
  const d = { x: from.x - e.c.x, y: from.y - e.c.y };
  const along = (d.x * e.u.x + d.y * e.u.y) / e.a;
  const across = (d.x * e.v.x + d.y * e.v.y) / e.b;
  const l = Math.hypot(along, across);
  return l < 1e-6 ? e.c : { x: e.c.x + d.x / l, y: e.c.y + d.y / l };
}

/** A strip of paint on the grass along a path in metres: narrower far from the camera. */
function traceStrip(ctx: CanvasRenderingContext2D, path: Point[], width: number, frame: GroundFrame, w: number, h: number) {
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  path.forEach((p, i) => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const n = unit({ x: -(b.y - a.y), y: b.x - a.x });
    left.push(toPx(frame, { x: p.x + (n.x * width) / 2, y: p.y + (n.y * width) / 2 }, w, h));
    right.push(toPx(frame, { x: p.x - (n.x * width) / 2, y: p.y - (n.y * width) / 2 }, w, h));
  });
  ctx.moveTo(...left[0]);
  for (const p of [...left.slice(1), ...right.reverse()]) ctx.lineTo(...p);
  ctx.closePath();
}

/** Stretches of a path to paint: all of it, or dashes. */
function dashesOf(path: Point[], dash: number, gap: number): Point[][] {
  const out: Point[][] = [];
  let current: Point[] = [path[0]];
  let left = dash;
  let on = true;
  for (let i = 1; i < path.length; i++) {
    let a = path[i - 1];
    const b = path[i];
    let rest = Math.hypot(b.x - a.x, b.y - a.y);
    while (rest > left) {
      const f = left / rest;
      const q = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
      if (on) {
        current.push(q);
        out.push(current);
      }
      current = [q];
      on = !on;
      rest -= left;
      left = on ? dash : gap;
      a = q;
    }
    left -= rest;
    if (on) current.push(b);
  }
  if (on && current.length > 1) out.push(current);
  return out;
}

function paintStrip(ctx: CanvasRenderingContext2D, g: Graphic, path: Point[], width: number, frame: GroundFrame, w: number, h: number, k: number, color: string) {
  const parts = g.dashed ? dashesOf(path, width * 3, width * 2.2) : [path];
  ctx.beginPath();
  for (const part of parts) traceStrip(ctx, part, width, frame, w, h);
  ctx.lineWidth = Math.max(1, 1.4 * k);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

function paintArrowHead(ctx: CanvasRenderingContext2D, tip: Point, towards: Point, length: number, frame: GroundFrame, w: number, h: number, k: number, color: string) {
  const d = unit({ x: tip.x - towards.x, y: tip.y - towards.y });
  const base = { x: tip.x - d.x * length, y: tip.y - d.y * length };
  const n = { x: -d.y * length * 0.5, y: d.x * length * 0.5 };
  ctx.beginPath();
  ctx.moveTo(...toPx(frame, tip, w, h));
  ctx.lineTo(...toPx(frame, { x: base.x + n.x, y: base.y + n.y }, w, h));
  ctx.lineTo(...toPx(frame, { x: base.x - n.x, y: base.y - n.y }, w, h));
  ctx.closePath();
  ctx.lineWidth = Math.max(1, 1.4 * k);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

/**
 * The corners in metres of a rectangle on the ground: its sides run along the pitch, and it
 * covers the box drawn in the picture. Two opposite corners alone would not do: seen at an
 * angle, they can be nearly on the same pitch line, and the rectangle becomes a strip.
 */
function groundRect(g: Graphic, scene: Scene | undefined, frame: GroundFrame, grow: number): Point[] {
  const [p0, p1] = [g.points[0], g.points[1] ?? g.points[0]];
  const corners = [p0, { x: p1.x, y: p0.y }, p1, { x: p0.x, y: p1.y }].map((p) => apply(frame.fromRef, p));
  const [xs, ys] = [corners.map((p) => p.x), corners.map((p) => p.y)];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // It moves with its centre, when tracked.
  const at = apply(frame.fromNow, centerOf("rect", pointsAt(g, scene)));
  const was = apply(frame.fromRef, centerOf("rect", g.points));
  const [dx, dy] = [at.x - was.x, at.y - was.y];
  const a = { x: x0 + dx, y: y0 + dy };
  const b = { x: a.x + (x1 - x0) * grow, y: a.y + (y1 - y0) * grow };
  const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const [cos, sin] = [Math.cos(g.rotation ?? 0), Math.sin(g.rotation ?? 0)];
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map((p) => ({
    x: c.x + (p.x - c.x) * cos - (p.y - c.y) * sin,
    y: c.y + (p.x - c.x) * sin + (p.y - c.y) * cos,
  }));
}

/** Draws a graphic lying on the grass. False when this kind stays in the plane of the picture. */
function drawOnGround(
  ctx: CanvasRenderingContext2D, g: Graphic, frame: GroundFrame, local: number, alpha: number, color: string,
  w: number, h: number, k: number, scene: Scene | undefined, layer: Layer | undefined,
): boolean {
  const labelSize = (g.size ?? 34) * k;
  const metres = () => pointsAt(g, scene).map((p) => apply(frame.fromNow, p));
  switch (g.type) {
    case "line":
    case "arrow": {
      const path = metres();
      let [a, b] = [path[0], path[path.length - 1]];
      const attach = (end: Point, other: Point, id: string | null | undefined) => {
        const marker = id && scene ? scene.byId.get(id) : null;
        if (!marker || marker.beam || alphaAt(marker, local) <= 0) return end;
        const mf = groundFrame(marker, scene);
        return mf ? edgeOnGround(groundEllipse(marker, scene, mf, marker.type === "disc" ? alphaAt(marker, local) : 1), other) : end;
      };
      [a, b] = [attach(a, b, g.anchors?.[0]), attach(b, a, g.anchors?.[g.anchors.length - 1])];
      const width = Math.max(0.08, g.width * WIDTH_M);
      ctx.shadowBlur = 0;
      if (g.type === "line") {
        paintStrip(ctx, g, [a, b], width, frame, w, h, k, color);
      } else {
        const head = Math.max(1.8, width * 5);
        const d = unit({ x: b.x - a.x, y: b.y - a.y });
        paintStrip(ctx, g, [a, { x: b.x - d.x * head * 0.7, y: b.y - d.y * head * 0.7 }], width, frame, w, h, k, color);
        paintArrowHead(ctx, b, a, head, frame, w, h, k, color);
      }
      return true;
    }
    case "curve": {
      const pts = metres();
      const line = curvePoints(pts.length >= 3 ? pts : [pts[0], pts[0], pts[pts.length - 1]]);
      const width = Math.max(0.08, g.width * WIDTH_M);
      const head = Math.max(1.8, width * 5);
      let keep = line.length - 1;
      const tip = line[keep];
      while (keep > 1 && Math.hypot(line[keep].x - tip.x, line[keep].y - tip.y) < head * 0.7) keep--;
      ctx.shadowBlur = 0;
      paintStrip(ctx, g, line.slice(0, keep + 1), width, frame, w, h, k, color);
      paintArrowHead(ctx, tip, line[keep], head, frame, w, h, k, color);
      return true;
    }
    case "freehand": {
      const pts = metres();
      const count = g.fadeIn > 0 ? Math.max(2, Math.round(alpha * (pts.length - 1)) + 1) : pts.length;
      ctx.shadowBlur = 0;
      paintStrip(ctx, g, pts.slice(0, count), Math.max(0.08, g.width * WIDTH_M), frame, w, h, k, color);
      return true;
    }
    case "disc":
    case "circle": {
      const e = groundEllipse(g, scene, frame, g.type === "disc" ? alpha : 1);
      ctx.shadowBlur = 0;
      if (g.beam) {
        drawLight(ctx, g, layer, ellipseBox(e, frame, w, h), color, Math.max(0.25, Math.min(0.95, (g.fill ?? 0.35) * 2)), alpha, ellipseBox(e, frame, w, h).cy - h * BEAM_HEIGHT);
      } else if (g.ring) {
        const band = g.band ?? RING_BAND;
        if (g.fill && g.type === "disc") {
          ctx.fillStyle = withAlpha(color, g.fill);
          ctx.beginPath();
          traceEllipse(ctx, e, frame, w, h);
          ctx.fill();
        }
        ctx.beginPath();
        traceEllipse(ctx, e, frame, w, h);
        traceEllipse(ctx, e, frame, w, h, 1 - band);
        ctx.lineWidth = Math.max(1, 2 * k);
        ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fill("evenodd");
        if (g.glow) {
          const head = ((local / GLOW_PERIOD + glowPhase(g.id)) % 1) * Math.PI * 2;
          ctx.fillStyle = g.glow === "match" ? lighten(color, 0.55) : "#ffffff";
          for (let i = 0; i < GLOW_STEPS; i++) {
            const f = i / (GLOW_STEPS - 1);
            const angle = head - f * GLOW_TAIL;
            const [from, to] = [angle - 0.09, angle + 0.09];
            ctx.globalAlpha = alpha * Math.pow(1 - f, 1.6);
            ctx.beginPath();
            const corners = [onEllipse(e, from), onEllipse(e, to), onEllipse(e, to, 1 - band), onEllipse(e, from, 1 - band)];
            corners.forEach((p, n) => (n ? ctx.lineTo(...toPx(frame, p, w, h)) : ctx.moveTo(...toPx(frame, p, w, h))));
            ctx.closePath();
            ctx.fill();
          }
          ctx.globalAlpha = alpha;
        }
      } else {
        const squash = g.flash ? Math.max(0.001, easeOutCubic(alpha)) : 1;
        if (g.flash) ctx.globalAlpha = 1;
        ctx.beginPath();
        traceEllipse(ctx, e, frame, w, h, 1, squash);
        if (g.fill) {
          ctx.fillStyle = withAlpha(color, g.fill);
          ctx.fill();
        }
        ctx.lineWidth = Math.max(1, g.width * k);
        ctx.stroke();
      }
      if (g.label && g.type === "circle" && !(g.under && layer === "over")) {
        const [x, y] = toPx(frame, e.c, w, h);
        drawLabel(ctx, g.label, x, y, labelSize, alpha);
      }
      return true;
    }
    case "rect": {
      const quad = groundRect(g, scene, frame, alpha);
      ctx.beginPath();
      quad.forEach((p, i) => (i ? ctx.lineTo(...toPx(frame, p, w, h)) : ctx.moveTo(...toPx(frame, p, w, h))));
      ctx.closePath();
      ctx.shadowBlur = 0;
      if (g.fill) {
        ctx.fillStyle = withAlpha(color, g.fill);
        ctx.fill();
      }
      ctx.lineWidth = Math.max(1, g.width * k);
      ctx.stroke();
      if (g.label) {
        const [x, y] = toPx(frame, { x: (quad[0].x + quad[2].x) / 2, y: (quad[0].y + quad[2].y) / 2 }, w, h);
        drawLabel(ctx, g.label, x, y, labelSize, alpha);
      }
      return true;
    }
    case "zone": {
      const pts = metres();
      const c = { x: pts.reduce((n, p) => n + p.x, 0) / pts.length, y: pts.reduce((n, p) => n + p.y, 0) / pts.length };
      const [cos, sin] = [Math.cos(g.rotation ?? 0), Math.sin(g.rotation ?? 0)];
      const squash = g.flash ? Math.max(0.001, easeOutCubic(alpha)) : 1;
      if (g.flash) ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const [dx, dy] = [p.x - c.x, (p.y - c.y) * squash];
        const q = toPx(frame, { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos }, w, h);
        if (i) ctx.lineTo(...q);
        else ctx.moveTo(...q);
      });
      ctx.closePath();
      ctx.fillStyle = withAlpha(color, g.fill ?? 0.28);
      ctx.fill();
      if (!g.fillOnly) {
        ctx.lineWidth = Math.max(1, g.width * k);
        ctx.stroke();
      }
      return true;
    }
    case "spotlight": {
      const e = groundEllipse(g, scene, frame);
      ctx.shadowBlur = 0;
      if (layer !== "under" && darkens(g)) {
        ctx.beginPath();
        ctx.rect(0, 0, w, h);
        traceEllipse(ctx, e, frame, w, h);
        ctx.fillStyle = `rgba(0, 0, 0, ${g.fill ?? 0.55})`;
        ctx.fill("evenodd");
      }
      const box = ellipseBox(e, frame, w, h);
      if (g.cone) drawLight(ctx, g, layer, box, g.color, 0.6, alpha, Math.max(0, box.cy - h * CONE_HEIGHT), 0.14, box.ry);
      if (layer !== "over" || !g.under) {
        ctx.beginPath();
        traceEllipse(ctx, e, frame, w, h);
        if (g.band === undefined) {
          // Spotlights made before the edge could be set: a line of fixed width.
          ctx.lineWidth = Math.max(1, g.width * k);
          ctx.stroke();
        } else if (g.band > 0) {
          traceEllipse(ctx, e, frame, w, h, 1 - g.band);
          ctx.fillStyle = color;
          ctx.fill("evenodd");
        }
      }
      return true;
    }
    default:
      return false;
  }
}

/** The outline of a lens: a circle, or a rectangle a little wider than tall. */
export function tracePlate(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, square: boolean) {
  if (square) ctx.rect(x - r, y - r, r * 2, r * 2);
  else ctx.arc(x, y, r, 0, Math.PI * 2);
}

/** Draw one graphic on a canvas of size w×h (the 16:9 frame). */
export function drawGraphic(ctx: CanvasRenderingContext2D, g: Graphic, local: number, w: number, h: number, scene?: Scene, layer?: Layer) {
  const alpha = alphaAt(g, local);
  if (alpha <= 0) return;
  // A spotlight is in both: the darkness and the shaft of light fall on the players, the pool of light is under them.
  if (layer && !inLayer(g, layer)) return;
  const k = h / 1080;
  const pts = pointsAt(g, scene).map((p) => px(p, w, h));
  if (!pts.length) return;
  const color = g.flash ? flashColor(g.color, alpha) : g.color;
  const lineWidth = Math.max(1, g.width * k);
  const labelSize = (g.size ?? 34) * k;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 6 * k;
  const frame = groundFrame(g, scene);
  if (frame && drawOnGround(ctx, g, frame, local, alpha, color, w, h, k, scene, layer)) {
    ctx.restore();
    return;
  }
  if (g.dashed) ctx.setLineDash([g.width * 2.6 * k, g.width * 2 * k]);

  switch (g.type) {
    case "line": {
      const [a, b] = clipToMarkers(g, [pts[0], pts[pts.length - 1]], local, w, h, scene);
      ctx.shadowBlur = 0;
      strokeOutlined(ctx, color, lineWidth, () => {
        ctx.moveTo(...a);
        ctx.lineTo(...b);
      });
      break;
    }
    case "freehand": {
      // A hand stroke draws itself while it enters.
      const count = g.fadeIn > 0 ? Math.max(2, Math.round(alpha * (pts.length - 1)) + 1) : pts.length;
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (const p of pts.slice(1, count)) ctx.lineTo(...p);
      ctx.stroke();
      break;
    }
    case "arrow": {
      const [a, b] = clipToMarkers(g, [pts[0], pts[pts.length - 1]], local, w, h, scene);
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const head = Math.max(14 * k, g.width * 3.2 * k);
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.lineTo(b[0] - Math.cos(angle) * head * 0.6, b[1] - Math.sin(angle) * head * 0.6);
      ctx.stroke();
      ctx.setLineDash([]);
      arrowHead(ctx, b[0], b[1], angle, head);
      break;
    }
    case "curve": {
      const [a, c, b] = pts.length >= 3 ? pts : [pts[0], pts[0], pts[pts.length - 1]];
      const angle = Math.atan2(b[1] - c[1], b[0] - c[0]);
      const head = Math.max(14 * k, g.width * 3.2 * k);
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.quadraticCurveTo(c[0], c[1], b[0] - Math.cos(angle) * head * 0.6, b[1] - Math.sin(angle) * head * 0.6);
      ctx.stroke();
      ctx.setLineDash([]);
      arrowHead(ctx, b[0], b[1], angle, head);
      break;
    }
    case "disc":
    case "circle": {
      const e = markerShape(g, pts, g.type === "disc" ? alpha : 1);
      if (g.beam) {
        drawLight(ctx, g, layer, e, color, Math.max(0.25, Math.min(0.95, (g.fill ?? 0.35) * 2)), alpha, e.cy - h * BEAM_HEIGHT);
      } else if (g.ring) {
        ctx.shadowBlur = 0;
        const ringW = Math.max(4 * k, Math.min(e.rx, e.ry) * (g.band ?? RING_BAND));
        const inner: Ellipse = { ...e, rx: Math.max(1, e.rx - ringW / 2), ry: Math.max(1, e.ry - ringW / 2) };
        if (g.fill && g.type === "disc") {
          ctx.fillStyle = withAlpha(color, g.fill);
          ctx.beginPath();
          ctx.ellipse(e.cx, e.cy, e.rx, e.ry, e.rot, 0, Math.PI * 2);
          ctx.fill();
        }
        strokeOutlined(ctx, color, ringW, () => ctx.ellipse(inner.cx, inner.cy, inner.rx, inner.ry, inner.rot, 0, Math.PI * 2));
        if (g.glow) drawGlow(ctx, inner, ringW, g.glow === "match" ? lighten(color, 0.55) : "#ffffff", local, glowPhase(g.id), alpha);
      } else {
        // With the flash the ellipse opens from its centre instead of fading in.
        const ry = g.flash ? e.ry * easeOutCubic(alpha) : e.ry;
        if (g.flash) ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.ellipse(e.cx, e.cy, e.rx, Math.max(0.01, ry), e.rot, 0, Math.PI * 2);
        if (g.fill) {
          ctx.fillStyle = withAlpha(color, g.fill);
          ctx.fill();
        }
        ctx.stroke();
      }
      if (g.label && g.type === "circle" && !(g.under && layer === "over")) drawLabel(ctx, g.label, e.cx, e.cy, labelSize, alpha);
      break;
    }
    case "rect": {
      // A rectangle grows from its first corner while it enters.
      const [a, full] = [pts[0], pts[1] ?? pts[0]];
      const b: [number, number] = [a[0] + (full[0] - a[0]) * alpha, a[1] + (full[1] - a[1]) * alpha];
      const [cx, cy] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(g.rotation ?? 0);
      ctx.translate(-cx, -cy);
      ctx.beginPath();
      ctx.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      if (g.fill) {
        ctx.fillStyle = withAlpha(color, g.fill);
        ctx.fill();
      }
      ctx.stroke();
      ctx.restore();
      if (g.label) drawLabel(ctx, g.label, cx, cy, labelSize, alpha);
      break;
    }
    case "zone": {
      const [cx, cy] = [pts.reduce((n, p) => n + p[0], 0) / pts.length, pts.reduce((n, p) => n + p[1], 0) / pts.length];
      if (g.flash) ctx.globalAlpha = 1;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, g.flash ? Math.max(0.001, easeOutCubic(alpha)) : 1);
      ctx.rotate(g.rotation ?? 0);
      ctx.translate(-cx, -cy);
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (const p of pts.slice(1)) ctx.lineTo(...p);
      ctx.closePath();
      ctx.fillStyle = withAlpha(color, g.fill ?? 0.28);
      ctx.fill();
      if (!g.fillOnly) ctx.stroke();
      ctx.restore();
      break;
    }
    case "spotlight": {
      const [c, e] = [pts[0], pts[1] ?? pts[0]];
      const rx = Math.abs(e[0] - c[0]) || 1;
      const ry = Math.abs(e[1] - c[1]) || 1;
      ctx.shadowBlur = 0;
      if (layer !== "under" && darkens(g)) {
        ctx.beginPath();
        ctx.rect(0, 0, w, h);
        ctx.ellipse(c[0], c[1], rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(0, 0, 0, ${g.fill ?? 0.55})`;
        ctx.fill("evenodd");
      }
      if (g.cone) drawLight(ctx, g, layer, { cx: c[0], cy: c[1], rx, ry, rot: 0 }, g.color, 0.6, alpha, Math.max(0, c[1] - h * CONE_HEIGHT), 0.14, ry);
      if (layer !== "over" || !g.under) {
        ctx.beginPath();
        ctx.ellipse(c[0], c[1], rx, ry, 0, 0, Math.PI * 2);
        if (g.band === undefined) {
          ctx.stroke();
        } else if (g.band > 0) {
          ctx.ellipse(c[0], c[1], rx * (1 - g.band), ry * (1 - g.band), 0, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill("evenodd");
        }
      }
      break;
    }
    case "lens": {
      // The rim and the mark on the spot; the magnified picture goes under them, by another path.
      const view = lensAt(g, local, scene);
      if (!view || view.radius * w < 1) break;
      ctx.globalAlpha = 1;
      const r = view.radius * w;
      const [cx, cy, tx, ty] = [view.center.x * w, view.center.y * h, view.target.x * w, view.target.y * h];
      const small = r / view.zoom;
      const apart = Math.hypot(cx - tx, cy - ty);
      if (apart > r + small) {
        const [ux, uy] = [(cx - tx) / apart, (cy - ty) / apart];
        const edge = (radius: number) => {
          if (!view.square) return radius;
          return radius / Math.max(Math.abs(ux), Math.abs(uy));
        };
        ctx.beginPath();
        ctx.moveTo(tx + ux * edge(small), ty + uy * edge(small));
        ctx.lineTo(cx - ux * edge(r), cy - uy * edge(r));
        ctx.stroke();
        ctx.beginPath();
        tracePlate(ctx, tx, ty, small, view.square);
        ctx.stroke();
      }
      ctx.beginPath();
      tracePlate(ctx, cx, cy, r, view.square);
      ctx.stroke();
      break;
    }
    case "text":
    case "timer": {
      const text = g.type === "timer" ? timerText(g, local) : (g.text ?? "");
      if (!text) break;
      const size = (g.size ?? 44) * k;
      ctx.shadowBlur = 0;
      ctx.font = FONT.replace("{size}", String(size));
      ctx.textBaseline = "middle";
      const lines = text.split("\n");
      const widths = lines.map((l) => ctx.measureText(l).width);
      const padX = size * 0.45;
      const padY = size * 0.3;
      const lineH = size * 1.2;
      const boxW = Math.max(...widths) + padX * 2;
      const boxH = lines.length * lineH + padY * 2 - (lineH - size);
      const [x, y] = pts[0];
      if (g.noBox) {
        ctx.shadowColor = "rgba(0,0,0,0.85)";
        ctx.shadowBlur = size * 0.18;
      } else {
        ctx.fillStyle = "rgba(10, 12, 15, 0.78)";
        roundRect(ctx, x, y, boxW, boxH, size * 0.22);
        ctx.fill();
        ctx.fillStyle = g.color;
        ctx.fillRect(x, y, Math.max(3, size * 0.12), boxH);
      }
      ctx.fillStyle = g.color;
      lines.forEach((l, i) => ctx.fillText(l, x + padX, y + padY + size / 2 + i * lineH));
      break;
    }
  }
  ctx.restore();
}

export function drawAll(
  ctx: CanvasRenderingContext2D, graphics: Graphic[], local: number, w: number, h: number, clock = local, layer?: Layer,
  view?: GroundView | null, time = clock, window?: CutWindow,
) {
  const scene = sceneOf(graphics, clock, view, time, window);
  for (const g of graphics) drawGraphic(ctx, g, local, w, h, scene, layer);
}

/** The whole picture of a title card: background and centred text. */
export const inLayer = (g: Graphic, layer: Layer) => (layer === "under" ? !!g.under : !g.under || darkens(g) || !!g.cone && g.type === "spotlight" || !!g.beam);

export function drawCard(ctx: CanvasRenderingContext2D, card: Pick<CardItem, "label" | "title" | "lineup" | "numbers">, w: number, h: number, withBackground = true, look?: StudioLook) {
  if (card.numbers) {
    drawNumbersCard(ctx, card.numbers, w, h, look);
    return;
  }
  if (card.lineup) {
    drawLineupCard(ctx, card.lineup, w, h, look);
    return;
  }
  if (card.title) {
    drawTitleCard(ctx, card.title, w, h, look);
    return;
  }
  ctx.save();
  if (withBackground) {
    ctx.fillStyle = CARD_BACKGROUND;
    ctx.fillRect(0, 0, w, h);
  }
  const size = Math.max(16, Math.min(w, h) * 0.07);
  ctx.font = FONT.replace("600", "700").replace("{size}", String(size));
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lines = wrap(ctx, card.label, w * 0.84);
  const lineH = size * 1.25;
  lines.forEach((line, i) => ctx.fillText(line, w / 2, h / 2 + (i - (lines.length - 1) / 2) * lineH));
  ctx.restore();
}

/** With no team to take them from. */
const NEUTRAL_LOOK = lookFrom("home", "#e6ad46", undefined, null);
const BANNER_TITLE = '700 {size}px "Barlow Condensed", "Arial Narrow", sans-serif';
const BANNER_NUMBER = '800 {size}px "Barlow Condensed", "Arial Narrow", sans-serif';
const BANNER_TEXT = '400 {size}px Inter, -apple-system, Helvetica, Arial, sans-serif';

/** A canvas only uses a font already loaded: wait for this before drawing the banner for export. */
export async function bannerFonts(info: BannerInfo): Promise<void> {
  const words = `${info.title}${info.team}${info.number}/${info.total}`;
  await Promise.all([
    document.fonts.load(BANNER_TITLE.replace("{size}", "52"), words.toUpperCase()),
    document.fonts.load(BANNER_NUMBER.replace("{size}", "88"), String(info.number)),
    document.fonts.load(BANNER_TEXT.replace("{size}", "22"), info.text || "a"),
    info.look?.logo ? logoReady(info.look.logo) : undefined,
  ]);
}

/** Cuts a line that does not fit, with an ellipsis. */
function fitted(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** Height of the part of a vertical video that the apps of reels and stories cover with their own buttons, at 1080 wide. */
export const BANNER_SAFE_BOTTOM = 230;

/**
 * The band along the bottom: crest, title and description, number. Measures at 1080p, on the short side:
 * on 16:9 the design is 1920 wide; on a vertical or square video the band is as wide as the video,
 * the number stays at the right edge and the title has less room. On a vertical video it sits above
 * the part the apps cover.
 */
export function drawBanner(ctx: CanvasRenderingContext2D, info: BannerInfo, w: number, h: number) {
  const s = Math.min(w, h) / 1080;
  // Design width: 1920 on 16:9; positions from the right are measured from it.
  const W = w / s;
  const x = (px: number) => (px < 0 ? W + px : px) * s;
  const font = (template: string, size: number) => template.replace("{size}", String(size * s));
  const look = info.look ?? NEUTRAL_LOOK;
  ctx.save();
  if (h > w * 1.2) ctx.translate(0, -BANNER_SAFE_BOTTOM * s);
  ctx.fillStyle = look.background;
  ctx.fillRect(0, h - 120 * s, w, 120 * s);
  ctx.fillStyle = look.accent;
  ctx.fillRect(0, h - 120 * s, x(162), 120 * s);
  ctx.fillRect(x(-162), h - 120 * s, w - x(-162), 120 * s);
  ctx.fillRect(0, h - 6 * s, w, 6 * s);

  ctx.textBaseline = "alphabetic";
  const logo = look.logo ? imageOf(look.logo) : null;
  if (logo) {
    const fit = Math.min(x(126) / logo.naturalWidth, (96 * s) / logo.naturalHeight);
    const [lw, lh] = [logo.naturalWidth * fit, logo.naturalHeight * fit];
    // A shadow detaches a crest whose border has the same colour as the block.
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 8 * s;
    ctx.shadowOffsetY = 2 * s;
    ctx.drawImage(logo, x(81) - lw / 2, h - 63 * s - lh / 2, lw, lh);
    ctx.restore();
  } else if (!look.logo || imageFailed(look.logo)) {
    // No crest (or one that cannot be read): the name, shrunk to fit and never cut.
    const team = info.team.toUpperCase();
    ctx.textAlign = "center";
    ctx.fillStyle = look.onAccent;
    ctx.font = BANNER_TITLE.replace("{size}", String(sizeToFit(ctx, BANNER_TITLE, [team], 34 * s, x(140))));
    ctx.fillText(team, x(81), h - 51 * s);
  }

  ctx.textAlign = "left";
  ctx.fillStyle = "#f2f5fa";
  ctx.font = font(BANNER_TITLE, 52);
  // With no description the title sits in the middle of the band.
  ctx.fillText(fitted(ctx, info.title.toUpperCase(), x(-450)), x(210), h - (info.text ? 56 : 42) * s);
  if (info.text) {
    ctx.fillStyle = "#b4bfcc";
    ctx.font = font(BANNER_TEXT, 22);
    ctx.fillText(fitted(ctx, info.text, x(-450)), x(210), h - 24 * s);
  }

  ctx.textAlign = "center";
  ctx.fillStyle = look.onAccent;
  ctx.font = font(BANNER_NUMBER, 88);
  ctx.fillText(String(info.number).padStart(2, "0"), x(-81), h - 25 * s);
  ctx.restore();
}

const TITLE_TEXT_BOLD = '600 {size}px Inter, -apple-system, Helvetica, Arial, sans-serif';

/** Crests by source, the most recently used last: bounded, since each one can be a long data URL. */
const images = new Map<string, { img: HTMLImageElement; failed: boolean }>();
export const IMAGE_CACHE_SIZE = 20;

function imageEntry(src: string): { img: HTMLImageElement; failed: boolean } {
  let entry = images.get(src);
  if (entry) {
    images.delete(src);
  } else {
    const img = new Image();
    const created = { img, failed: false };
    img.onerror = () => {
      created.failed = true;
    };
    img.src = src;
    entry = created;
  }
  images.set(src, entry);
  while (images.size > IMAGE_CACHE_SIZE) images.delete(images.keys().next().value as string);
  return entry;
}

/** A crest ready to draw, or null while it loads or if it cannot be read: the preview redraws by itself. */
function imageOf(src: string): HTMLImageElement | null {
  const { img } = imageEntry(src);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

/** True when a crest cannot be read: what it stands for is written instead. */
function imageFailed(src: string): boolean {
  const { img, failed } = imageEntry(src);
  return failed || (img.complete && img.naturalWidth === 0 && !!img.src);
}

/** How many crests are kept (for tests). */
export const cachedImages = () => images.size;

/** A crest decoded, so that it can be drawn right away; resolves also when it cannot be read. */
async function logoReady(src: string): Promise<void> {
  const { img } = imageEntry(src);
  try {
    await img.decode();
  } catch {
    // Broken or unreachable: drawn with the name instead.
  }
}

/** Fonts and crest of a title card: wait for these before drawing it for export. */
export async function titleAssets(t: TitleCard, look?: StudioLook): Promise<void> {
  const words = `${t.eyebrow}${t.team}${t.phase}`.toUpperCase();
  await Promise.all([
    document.fonts.load(BANNER_NUMBER.replace("{size}", "300"), words),
    document.fonts.load(BANNER_TITLE.replace("{size}", "104"), words),
    document.fonts.load(BANNER_TEXT.replace("{size}", "30"), `${t.text}${t.credit_label}` || "a"),
    document.fonts.load(TITLE_TEXT_BOLD.replace("{size}", "28"), t.credits || "a"),
  ]);
  const crest = t.logo ?? look?.logo;
  if (crest) {
    await logoReady(crest);
  }
}

/** ctx.letterSpacing is not in every WebKit: letter by letter draws the same everywhere. */
function fillSpaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, space: number): number {
  let at = x;
  for (const ch of text) {
    ctx.fillText(ch, at, y);
    at += ctx.measureText(ch).width + space;
  }
  return at;
}

/** Largest size up to `size` at which all the lines fit the width. */
function sizeToFit(ctx: CanvasRenderingContext2D, template: string, lines: string[], size: number, maxWidth: number): number {
  ctx.font = template.replace("{size}", String(size));
  const widest = Math.max(1, ...lines.map((line) => ctx.measureText(line).width));
  return widest > maxWidth ? (size * maxWidth) / widest : size;
}

/** A card narrower than this ratio is laid out for vertical and square videos. */
const STACKED_BELOW = 1.2;

/** The opening card, opaque so it also covers the plain background of the export. Measures at 1080p. */
export function drawTitleCard(ctx: CanvasRenderingContext2D, t: TitleCard, w: number, h: number, look: StudioLook = NEUTRAL_LOOK) {
  if (w / h < STACKED_BELOW) {
    drawStackedTitleCard(ctx, t, w, h, look);
    return;
  }
  const s = h / 1080;
  const x = (px: number) => (px / 1920) * w;
  const COLUMN = x(860);
  ctx.save();
  ctx.fillStyle = look.background;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = look.accent;
  ctx.fillRect(x(120), 110 * s, x(56), 6 * s);
  ctx.fillRect(0, 1070 * s, w, 10 * s);
  ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
  ctx.fillRect(x(120), 894 * s, x(800), Math.max(1, s));

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#9fb0c2";
  ctx.font = BANNER_TITLE.replace("{size}", String(30 * s));
  fillSpaced(ctx, t.eyebrow.toUpperCase(), x(196), 125 * s, 5.2 * s);

  const team = t.team.toUpperCase();
  ctx.fillStyle = "#f2f6fa";
  const teamSize = sizeToFit(ctx, BANNER_NUMBER, [team], 300 * s, COLUMN);
  ctx.font = BANNER_NUMBER.replace("{size}", String(teamSize));
  fillSpaced(ctx, team, x(120), 454 * s, -teamSize * 0.013);

  const rows = t.phase.toUpperCase().split("\n").slice(0, 2);
  ctx.fillStyle = look.accent;
  ctx.font = BANNER_TITLE.replace("{size}", String(sizeToFit(ctx, BANNER_TITLE, rows, 104 * s, COLUMN)));
  rows.forEach((row, i) => ctx.fillText(row, x(120), (578 + i * 98) * s));

  ctx.fillStyle = "#b4bfcc";
  ctx.font = BANNER_TEXT.replace("{size}", String(30 * s));
  const lines = wrap(ctx, t.text, x(800));
  lines.slice(0, 2).forEach((line, i) => ctx.fillText(i === 1 && lines.length > 2 ? fitted(ctx, `${line} ${lines[2]}`, x(800)) : line, x(120), (760 + i * 43) * s));

  ctx.fillStyle = "#7a8a9c";
  ctx.font = BANNER_TEXT.replace("{size}", String(18 * s));
  fillSpaced(ctx, t.credit_label.toUpperCase(), x(120), 940 * s, 2.7 * s);
  ctx.fillStyle = "#ffffff";
  ctx.font = TITLE_TEXT_BOLD.replace("{size}", String(28 * s));
  ctx.fillText(fitted(ctx, t.credits, x(800)), x(120), 977 * s);

  // A crest of the card's own only on cards made before crests belonged to the sequence.
  const crest = t.logo ?? look.logo;
  const logo = crest ? imageOf(crest) : null;
  if (logo) {
    const fit = Math.min(x(823) / logo.naturalWidth, (550 * s) / logo.naturalHeight);
    const lw = logo.naturalWidth * fit;
    const lh = logo.naturalHeight * fit;
    ctx.drawImage(logo, x(1428.5) - lw / 2, 495 * s - lh / 2, lw, lh);
  } else if (crest && imageFailed(crest) && team) {
    // A crest that cannot be read: the team's name in its place.
    ctx.textAlign = "center";
    ctx.fillStyle = look.accent;
    ctx.font = BANNER_NUMBER.replace("{size}", String(sizeToFit(ctx, BANNER_NUMBER, [team], 160 * s, x(780))));
    ctx.fillText(team, x(1428.5), 550 * s);
  }
  ctx.restore();
}

/** The title card of a vertical or square video: the crest above, the words stacked below. Measures at 1080 wide. */
function drawStackedTitleCard(ctx: CanvasRenderingContext2D, t: TitleCard, w: number, h: number, look: StudioLook) {
  const s = w / 1080;
  const left = 90 * s;
  const column = w - 2 * left;
  const top = h - 780 * s;
  ctx.save();
  ctx.fillStyle = look.background;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = look.accent;
  ctx.fillRect(left, top, 56 * s, 6 * s);
  ctx.fillRect(0, h - 10 * s, w, 10 * s);
  ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
  ctx.fillRect(left, top + 615 * s, column, Math.max(1, s));

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#9fb0c2";
  ctx.font = BANNER_TITLE.replace("{size}", String(30 * s));
  fillSpaced(ctx, t.eyebrow.toUpperCase(), left + 76 * s, top + 15 * s, 5.2 * s);

  const team = t.team.toUpperCase();
  ctx.fillStyle = "#f2f6fa";
  const teamSize = sizeToFit(ctx, BANNER_NUMBER, [team], 230 * s, column);
  ctx.font = BANNER_NUMBER.replace("{size}", String(teamSize));
  fillSpaced(ctx, team, left, top + 240 * s, -teamSize * 0.013);

  const rows = t.phase.toUpperCase().split("\n").slice(0, 2);
  ctx.fillStyle = look.accent;
  ctx.font = BANNER_TITLE.replace("{size}", String(sizeToFit(ctx, BANNER_TITLE, rows, 92 * s, column)));
  rows.forEach((row, i) => ctx.fillText(row, left, top + (345 + i * 86) * s));

  ctx.fillStyle = "#b4bfcc";
  ctx.font = BANNER_TEXT.replace("{size}", String(30 * s));
  const lines = wrap(ctx, t.text, column);
  lines.slice(0, 2).forEach((line, i) => ctx.fillText(i === 1 && lines.length > 2 ? fitted(ctx, `${line} ${lines[2]}`, column) : line, left, top + (520 + i * 43) * s));

  ctx.fillStyle = "#7a8a9c";
  ctx.font = BANNER_TEXT.replace("{size}", String(18 * s));
  fillSpaced(ctx, t.credit_label.toUpperCase(), left, top + 660 * s, 2.7 * s);
  ctx.fillStyle = "#ffffff";
  ctx.font = TITLE_TEXT_BOLD.replace("{size}", String(28 * s));
  ctx.fillText(fitted(ctx, t.credits, column), left, top + 697 * s);

  // The crest fills the room above the words.
  const crest = t.logo ?? look.logo;
  const logo = crest ? imageOf(crest) : null;
  const [areaTop, areaBottom] = [80 * s, top - 60 * s];
  const areaH = Math.max(0, areaBottom - areaTop);
  if (logo && areaH > 40 * s) {
    const fit = Math.min((640 * s) / logo.naturalWidth, Math.min(areaH, 700 * s) / logo.naturalHeight);
    const lw = logo.naturalWidth * fit;
    const lh = logo.naturalHeight * fit;
    ctx.drawImage(logo, w / 2 - lw / 2, (areaTop + areaBottom) / 2 - lh / 2, lw, lh);
  } else if (crest && !logo && imageFailed(crest) && team && areaH > 40 * s) {
    ctx.textAlign = "center";
    ctx.fillStyle = look.accent;
    ctx.font = BANNER_NUMBER.replace("{size}", String(sizeToFit(ctx, BANNER_NUMBER, [team], Math.min(160 * s, areaH * 0.6), column)));
    ctx.fillText(team, w / 2, (areaTop + areaBottom) / 2 + 40 * s);
  }
  ctx.restore();
}

// -- line-up card --------------------------------------------------------------

/** Radius of a player's disc, in pixels at 1080p. */
const LINEUP_DISC = 37;
const LINEUP_NAME = 31;

/** Whether the bench stands beside the pitch: not when it is hidden, nor when nobody is on it. */
export const lineupBench = (card: Pick<LineupCard, "showBench" | "bench">) => card.showBench && card.bench.length > 0;

/** How a line-up card is laid out: for 16:9, for 9:16 (pitch upright, bench below) or for 1:1 (pitch upright, bench beside). */
export type LineupShape = "16:9" | "9:16" | "1:1";

/** The layout of a card drawn w×h. */
export function lineupShape(w: number, h: number): LineupShape {
  const ratio = w / h;
  return ratio >= STACKED_BELOW ? "16:9" : ratio < 0.8 ? "9:16" : "1:1";
}

/** The layout of the cards of a montage in this format. */
export const shapeOfFormat = (format?: string): LineupShape => (format === "9:16" || format === "1:1" ? format : "16:9");

interface LineupGeometry {
  /** The card's size in reference pixels: 1920×1080, 1080×1920 or 1080×1080. */
  w: number;
  h: number;
  pitch: { x: number; y: number; w: number; h: number };
  /** Upright: the team attacks upwards, its left on the left. */
  upright: boolean;
  /** Size of discs and names against the 16:9 card. */
  disc: number;
}

/** Where the pitch is in each layout, in reference pixels: smaller when the bench takes room. */
function lineupGeometry(card: Pick<LineupCard, "showBench" | "bench" | "coach">, shape: LineupShape = "16:9"): LineupGeometry {
  const bench = lineupBench(card);
  if (shape === "9:16") {
    // Nothing under 1920 − BANNER_SAFE_BOTTOM, where the apps put their buttons.
    return { w: 1080, h: 1920, upright: true, disc: 1, pitch: { x: 60, y: 390, w: 960, h: bench ? 840 : card.coach.trim() ? 1230 : 1300 } };
  }
  if (shape === "1:1") {
    return { w: 1080, h: 1080, upright: true, disc: 0.82, pitch: bench ? { x: 60, y: 250, w: 620, h: 770 } : { x: 190, y: 250, w: 700, h: 700 } };
  }
  return { w: 1920, h: 1080, upright: false, disc: 1, pitch: { x: 120, y: 236, w: bench ? 1250 : 1680, h: 764 } };
}

/** The pitch of a line-up card in reference pixels (1920×1080 for 16:9): narrower when the bench stands beside it. */
export function lineupPitch(card: Pick<LineupCard, "showBench" | "bench"> & { coach?: string }, shape: LineupShape = "16:9"): { x: number; y: number; w: number; h: number } {
  return lineupGeometry({ coach: "", ...card }, shape).pitch;
}

/** Where a place on the pitch is, in reference pixels. */
function pitchToCard(g: LineupGeometry, spot: { x: number; y: number }): Point {
  const p = g.pitch;
  return g.upright ? { x: p.x + spot.y * p.w, y: p.y + (1 - spot.x) * p.h } : { x: p.x + spot.x * p.w, y: p.y + spot.y * p.h };
}

/** Where a starter's disc is, as shares of the card. */
export function lineupPoint(card: LineupCard, spot: { x: number; y: number }, shape: LineupShape = "16:9"): Point {
  const g = lineupGeometry(card, shape);
  const at = pitchToCard(g, spot);
  return { x: at.x / g.w, y: at.y / g.h };
}

/** The place on the pitch under a point of the card (it may fall outside 0..1). */
export function lineupPlace(card: LineupCard, at: Point, shape: LineupShape = "16:9"): { x: number; y: number } {
  const g = lineupGeometry(card, shape);
  const [px, py] = [at.x * g.w, at.y * g.h];
  const p = g.pitch;
  return g.upright ? { x: 1 - (py - p.y) / p.h, y: (px - p.x) / p.w } : { x: (px - p.x) / p.w, y: (py - p.y) / p.h };
}

/** Radius of a disc as a share of the card's height, for the ring drawn around the one being dragged. */
export function lineupDiscShare(card: LineupCard, shape: LineupShape = "16:9"): number {
  const g = lineupGeometry(card, shape);
  return (LINEUP_DISC * g.disc) / g.h;
}

/** The starter whose disc is under a point of the card. */
export function lineupHit(card: LineupCard, at: Point, shape: LineupShape = "16:9"): string | null {
  const g = lineupGeometry(card, shape);
  for (let i = card.starters.length - 1; i >= 0; i--) {
    const c = lineupPoint(card, card.starters[i], shape);
    if (Math.hypot((at.x - c.x) * g.w, (at.y - c.y) * g.h) <= LINEUP_DISC * g.disc * 1.25) return card.starters[i].id;
  }
  return null;
}

/** Fonts and crest of a line-up card: wait for these before drawing it for export. */
export async function lineupAssets(c: LineupCard, look?: StudioLook): Promise<void> {
  const people = [...c.starters, ...c.bench];
  const names = `${people.map((p) => p.name).join("")}${c.label}${c.team}PANCHINA`.toUpperCase();
  await Promise.all([
    document.fonts.load(BANNER_NUMBER.replace("{size}", "92"), `${c.team.toUpperCase()}${c.formation}${people.map((p) => p.number ?? "").join("")}0123456789-`),
    document.fonts.load(BANNER_TITLE.replace("{size}", "30"), names || "a"),
    document.fonts.load(BANNER_TEXT.replace("{size}", "18"), "ALLENATORE"),
    document.fonts.load(TITLE_TEXT_BOLD.replace("{size}", "28"), c.coach || "a"),
    look?.logo ? logoReady(look.logo) : undefined,
  ]);
}

/** The Trama pitch of the suite (identity 3.0, BRAND §13), seen from the side: dark grass, no stripes, thin chalk lines. */
function drawLineupPitch(ctx: CanvasRenderingContext2D, x0: number, y0: number, pw: number, ph: number, s: number) {
  ctx.save();
  roundRect(ctx, x0, y0, pw, ph, 14 * s);
  ctx.clip();
  ctx.fillStyle = field.trama.grass;
  ctx.fillRect(x0, y0, pw, ph);
  ctx.strokeStyle = field.trama.line;
  ctx.fillStyle = field.trama.line;
  ctx.lineWidth = Math.max(1, 2.5 * s * field.trama.lineWeight);
  const m = 22 * s;
  const [fx, fy, fw, fh] = [x0 + m, y0 + m, pw - 2 * m, ph - 2 * m];
  // Lengths along the pitch follow its drawn length, widths its drawn width: the card's pitch is not to scale.
  const [mx, my] = [fw / 105, fh / 68];
  const cy = fy + fh / 2;
  ctx.strokeRect(fx, fy, fw, fh);
  ctx.beginPath();
  ctx.moveTo(fx + fw / 2, fy);
  ctx.lineTo(fx + fw / 2, fy + fh);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(fx + fw / 2, cy, 9.15 * my, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(fx + fw / 2, cy, 4 * s, 0, Math.PI * 2);
  ctx.fill();
  for (const dir of [1, -1]) {
    const gx = dir === 1 ? fx : fx + fw;
    ctx.strokeRect(Math.min(gx, gx + dir * 16.5 * mx), cy - 20.16 * my, 16.5 * mx, 40.32 * my);
    ctx.strokeRect(Math.min(gx, gx + dir * 5.5 * mx), cy - 9.16 * my, 5.5 * mx, 18.32 * my);
    ctx.beginPath();
    ctx.arc(gx + dir * 11 * mx, cy, 3.5 * s, 0, Math.PI * 2);
    ctx.fill();
    // The arc outside the box, as far as the box's line.
    const reach = Math.acos(Math.min(1, (5.5 * mx) / (9.15 * my)));
    ctx.beginPath();
    ctx.arc(gx + dir * 11 * mx, cy, 9.15 * my, dir === 1 ? -reach : Math.PI - reach, dir === 1 ? reach : Math.PI + reach);
    ctx.stroke();
  }
  ctx.restore();
}

/** The colours of the words of a line-up card: they follow the background, as a sequence can be given a light one. */
function lineupInks(look: StudioLook) {
  const onLight = luminance(look.background) > 0.4;
  // Written on the background, a team's colour too close to it is lifted (or darkened) until it reads.
  const accentLight = luminance(look.accent);
  return {
    onLight,
    strong: onLight ? "#10151a" : "#f2f6fa",
    soft: onLight ? "#4c5a69" : "#9fb0c2",
    faint: onLight ? "#5d6b7a" : "#7a8a9c",
    rule: (alpha: number) => (onLight ? `rgba(0, 0, 0, ${alpha})` : `rgba(255, 255, 255, ${alpha})`),
    accentText: onLight
      ? (accentLight > 0.35 ? mix(look.accent, "#10151a", 0.6) : look.accent)
      : (accentLight < 0.2 ? mix(look.accent, "#ffffff", 0.45) : look.accent),
  };
}
type LineupInks = ReturnType<typeof lineupInks>;

/** Width of a text at size 1. Leaves the context on that font: whoever measures sets its own before writing. */
const widthAtOneOn = (ctx: CanvasRenderingContext2D) => (template: string) => (text: string) => {
  ctx.font = template.replace("{size}", "100");
  return ctx.measureText(text).width / 100;
};

/** The pitch, upright when the team attacks upwards: the same drawing, turned. */
function drawCardPitch(ctx: CanvasRenderingContext2D, x0: number, y0: number, pw: number, ph: number, s: number, upright: boolean) {
  if (!upright) {
    drawLineupPitch(ctx, x0, y0, pw, ph, s);
    return;
  }
  ctx.save();
  // Along the pitch is upwards: the own goal at the bottom, the team's left on the left.
  ctx.translate(x0, y0 + ph);
  ctx.rotate(-Math.PI / 2);
  drawLineupPitch(ctx, 0, 0, ph, pw, s);
  ctx.restore();
}

/** The eleven on the pitch: discs with the numbers, the surname under each (over it when the pitch ends). */
function drawEleven(
  ctx: CanvasRenderingContext2D, c: LineupCard, px0: number, py0: number, pw: number, ph: number, s: number, look: StudioLook,
  upright: boolean, disc: number,
) {
  const r = LINEUP_DISC * s * disc;
  const ink = inkOn(look.accent);
  // The chalk ring of the Trama discs: on the dark grass it frames light and dark colours alike.
  const rim = field.trama.ring;
  const at = c.starters.map((p) => ({ p, cx: upright ? px0 + p.y * pw : px0 + p.x * pw, cy: upright ? py0 + (1 - p.x) * ph : py0 + p.y * ph }));
  const nameWidth = widthAtOneOn(ctx)(BANNER_TITLE);
  const nameSize = LINEUP_NAME * s * disc;
  for (const { p, cx, cy } of at) {
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
    ctx.shadowBlur = 10 * s;
    ctx.shadowOffsetY = 3 * s;
    ctx.fillStyle = look.accent;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = rim;
    ctx.lineWidth = 3 * s;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    if (p.number != null) {
      const digits = String(p.number);
      ctx.textAlign = "center";
      ctx.fillStyle = ink;
      ctx.font = BANNER_NUMBER.replace("{size}", String((digits.length > 2 ? 34 : 44) * disc * s));
      ctx.fillText(digits, cx, cy + (digits.length > 2 ? 12 : 15.5) * disc * s);
    }
    if (!p.name.trim()) continue;
    // As wide as the gap to whoever stands beside at the same height, and never over the edge of the pitch.
    let room = Math.min(260 * s, 2 * Math.min(cx - px0, px0 + pw - cx) - 12 * s);
    for (const o of at) if (o.p !== p && Math.abs(o.cy - cy) < r + nameSize) room = Math.min(room, Math.abs(o.cx - cx) - 14 * s);
    let fit = fitName(p.name.toUpperCase(), nameWidth, nameSize, Math.max(60 * s, room));
    let lineH = fit.size * 1.02;
    // Under the disc; above it when there is no pitch left below.
    const below = cy + r + 12 * s + lineH * fit.lines.length <= py0 + ph;
    let first = below ? cy + r + 8 * s + fit.size * 0.86 : cy - r - 12 * s - lineH * (fit.lines.length - 1);
    let [nameX, align]: [number, CanvasTextAlign] = [cx, "center"];
    if (upright && !below) {
      // On an upright pitch the keeper stands by the bottom line: above him are the defenders' names, so beside him.
      const left = cx + r + 12 * s;
      fit = fitName(p.name.toUpperCase(), nameWidth, nameSize, Math.max(60 * s, px0 + pw - 16 * s - left));
      lineH = fit.size * 1.02;
      first = cy + fit.size * 0.32 - (lineH * (fit.lines.length - 1)) / 2;
      [nameX, align] = [left, "left"];
    }
    ctx.save();
    ctx.textAlign = align;
    ctx.font = BANNER_TITLE.replace("{size}", String(fit.size));
    ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
    ctx.shadowBlur = 6 * s;
    ctx.shadowOffsetY = 1 * s;
    ctx.fillStyle = field.trama.ink;
    fit.lines.forEach((line, i) => ctx.fillText(line, nameX, first + i * lineH));
    ctx.restore();
  }
}

/** «ALLENATORE» and the name: on one line, or the name under the word. */
function drawCoach(
  ctx: CanvasRenderingContext2D, coach: string, inks: LineupInks, s: number, left: number, labelY: number, nameY: number, room: number, inline: boolean,
) {
  ctx.textAlign = "left";
  ctx.fillStyle = inks.faint;
  ctx.font = BANNER_TEXT.replace("{size}", String(18 * s));
  const end = fillSpaced(ctx, "ALLENATORE", left, labelY, 2.7 * s);
  const lead = inline ? end - left + 16 * s : 0;
  ctx.fillStyle = inks.onLight ? inks.strong : "#ffffff";
  ctx.font = TITLE_TEXT_BOLD.replace("{size}", String(sizeToFit(ctx, TITLE_TEXT_BOLD, [coach], 28 * s, room - lead)));
  ctx.fillText(coach, left + lead, nameY);
}

/** Rows of the bench from `top`: number, then the surname on one line. */
function drawBenchRows(
  ctx: CanvasRenderingContext2D, players: LineupCard["bench"], bx: number, top: number, bw: number, rowH: number, s: number, inks: LineupInks,
) {
  const size = rowH * 0.66;
  const benchName = widthAtOneOn(ctx)(BANNER_TITLE);
  players.forEach((p, i) => {
    const base = top + i * rowH + rowH * 0.5 + size * 0.36;
    if (i > 0) {
      ctx.fillStyle = inks.rule(0.07);
      ctx.fillRect(bx, top + i * rowH, bw, Math.max(1, s));
    }
    ctx.textAlign = "right";
    ctx.fillStyle = inks.accentText;
    ctx.font = BANNER_NUMBER.replace("{size}", String(size));
    if (p.number != null) ctx.fillText(String(p.number), bx + size * 1.15, base);
    const name = p.name.trim().toUpperCase();
    if (!name) return;
    const left = bx + size * 1.15 + 20 * s;
    ctx.textAlign = "left";
    ctx.fillStyle = inks.strong;
    // On one line: a row of the bench has no second one.
    ctx.font = BANNER_TITLE.replace("{size}", String(Math.min(size, (bx + bw - left) / Math.max(1e-6, benchName(name)))));
    ctx.fillText(name, left, base);
  });
}

/** «PANCHINA» and its line. */
function drawBenchHeading(ctx: CanvasRenderingContext2D, bx: number, y: number, bw: number, s: number, inks: LineupInks) {
  ctx.textAlign = "left";
  ctx.fillStyle = inks.soft;
  ctx.font = BANNER_TITLE.replace("{size}", String(30 * s));
  fillSpaced(ctx, "PANCHINA", bx, y + 24 * s, 5.2 * s);
  ctx.fillStyle = inks.rule(0.16);
  ctx.fillRect(bx, y + 44 * s, bw, Math.max(1, s));
}

/** The crest centred in a box `size` wide; returns whether its room is kept (a crest still loading keeps it, so the words do not jump). */
function drawCardCrest(ctx: CanvasRenderingContext2D, look: StudioLook, cx: number, cy: number, bw: number, bh: number): boolean {
  const logo = look.logo ? imageOf(look.logo) : null;
  if (logo) {
    const fit = Math.min(bw / logo.naturalWidth, bh / logo.naturalHeight);
    const [lw, lh] = [logo.naturalWidth * fit, logo.naturalHeight * fit];
    ctx.drawImage(logo, cx - lw / 2, cy - lh / 2, lw, lh);
  }
  return !!look.logo && !imageFailed(look.logo);
}

/**
 * The line-up card, opaque so it also covers the plain background of the export. Laid out for its shape:
 * 16:9 measures at 1080p, the vertical and the square ones on their short side (1080).
 */
export function drawLineupCard(ctx: CanvasRenderingContext2D, c: LineupCard, w: number, h: number, look: StudioLook = NEUTRAL_LOOK) {
  const shape = lineupShape(w, h);
  if (shape === "16:9") drawWideLineup(ctx, c, w, h, look);
  else drawTallLineup(ctx, c, w, h, look, shape);
}

function drawWideLineup(ctx: CanvasRenderingContext2D, c: LineupCard, w: number, h: number, look: StudioLook) {
  const s = h / 1080;
  const x = (px: number) => (px / 1920) * w;
  const font = (template: string, size: number) => template.replace("{size}", String(size * s));
  const pitch = lineupPitch(c);
  const [px0, py0, pw, ph] = [x(pitch.x), pitch.y * s, x(pitch.w), pitch.h * s];
  const inks = lineupInks(look);
  const { soft, strong, rule, accentText } = inks;
  ctx.save();
  ctx.fillStyle = look.background;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = look.accent;
  ctx.fillRect(0, 1070 * s, w, 10 * s);

  // Header: crest, heading, team; the formation on the right, over the end of the pitch.
  ctx.textBaseline = "alphabetic";
  const crest = drawCardCrest(ctx, look, x(182), 130 * s, x(124), 124 * s);
  const textX = crest ? 276 : 120;
  ctx.fillStyle = accentText;
  ctx.fillRect(x(textX), 86 * s, x(56), 6 * s);
  ctx.textAlign = "left";
  ctx.fillStyle = soft;
  ctx.font = font(BANNER_TITLE, 30);
  fillSpaced(ctx, (c.label.trim() || "Formazione").toUpperCase(), x(textX + 76), 100 * s, 5.2 * s);

  const formationRight = px0 + pw;
  ctx.font = font(BANNER_NUMBER, 104);
  const formationWidth = c.formation ? ctx.measureText(c.formation).width : 0;
  ctx.textAlign = "right";
  ctx.fillStyle = accentText;
  if (c.formation) ctx.fillText(c.formation, formationRight, 196 * s);

  const team = c.team.toUpperCase();
  ctx.textAlign = "left";
  ctx.fillStyle = strong;
  const teamSize = sizeToFit(ctx, BANNER_NUMBER, [team], 92 * s, formationRight - formationWidth - x(textX) - x(60));
  ctx.font = BANNER_NUMBER.replace("{size}", String(teamSize));
  ctx.fillText(team, x(textX), 196 * s);

  drawCardPitch(ctx, px0, py0, pw, ph, s, false);
  drawEleven(ctx, c, px0, py0, pw, ph, s, look, false, 1);

  const coach = c.coach.trim();
  if (!lineupBench(c)) {
    // No column: the coach goes under the pitch.
    if (coach) drawCoach(ctx, coach, inks, s, px0, 1044 * s, 1045 * s, pw, true);
    ctx.restore();
    return;
  }

  // The bench, beside the pitch.
  const [bx, bw] = [x(1430), x(370)];
  drawBenchHeading(ctx, bx, py0, bw, s, inks);
  const top = py0 + 56 * s;
  const bottom = py0 + ph - (coach ? 96 * s : 0);
  drawBenchRows(ctx, c.bench, bx, top, bw, Math.min(56 * s, (bottom - top) / Math.max(1, c.bench.length)), s, inks);
  if (coach) {
    ctx.fillStyle = rule(0.16);
    ctx.fillRect(bx, py0 + ph - 82 * s, bw, Math.max(1, s));
    drawCoach(ctx, coach, inks, s, bx, py0 + ph - 46 * s, py0 + ph - 9 * s, bw, false);
  }
  ctx.restore();
}

/**
 * Vertical (9:16) and square (1:1) cards, measured on the short side: header on top, the pitch upright with the team
 * attacking upwards; the bench in two columns under it (9:16) or in a column beside it (1:1).
 */
function drawTallLineup(ctx: CanvasRenderingContext2D, c: LineupCard, w: number, h: number, look: StudioLook, shape: "9:16" | "1:1") {
  const g = lineupGeometry(c, shape);
  const s = w / g.w;
  const font = (template: string, size: number) => template.replace("{size}", String(size * s));
  const [px0, py0, pw, ph] = [g.pitch.x * s, g.pitch.y * s, g.pitch.w * s, g.pitch.h * s];
  const inks = lineupInks(look);
  const tall = shape === "9:16";
  const margin = 60 * s;
  ctx.save();
  ctx.fillStyle = look.background;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = look.accent;
  ctx.fillRect(0, h - 10 * s, w, 10 * s);

  // Header: crest, heading and team; the formation on its own line (9:16) or on the right of the team (1:1).
  ctx.textBaseline = "alphabetic";
  const top = tall ? 100 * s : 0;
  const crest = drawCardCrest(ctx, look, 122 * s, top + 130 * s, 124 * s, 124 * s);
  const textX = (crest ? 216 : 60) * s;
  ctx.fillStyle = inks.accentText;
  ctx.fillRect(textX, top + 86 * s, 56 * s, 6 * s);
  ctx.textAlign = "left";
  ctx.fillStyle = inks.soft;
  ctx.font = font(BANNER_TITLE, 30);
  fillSpaced(ctx, (c.label.trim() || "Formazione").toUpperCase(), textX + 76 * s, top + 100 * s, 5.2 * s);

  const team = c.team.toUpperCase();
  const right = w - margin;
  let formationWidth = 0;
  if (c.formation) {
    ctx.fillStyle = inks.accentText;
    if (tall) {
      ctx.textAlign = "left";
      ctx.font = font(BANNER_NUMBER, 72);
      ctx.fillText(c.formation, textX, top + 268 * s);
    } else {
      ctx.textAlign = "right";
      ctx.font = font(BANNER_NUMBER, 90);
      formationWidth = ctx.measureText(c.formation).width;
      ctx.fillText(c.formation, right, top + 196 * s);
    }
  }
  ctx.textAlign = "left";
  ctx.fillStyle = inks.strong;
  ctx.font = BANNER_NUMBER.replace("{size}", String(sizeToFit(ctx, BANNER_NUMBER, [team], (tall ? 92 : 80) * s, right - textX - (formationWidth ? formationWidth + 40 * s : 0))));
  ctx.fillText(team, textX, top + 196 * s);

  drawCardPitch(ctx, px0, py0, pw, ph, s, true);
  drawEleven(ctx, c, px0, py0, pw, ph, s, look, true, g.disc);

  const coach = c.coach.trim();
  if (!lineupBench(c)) {
    if (coach) drawCoach(ctx, coach, inks, s, px0, py0 + ph + 60 * s, py0 + ph + 61 * s, pw, true);
    ctx.restore();
    return;
  }

  if (tall) {
    // The bench under the pitch, in two columns filled top to bottom; the coach at the bottom, above the apps' buttons.
    const safe = h - BANNER_SAFE_BOTTOM * s;
    const headY = py0 + ph + 40 * s;
    drawBenchHeading(ctx, margin, headY, w - 2 * margin, s, inks);
    const rowsTop = headY + 56 * s;
    const rowsBottom = safe - (coach ? 70 * s : 0);
    const half = Math.ceil(c.bench.length / 2);
    const colW = (w - 2 * margin - 40 * s) / 2;
    const rowH = Math.min(52 * s, (rowsBottom - rowsTop) / Math.max(1, half));
    drawBenchRows(ctx, c.bench.slice(0, half), margin, rowsTop, colW, rowH, s, inks);
    drawBenchRows(ctx, c.bench.slice(half), margin + colW + 40 * s, rowsTop, colW, rowH, s, inks);
    if (coach) drawCoach(ctx, coach, inks, s, margin, safe - 10 * s, safe - 9 * s, w - 2 * margin, true);
  } else {
    // The bench in a column beside the pitch, the coach at its foot, as on 16:9.
    const bx = px0 + pw + 40 * s;
    const bw = w - margin - bx;
    drawBenchHeading(ctx, bx, py0, bw, s, inks);
    const rowsTop = py0 + 56 * s;
    const rowsBottom = py0 + ph - (coach ? 96 * s : 0);
    drawBenchRows(ctx, c.bench, bx, rowsTop, bw, Math.min(48 * s, (rowsBottom - rowsTop) / Math.max(1, c.bench.length)), s, inks);
    if (coach) {
      ctx.fillStyle = inks.rule(0.16);
      ctx.fillRect(bx, py0 + ph - 82 * s, bw, Math.max(1, s));
      drawCoach(ctx, coach, inks, s, bx, py0 + ph - 46 * s, py0 + ph - 9 * s, bw, false);
    }
  }
  ctx.restore();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

// -- picking -------------------------------------------------------------------

const ASPECT = 16 / 9;

/** Rough bounds in frame units, for selection. Text size is estimated. */
export function bounds(g: Graphic, scene?: Scene): { x0: number; y0: number; x1: number; y1: number } {
  const outline = groundOutline(g, scene);
  if (outline) {
    const [xs, ys] = [outline.map((p) => p.x), outline.map((p) => p.y)];
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }
  const pts = pointsAt(g, scene);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  let x0 = Math.min(...xs);
  let y0 = Math.min(...ys);
  let x1 = Math.max(...xs);
  let y1 = Math.max(...ys);
  if (g.type === "lens") {
    const { center: c, radius: r } = glassOf(g, pts, scene);
    return { x0: c.x - r, y0: c.y - r * ASPECT, x1: c.x + r, y1: c.y + r * ASPECT };
  }
  if (g.type === "circle" || g.type === "spotlight") {
    const [c, e] = [pts[0], pts[1] ?? pts[0]];
    const rx = Math.abs(e.x - c.x);
    const ry = Math.abs(e.y - c.y);
    [x0, y0, x1, y1] = [c.x - rx, c.y - ry, c.x + rx, c.y + ry];
  }
  if (g.type === "disc") {
    const c = centerOf("disc", pts);
    const [a, b] = [pts[0], pts[1] ?? pts[0]];
    const r = Math.hypot((b.x - a.x) * ASPECT, b.y - a.y) / 2;
    [x0, y0, x1, y1] = [c.x - r / ASPECT, c.y - r, c.x + r / ASPECT, c.y + r];
  }
  if (g.type === "text" || g.type === "timer") {
    const size = (g.size ?? 44) / 1080;
    const lines = (g.type === "timer" ? "0:00" : (g.text ?? "")).split("\n");
    const longest = Math.max(...lines.map((l) => l.length), 1);
    x1 = x0 + (longest * size * 0.58 + size * 0.9) * (9 / 16);
    y1 = y0 + lines.length * size * 1.2 + size * 0.6;
  }
  return { x0, y0, x1, y1 };
}

/** The edge of a closed shape lying on the ground, in frame coordinates. */
function groundOutline(g: Graphic, scene?: Scene): Point[] | null {
  const frame = groundFrame(g, scene);
  if (!frame) return null;
  if (g.type === "circle" || g.type === "disc" || g.type === "spotlight") {
    const e = groundEllipse(g, scene, frame);
    return Array.from({ length: 36 }, (_, i) => apply(frame.now, onEllipse(e, (i / 36) * Math.PI * 2)));
  }
  if (g.type === "rect") return groundRect(g, scene, frame, 1).map((p) => apply(frame.now, p));
  return null;
}

/** Distance to a segment with x and y in the same units. */
function segmentDistance(p: Point, a: Point, b: Point): number {
  const [ax, ay, bx, by, x, y] = [a.x * ASPECT, a.y, b.x * ASPECT, b.y, p.x * ASPECT, p.y];
  const [dx, dy] = [bx - ax, by - ay];
  const len = dx * dx + dy * dy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function nearPolyline(p: Point, pts: Point[], tolerance: number): boolean {
  for (let i = 1; i < pts.length; i++) if (segmentDistance(p, pts[i - 1], pts[i]) <= tolerance) return true;
  return false;
}

function insidePolygon(p: Point, pts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [a, b] = [pts[i], pts[j]];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Undo a rotation around (cx, cy). */
function unrotate(p: Point, cx: number, cy: number, rotation: number): Point {
  if (!rotation) return p;
  const [dx, dy] = [(p.x - cx) * ASPECT, p.y - cy];
  const [cos, sin] = [Math.cos(-rotation), Math.sin(-rotation)];
  return { x: cx + (dx * cos - dy * sin) / ASPECT, y: cy + dx * sin + dy * cos };
}

export function curvePoints(pts: Point[], steps = 24): Point[] {
  const [a, c, b] = pts.length >= 3 ? pts : [pts[0], pts[0], pts[pts.length - 1]];
  const out: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const s = i / steps;
    const m = 1 - s;
    out.push({ x: m * m * a.x + 2 * m * s * c.x + s * s * b.x, y: m * m * a.y + 2 * m * s * c.y + s * s * b.y });
  }
  return out;
}

/** On the mark itself, so a long diagonal arrow does not cover what is around it. */
export function hitTest(g: Graphic, p: Point, tolerance = 0.015, scene?: Scene): boolean {
  const pts = pointsAt(g, scene);
  if (!pts.length) return false;
  if (g.type === "lens") {
    const glass = glassOf(g, pts, scene);
    const r = glass.radius + tolerance / 2;
    const [dx, dy] = [p.x - glass.center.x, (p.y - glass.center.y) / ASPECT];
    return g.square ? Math.abs(dx) <= r && Math.abs(dy) <= r : Math.hypot(dx, dy) <= r;
  }
  const outline = groundOutline(g, scene);
  if (outline) {
    if (g.beam && g.type === "circle") {
      const b = bounds(g, scene);
      if (p.x >= b.x0 && p.x <= b.x1 && p.y <= b.y1 && p.y >= b.y0 - BEAM_HEIGHT) return true;
    }
    const closed = [...outline, outline[0]];
    const empty = !g.fill && !g.label && !g.ring && g.type !== "spotlight";
    return nearPolyline(p, closed, tolerance) || (!empty && insidePolygon(p, outline));
  }
  switch (g.type) {
    case "arrow":
    case "line":
      return nearPolyline(p, [pts[0], pts[pts.length - 1]], tolerance);
    case "freehand":
      return nearPolyline(p, pts, tolerance);
    case "curve":
      return nearPolyline(p, curvePoints(pts), tolerance);
    case "rect": {
      const [a, b] = [pts[0], pts[1] ?? pts[0]];
      const c = centerOf("rect", pts);
      const q = unrotate(p, c.x, c.y, g.rotation ?? 0);
      const [x0, x1, y0, y1] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
      const t = tolerance;
      const inBox = q.x >= x0 - t && q.x <= x1 + t && q.y >= y0 - t && q.y <= y1 + t;
      if (g.fill || g.label) return inBox;
      return inBox && !(q.x > x0 + t && q.x < x1 - t && q.y > y0 + t && q.y < y1 - t);
    }
    case "zone": {
      const c = centerOf("zone", pts);
      const q = unrotate(p, c.x, c.y, g.rotation ?? 0);
      return insidePolygon(q, pts) || (!g.fillOnly && nearPolyline(q, [...pts, pts[0]], tolerance));
    }
    case "circle":
    case "disc":
    case "spotlight": {
      const b = bounds(g, scene);
      const [cx, cy] = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
      if (g.beam && Math.abs(p.x - cx) <= (b.x1 - b.x0) / 2 + tolerance && p.y <= cy && p.y >= cy - BEAM_HEIGHT) return true;
      const q = unrotate(p, cx, cy, g.rotation ?? 0);
      const [rx, ry] = [Math.max(1e-4, (b.x1 - b.x0) / 2), Math.max(1e-4, (b.y1 - b.y0) / 2)];
      const d = Math.hypot((q.x - cx) / (rx + tolerance / ASPECT), (q.y - cy) / (ry + tolerance));
      if (d > 1) return false;
      // An empty circle is only its edge, unless it is small enough to be a marker.
      if (g.type === "disc" && !g.fill && !g.ring && rx > 0.05) return Math.hypot((q.x - cx) / Math.max(1e-4, rx - tolerance / ASPECT), (q.y - cy) / Math.max(1e-4, ry - tolerance)) >= 1;
      return true;
    }
    default: {
      const b = bounds(g, scene);
      return p.x >= b.x0 - tolerance && p.x <= b.x1 + tolerance && p.y >= b.y0 - tolerance && p.y <= b.y1 + tolerance;
    }
  }
}

/** Moves the picture and everything recorded about its position. */
export function translate(g: Graphic, dx: number, dy: number): Graphic {
  const moved: Graphic = { ...g, points: g.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  if (g.tracks) {
    moved.tracks = Object.fromEntries(Object.entries(g.tracks).map(([key, list]) => [key, list.map((k) => ({ ...k, x: k.x + dx, y: k.y + dy }))]));
  }
  return moved;
}

/**
 * Where the bar of quick edits goes, in pixels of the frame (its top left corner): centred above the graphic's box,
 * below it when there is no room above, inside the picture in any case.
 */
export function barPlace(box: { x0: number; y0: number; x1: number; y1: number }, frame: { w: number; h: number }, bar: { w: number; h: number }, gap = 14): Point {
  const edge = 6;
  const cx = ((box.x0 + box.x1) / 2) * frame.w;
  const x = Math.max(edge, Math.min(frame.w - bar.w - edge, cx - bar.w / 2));
  const above = box.y0 * frame.h - gap - bar.h;
  const below = box.y1 * frame.h + gap;
  const y = above >= edge ? above : below + bar.h <= frame.h - edge ? below : edge;
  return { x, y: Math.max(edge, Math.min(frame.h - bar.h - edge, y)) };
}

/** Whole width and height of a shape in frame units, for those with a simple box. */
export function sizeOf(g: Graphic): { w: number; h: number } | null {
  const [a, b] = [g.points[0], g.points[1] ?? g.points[0]];
  if (g.type === "circle" || g.type === "spotlight") return { w: Math.abs(b.x - a.x) * 2, h: Math.abs(b.y - a.y) * 2 };
  if (g.type === "rect") return { w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  return null;
}

/** The same shape with a new width and height, around the same centre. */
export function withSize(g: Graphic, w: number, h: number): Graphic {
  const [a, b] = [g.points[0], g.points[1] ?? g.points[0]];
  const [sx, sy] = [b.x >= a.x ? 1 : -1, b.y >= a.y ? 1 : -1];
  if (g.type === "circle" || g.type === "spotlight") return { ...g, points: [a, { x: a.x + (sx * w) / 2, y: a.y + (sy * h) / 2 }] };
  if (g.type !== "rect") return g;
  const [cx, cy] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
  return { ...g, points: [{ x: cx - (sx * w) / 2, y: cy - (sy * h) / 2 }, { x: cx + (sx * w) / 2, y: cy + (sy * h) / 2 }] };
}

/** Which points can be dragged to reshape a graphic; a tracked one keeps its centre on the player. */
export function reshapePoints(g: Graphic): number[] {
  if (g.type === "text" || g.type === "timer" || g.type === "freehand" || g.fillOnly) return [];
  // The spot of a lens, once the glass has moved off it: on it, dragging moves the glass away.
  if (g.type === "lens") {
    const [a, b] = [g.points[0], g.points[1] ?? g.points[0]];
    return g.tracks || Math.hypot(a.x - b.x, a.y - b.y) < 0.002 ? [] : [0];
  }
  const all = g.points.map((_, i) => i);
  if (!g.tracks) return all;
  if (g.type === "circle" || g.type === "spotlight") return [1];
  return g.type === "rect" || g.type === "disc" ? all : [];
}

/** Where to write a point dragged to `shown` on screen, for a graphic that follows a track. */
export function basePoint(g: Graphic, shown: Point, scene?: Scene): Point {
  if (!g.tracks || !movesAsBlock(g)) return shown;
  const now = centerOf(g.type, pointsAt(g, scene));
  const base = centerOf(g.type, g.points);
  const frame = groundFrame(g, scene);
  if (!frame) return { x: shown.x - now.x + base.x, y: shown.y - now.y + base.y };
  const [m, n, b] = [apply(frame.fromNow, shown), apply(frame.fromNow, now), apply(frame.fromRef, base)];
  return apply(frame.now, { x: m.x - n.x + b.x, y: m.y - n.y + b.y });
}

export function resize(g: Graphic, factor: number): Graphic {
  const [a, b] = [g.points[0], g.points[1] ?? g.points[0]];
  if (g.type === "circle" || g.type === "spotlight") {
    const dx = (b.x - a.x) * factor;
    const dy = (b.y - a.y) * factor;
    return Math.hypot(dx, dy) < 0.004 ? g : { ...g, points: [a, { x: a.x + dx, y: a.y + dy }] };
  }
  const c = centerOf(g.type, g.points);
  return { ...g, points: g.points.map((p) => ({ x: c.x + (p.x - c.x) * factor, y: c.y + (p.y - c.y) * factor })) };
}

/** The marker whose centre is near a point (a line end "sticks" to it). */
export function markerNear(graphics: Graphic[], p: Point, scene: Scene): Graphic | null {
  for (const g of graphics) {
    if (!isMarker(g)) continue;
    const c = centerOf(g.type, pointsAt(g, scene));
    const b = bounds(g, scene);
    const tol = Math.max(0.008, Math.min(b.x1 - b.x0, (b.y1 - b.y0) * (9 / 16)) * 0.3);
    if (Math.hypot(p.x - c.x, (p.y - c.y) * (9 / 16)) <= tol) return g;
  }
  return null;
}

/** Width of a text written by `fillSpaced`. */
function spacedWidth(ctx: CanvasRenderingContext2D, text: string, space: number): number {
  let width = 0;
  for (const ch of text) width += ctx.measureText(ch).width + space;
  return Math.max(0, width - space);
}

/** Fonts and crest of a «Numeri» card: wait for these before drawing it for export. */
export async function numbersAssets(c: NumbersCard, look?: StudioLook): Promise<void> {
  const caps = `${c.label}${c.team}${c.form.map((f) => f.opponent).join("")}${c.rows.map((r) => r.label).join("")}${c.kpis.map((k) => k.label).join("")}IN CASAIN TRASFERTASQUADRAAVVERSARI`.toUpperCase();
  await Promise.all([
    document.fonts.load(BANNER_NUMBER.replace("{size}", "92"), `${c.team.toUpperCase()}VNP0123456789-,%`),
    document.fonts.load(BANNER_TITLE.replace("{size}", "30"), caps || "a"),
    document.fonts.load(BANNER_TEXT.replace("{size}", "24"), `${c.span}${c.source}` || "a"),
    look?.logo ? logoReady(look.logo) : undefined,
  ]);
}

/** The header shared by the three shapes: crest, small heading, team and the span under it. Returns where it ends. */
function drawNumbersHeader(ctx: CanvasRenderingContext2D, c: NumbersCard, look: StudioLook, inks: LineupInks, s: number, left: number, right: number, top: number): number {
  const crest = drawCardCrest(ctx, look, left + 62 * s, top + 130 * s, 124 * s, 124 * s);
  const textX = crest ? left + 156 * s : left;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = inks.accentText;
  ctx.fillRect(textX, top + 86 * s, 56 * s, 6 * s);
  ctx.fillStyle = inks.soft;
  ctx.font = BANNER_TITLE.replace("{size}", String(30 * s));
  fillSpaced(ctx, c.label.toUpperCase(), textX + 76 * s, top + 100 * s, 5.2 * s);
  const team = c.team.toUpperCase();
  ctx.fillStyle = inks.strong;
  ctx.font = BANNER_NUMBER.replace("{size}", String(sizeToFit(ctx, BANNER_NUMBER, [team], 92 * s, right - textX)));
  ctx.fillText(team, textX, top + 196 * s);
  if (c.span) {
    ctx.fillStyle = inks.soft;
    ctx.font = BANNER_TEXT.replace("{size}", String(sizeToFit(ctx, BANNER_TEXT, [c.span], 26 * s, right - textX)));
    ctx.fillText(c.span, textX, top + 240 * s);
  }
  return top + 280 * s;
}

/** One played match: the result in a block (the team's colour for a win), the score, the opponent. */
function drawFormTile(ctx: CanvasRenderingContext2D, f: NumbersCard["form"][number], x: number, y: number, tw: number, th: number, s: number, look: StudioLook, inks: LineupInks) {
  ctx.fillStyle = inks.rule(0.06);
  ctx.fillRect(x, y, tw, th);
  const pad = Math.min(18 * s, tw * 0.1);
  // The opponent and where it was played take the bottom of the tile; the block has what is left.
  const block = Math.max(20 * s, Math.min(th * 0.42, tw * 0.36, th - 2 * pad - 70 * s));
  const win = f.result === "V";
  ctx.fillStyle = win ? look.accent : f.result === "N" ? inks.rule(0.28) : inks.rule(0.12);
  ctx.fillRect(x + pad, y + pad, block, block);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = win ? look.onAccent : inks.strong;
  ctx.font = BANNER_NUMBER.replace("{size}", String(block * 0.72));
  ctx.fillText(f.result || "–", x + pad + block / 2, y + pad + block / 2 + block * 0.04);
  ctx.textAlign = "left";
  ctx.fillStyle = inks.strong;
  const scoreRoom = tw - block - 3 * pad;
  ctx.font = BANNER_NUMBER.replace("{size}", String(sizeToFit(ctx, BANNER_NUMBER, [f.score], block * 0.86, scoreRoom)));
  ctx.fillText(f.score, x + 2 * pad + block, y + pad + block / 2 + block * 0.04);
  ctx.textBaseline = "alphabetic";
  const opponent = f.opponent.toUpperCase();
  const room = tw - 2 * pad;
  ctx.fillStyle = inks.strong;
  ctx.font = BANNER_TITLE.replace("{size}", String(sizeToFit(ctx, BANNER_TITLE, [opponent], 30 * s, room)));
  ctx.fillText(opponent, x + pad, y + th - pad - 30 * s);
  ctx.fillStyle = inks.faint;
  ctx.font = BANNER_TITLE.replace("{size}", String(20 * s));
  fillSpaced(ctx, f.away ? "IN TRASFERTA" : "IN CASA", x + pad, y + th - pad, 2.4 * s);
}

/** A big figure over its name. */
function drawKpi(ctx: CanvasRenderingContext2D, k: NumbersCard["kpis"][number], x: number, y: number, kw: number, size: number, s: number, inks: LineupInks, accent: boolean) {
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = accent ? inks.accentText : inks.strong;
  ctx.font = BANNER_NUMBER.replace("{size}", String(sizeToFit(ctx, BANNER_NUMBER, [k.value], size, kw)));
  ctx.fillText(k.value, x, y + size * 0.8);
  ctx.fillStyle = inks.soft;
  ctx.font = BANNER_TITLE.replace("{size}", String(24 * s));
  fillSpaced(ctx, k.label.toUpperCase(), x, y + size * 0.8 + 38 * s, 3.6 * s);
}

/** Team against opponents on one figure: the two values at the ends and a bar split by their share. */
function drawNumbersRow(ctx: CanvasRenderingContext2D, r: NumbersCard["rows"][number], x: number, y: number, rw: number, rowH: number, s: number, look: StudioLook, inks: LineupInks) {
  const valueSize = Math.min(52 * s, rowH * 0.5);
  const base = y + valueSize * 0.82;
  ctx.textBaseline = "alphabetic";
  ctx.font = BANNER_NUMBER.replace("{size}", String(valueSize));
  ctx.textAlign = "left";
  ctx.fillStyle = inks.strong;
  ctx.fillText(r.team, x, base);
  ctx.textAlign = "right";
  ctx.fillStyle = inks.soft;
  ctx.fillText(r.opponents, x + rw, base);
  const label = r.label.toUpperCase();
  ctx.font = BANNER_TITLE.replace("{size}", String(Math.min(28 * s, rowH * 0.3)));
  ctx.fillStyle = inks.soft;
  ctx.textAlign = "left";
  const space = 4 * s;
  fillSpaced(ctx, label, x + rw / 2 - spacedWidth(ctx, label, space) / 2, base - valueSize * 0.12, space);
  const barY = base + Math.min(18 * s, rowH * 0.16);
  const barH = Math.max(2, Math.min(10 * s, rowH * 0.09));
  const split = rw * r.share;
  ctx.fillStyle = look.accent;
  ctx.fillRect(x, barY, Math.max(0, split - 3 * s), barH);
  ctx.fillStyle = inks.rule(0.2);
  ctx.fillRect(x + split + 3 * s, barY, Math.max(0, rw - split - 3 * s), barH);
}

/** «SQUADRA» and «AVVERSARI» over the rows. */
function drawRowsHeading(ctx: CanvasRenderingContext2D, team: string, x: number, y: number, rw: number, s: number, inks: LineupInks) {
  ctx.textBaseline = "alphabetic";
  ctx.font = BANNER_TITLE.replace("{size}", String(22 * s));
  ctx.fillStyle = inks.faint;
  ctx.textAlign = "left";
  const own = (team || "Squadra").toUpperCase();
  ctx.font = BANNER_TITLE.replace("{size}", String(sizeToFit(ctx, BANNER_TITLE, [own], 22 * s, rw * 0.45)));
  fillSpaced(ctx, own, x, y, 3.2 * s);
  ctx.font = BANNER_TITLE.replace("{size}", String(22 * s));
  const other = "AVVERSARI";
  fillSpaced(ctx, other, x + rw - spacedWidth(ctx, other, 3.2 * s), y, 3.2 * s);
  ctx.fillStyle = inks.rule(0.16);
  ctx.fillRect(x, y + 14 * s, rw, Math.max(1, s));
}

function drawNumbersSource(ctx: CanvasRenderingContext2D, c: NumbersCard, x: number, y: number, s: number, inks: LineupInks) {
  if (!c.source) return;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = inks.faint;
  ctx.font = BANNER_TEXT.replace("{size}", String(20 * s));
  ctx.fillText(c.source, x, y);
}

/**
 * The «Numeri» card, opaque like the line-up card, in the look of the banner: 16:9 measures at 1080p,
 * the vertical and the square ones on their short side (1080).
 */
export function drawNumbersCard(ctx: CanvasRenderingContext2D, c: NumbersCard, w: number, h: number, look: StudioLook = NEUTRAL_LOOK) {
  const shape = lineupShape(w, h);
  const inks = lineupInks(look);
  const s = shape === "16:9" ? h / 1080 : w / 1080;
  ctx.save();
  ctx.fillStyle = look.background;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = look.accent;
  ctx.fillRect(0, h - 10 * s, w, 10 * s);
  const gap = 16 * s;

  if (shape === "16:9") {
    const left = (120 / 1920) * w;
    const right = w - left;
    const headerEnd = drawNumbersHeader(ctx, c, look, inks, s, left, right, 0);
    // The last matches on the left, points and goals on the right; the comparisons under them.
    const formRight = left + (right - left) * 0.62;
    const n = Math.max(1, c.form.length);
    const tw = (formRight - left - gap * (n - 1)) / n;
    const th = 190 * s;
    c.form.forEach((f, i) => drawFormTile(ctx, f, left + i * (tw + gap), headerEnd + 20 * s, tw, th, s, look, inks));
    const kx = formRight + 60 * s;
    const kw = (right - kx - 2 * 40 * s) / 3;
    c.kpis.forEach((k, i) => drawKpi(ctx, k, kx + i * (kw + 40 * s), headerEnd + 30 * s, kw, 120 * s, s, inks, i === 0));
    const rowsTop = headerEnd + 20 * s + th + 70 * s;
    if (c.rows.length) {
      drawRowsHeading(ctx, c.team, left, rowsTop, right - left, s, inks);
      const bottom = h - 80 * s;
      const rowH = Math.min(112 * s, (bottom - rowsTop - 40 * s) / c.rows.length);
      // Two columns when there is not room for one under the other.
      const columns = rowH < 76 * s ? 2 : 1;
      const perColumn = Math.ceil(c.rows.length / columns);
      const colW = (right - left - (columns - 1) * 80 * s) / columns;
      const rh = columns === 1 ? rowH : Math.min(112 * s, (bottom - rowsTop - 40 * s) / perColumn);
      c.rows.forEach((r, i) => drawNumbersRow(ctx, r, left + Math.floor(i / perColumn) * (colW + 80 * s), rowsTop + 40 * s + (i % perColumn) * rh, colW, rh, s, look, inks));
    }
    drawNumbersSource(ctx, c, left, h - 36 * s, s, inks);
    ctx.restore();
    return;
  }

  // Vertical and square: everything one under the other, measured on the short side.
  const tall = shape === "9:16";
  const margin = 60 * s;
  const right = w - margin;
  // On the square the points and goals go on the right of the header, to leave room to the rows.
  const kpisAside = !tall && c.kpis.length > 0;
  const headerEnd = drawNumbersHeader(ctx, c, look, inks, s, margin, kpisAside ? right - 450 * s : right, tall ? 100 * s : 0);
  if (kpisAside) {
    const [kw, kgap] = [136 * s, 16 * s];
    c.kpis.forEach((k, i) => drawKpi(ctx, k, right - 3 * kw - 2 * kgap + i * (kw + kgap), 96 * s, kw, 96 * s, s, inks, i === 0));
  }
  const n = Math.max(1, c.form.length);
  const tw = (right - margin - gap * (n - 1)) / n;
  const th = (tall ? 190 : 160) * s;
  const formTop = headerEnd + (tall ? 30 : 0) * s;
  c.form.forEach((f, i) => drawFormTile(ctx, f, margin + i * (tw + gap), formTop, tw, th, s, look, inks));
  let y = formTop + th + (tall ? 60 : 52) * s;
  if (c.kpis.length && !kpisAside) {
    const kw = (right - margin - 2 * 40 * s) / 3;
    const size = 120 * s;
    c.kpis.forEach((k, i) => drawKpi(ctx, k, margin + i * (kw + 40 * s), y, kw, size, s, inks, i === 0));
    y += size * 0.8 + 100 * s;
  }
  const bottom = tall ? h - BANNER_SAFE_BOTTOM * s : h - 60 * s;
  if (c.rows.length) {
    drawRowsHeading(ctx, c.team, margin, y, right - margin, s, inks);
    const rowH = Math.min(140 * s, (bottom - y - 40 * s) / c.rows.length);
    c.rows.forEach((r, i) => drawNumbersRow(ctx, r, margin, y + 40 * s + i * rowH, right - margin, rowH, s, look, inks));
  }
  drawNumbersSource(ctx, c, margin, tall ? bottom + 40 * s : h - 28 * s, s, inks);
  ctx.restore();
}
