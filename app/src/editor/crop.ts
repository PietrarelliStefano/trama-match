/**
 * Vertical and square export (F6): the montage is still composed on the whole 16:9 frame
 * (graphics, masks, tracking unchanged), then a window of the format's shape is cut out of it.
 * Pure functions: where the window is at each moment of a clip.
 */

export type VideoFormat = "16:9" | "9:16" | "1:1";

export const FORMATS: { id: VideoFormat; label: string; hint: string }[] = [
  { id: "16:9", label: "16:9", hint: "Orizzontale, come il video" },
  { id: "9:16", label: "9:16", hint: "Verticale: reel e storie" },
  { id: "1:1", label: "1:1", hint: "Quadrato: post" },
];

/** Where the window follows. The track is in video time, like the graphics' tracks. */
export interface CropKey {
  t: number;
  /** Centre of the window, 0..1 across the 16:9 frame. */
  x: number;
}

export type CropFollow = "fixed" | "player" | "ball";

export interface Crop {
  /** Centre of the window when it does not follow anything (and before and after the track). */
  x: number;
  follow?: CropFollow;
  track?: CropKey[];
  /** Changes of shot inside the track, in video time: the window jumps there, it does not slide. */
  cuts?: number[];
}

export const isVertical = (format: VideoFormat | undefined): format is "9:16" | "1:1" => format === "9:16" || format === "1:1";

/** Width of the window as a share of the 16:9 frame, at full height. */
export function windowWidth(format: VideoFormat | undefined): number {
  if (format === "9:16") return (9 / 16) * (9 / 16);
  if (format === "1:1") return 9 / 16;
  return 1;
}

/** Size of the exported video for a format, from the height of the composition (1080 or 720). */
export function outputSize(format: VideoFormat | undefined, height: number): { width: number; height: number } {
  if (format === "9:16") return { width: height, height: even((height * 16) / 9) };
  if (format === "1:1") return { width: height, height };
  return { width: even((height * 16) / 9), height };
}

/** Width in pixels of the window cut from a composition `height` pixels high, made even for the encoders. */
export function windowPixels(format: VideoFormat | undefined, height: number): number {
  return even(windowWidth(format) * (height * 16) / 9);
}

const even = (v: number) => Math.round(v / 2) * 2;

/** The centre kept so that the window never leaves the frame. */
export function clampCenter(x: number, format: VideoFormat | undefined): number {
  const half = windowWidth(format) / 2;
  return Math.min(1 - half, Math.max(half, x));
}

/** Seconds averaged on each side when following: the camera of a reel moves smoothly. */
export const SMOOTH_S = 0.5;
/** A jump larger than this (share of the frame) within `JUMP_WITHIN_S` is a change of shot. */
export const JUMP_X = 0.12;
export const JUMP_WITHIN_S = 0.4;
const STEP_S = 0.04;

/**
 * The track cut into stretches at changes of shot: the given ones, and (`jumps`) a player that seems to move
 * further than a person can. Not for the ball, which crosses the picture quickly on a long pass.
 */
export function trackStretches(track: CropKey[], cuts: number[] = [], jumps = true): CropKey[][] {
  const keys = [...track].filter((k) => Number.isFinite(k.t) && Number.isFinite(k.x)).sort((a, b) => a.t - b.t);
  const out: CropKey[][] = [];
  let current: CropKey[] = [];
  for (const k of keys) {
    const prev = current[current.length - 1];
    const cut = prev && (cuts.some((c) => c > prev.t && c <= k.t) || (jumps && Math.abs(k.x - prev.x) > JUMP_X && k.t - prev.t <= JUMP_WITHIN_S));
    if (cut) {
      out.push(current);
      current = [];
    }
    current.push(k);
  }
  if (current.length) out.push(current);
  return out;
}

function linear(keys: CropKey[], t: number): number {
  if (t <= keys[0].t) return keys[0].x;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.x;
  let i = 1;
  while (keys[i].t < t) i++;
  const a = keys[i - 1];
  const b = keys[i];
  return b.t === a.t ? b.x : a.x + ((b.x - a.x) * (t - a.t)) / (b.t - a.t);
}

/** Moving average of the path over ±SMOOTH_S, never across a change of shot (the stretch's ends hold). */
function smoothed(keys: CropKey[], t: number): number {
  const from = Math.max(keys[0].t, t - SMOOTH_S);
  const to = Math.min(keys[keys.length - 1].t, t + SMOOTH_S);
  if (to <= from) return linear(keys, t);
  const n = Math.max(1, Math.round((to - from) / STEP_S));
  let sum = 0;
  for (let i = 0; i <= n; i++) sum += linear(keys, from + ((to - from) * i) / n);
  return sum / (n + 1);
}

/** Centre of the window at a moment of the video. */
export function cropCenterAt(crop: Crop | undefined, videoT: number, format: VideoFormat | undefined): number {
  if (!isVertical(format)) return 0.5;
  const fixed = crop?.x ?? 0.5;
  const track = crop?.follow && crop.follow !== "fixed" ? crop.track ?? [] : [];
  if (!track.length) return clampCenter(fixed, format);
  const stretches = trackStretches(track, crop?.cuts, crop?.follow === "player");
  // The stretch in which t falls; between two stretches the window stays where the earlier one ended.
  let stretch = stretches[0];
  for (const s of stretches) if (s[0].t <= videoT) stretch = s;
  return clampCenter(smoothed(stretch, videoT), format);
}

/** Centre of the window at each frame of an item in the export (frame n shows the instant (n + 0.5) / fps). */
export function cropFrames(
  crop: Crop | undefined, length: number, fps: number, format: VideoFormat | undefined, videoAt: (local: number) => number,
): number[] {
  const count = Math.max(1, Math.round(length * fps));
  const out: number[] = [];
  for (let n = 0; n < count; n++) out.push(Math.round(cropCenterAt(crop, videoAt(Math.min(length, (n + 0.5) / fps)), format) * 1e5) / 1e5);
  // A window that never moves is sent once.
  return out.every((x) => x === out[0]) ? [out[0]] : out;
}

/**
 * Left edge in pixels of the window cut from a composition `height` pixels high: as `render.crop_positions`
 * (even, inside the frame). The golden case in `tests/golden-crop/` holds both sides to it.
 */
export function windowLeftPixels(center: number, format: VideoFormat | undefined, height: number): number {
  const width = even((height * 16) / 9);
  const win = windowPixels(format, height);
  return Math.max(0, Math.min(width - win, even(center * width - win / 2)));
}

/** Left edge and width of the window, as shares of the 16:9 frame. */
export function windowAt(center: number, format: VideoFormat | undefined): { left: number; width: number } {
  const width = windowWidth(format);
  return { left: clampCenter(center, format) - width / 2, width };
}

/** The window at a moment of the video in a vertical or square montage; undefined on 16:9. */
export function windowFor(crop: Crop | undefined, videoT: number, format: VideoFormat | undefined): { left: number; width: number } | undefined {
  return isVertical(format) ? windowAt(cropCenterAt(crop, videoT, format), format) : undefined;
}

/** The window's path from the engine's samples, in video time (player tracking or ball). */
export function cropFromTrack(keys: { t: number; x: number }[], cuts: number[], follow: CropFollow, x: number): Crop {
  return { x, follow, track: keys.map((k) => ({ t: Math.round(k.t * 1000) / 1000, x: Math.round(k.x * 1e5) / 1e5 })), ...(cuts.length ? { cuts } : {}) };
}

export function normalizeFormat(raw: unknown): VideoFormat | undefined {
  return raw === "9:16" || raw === "1:1" ? raw : undefined;
}
