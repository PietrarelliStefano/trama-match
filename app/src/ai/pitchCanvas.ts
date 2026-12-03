/** Drawing a 105×68 pitch, players and heat maps on a canvas. */
import type { AnalysisInfo, AnalysisSample, TeamSide } from "../api/types";
import { field, pitchObjects, swatches, ui } from "../../../vendor/trama/tokens";
import { PITCH_LENGTH, PITCH_WIDTH, sideOf, type TopDownItem } from "./ai";

/** The Trama pitch of the suite (identity 3.0, BRAND §13): dark grass, opaque chalk lines, discs with a chalk ring. */
export const TRAMA = field.trama;
/** Referees in the editor's violet (the third group), dots of no known team in the muted grey of the interface. */
const REFEREE = swatches[7];
const UNKNOWN = ui.dark.textMuted;
const BALL = pitchObjects.white;
const BALL_RIM = pitchObjects.ballBorder;

export interface PitchFrame {
  /** pixels per metre */
  k: number;
  ox: number;
  oy: number;
}

export function fitPitch(width: number, height: number, margin = 10): PitchFrame {
  const k = Math.min((width - 2 * margin) / PITCH_LENGTH, (height - 2 * margin) / PITCH_WIDTH);
  return { k, ox: (width - PITCH_LENGTH * k) / 2, oy: (height - PITCH_WIDTH * k) / 2 };
}

/** A colour token of global.css (canvas cannot use var()), with its value as the fallback outside a page. */
export function cssToken(name: string, fallback: string): string {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  } catch {
    return fallback;
  }
}

/** The pitch, the same on screen and on paper (the PDF insets it, as the suite's match plan). */
export function drawPitch(ctx: CanvasRenderingContext2D, f: PitchFrame, grass: string = TRAMA.grass, line: string = TRAMA.line) {
  const { k, ox, oy } = f;
  const X = (x: number) => ox + x * k;
  const Y = (y: number) => oy + y * k;
  ctx.fillStyle = grass;
  ctx.fillRect(ox - 6, oy - 6, PITCH_LENGTH * k + 12, PITCH_WIDTH * k + 12);
  ctx.strokeStyle = line;
  ctx.lineWidth = Math.max(1, k * 0.18 * TRAMA.lineWeight);
  ctx.strokeRect(X(0), Y(0), PITCH_LENGTH * k, PITCH_WIDTH * k);
  ctx.beginPath();
  ctx.moveTo(X(PITCH_LENGTH / 2), Y(0));
  ctx.lineTo(X(PITCH_LENGTH / 2), Y(PITCH_WIDTH));
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(X(PITCH_LENGTH / 2), Y(PITCH_WIDTH / 2), 9.15 * k, 0, Math.PI * 2);
  ctx.stroke();
  for (const [x0, s] of [[0, 1], [PITCH_LENGTH, -1]] as const) {
    for (const [d, w] of [[16.5, 40.32], [5.5, 18.32]] as const) {
      const xa = X(Math.min(x0, x0 + s * d));
      ctx.strokeRect(xa, Y((PITCH_WIDTH - w) / 2), d * k, w * k);
    }
    ctx.beginPath();
    ctx.arc(X(x0 + s * 11), Y(PITCH_WIDTH / 2), Math.max(1.5, k * 0.3), 0, Math.PI * 2);
    ctx.fillStyle = line;
    ctx.fill();
  }
}

export function drawPlayers(
  ctx: CanvasRenderingContext2D, f: PitchFrame, sample: AnalysisSample, map: AnalysisInfo["team_map"],
  colors: Record<TeamSide, string>,
) {
  const r = Math.max(3, f.k * 1.1);
  for (const obj of sample.objs) {
    const pos = obj[7];
    if (!pos || obj[2] === -3) continue; // referees are not drawn on the pitch
    const side = sideOf(obj, map);
    ctx.beginPath();
    ctx.arc(f.ox + pos[0] * f.k, f.oy + pos[1] * f.k, r, 0, Math.PI * 2);
    ctx.fillStyle = side ? colors[side] : UNKNOWN;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = TRAMA.ring;
    ctx.stroke();
  }
  const ball = sample.ball?.[3];
  if (ball) {
    ctx.beginPath();
    ctx.arc(f.ox + ball[0] * f.k, f.oy + ball[1] * f.k, Math.max(2.5, r * 0.6), 0, Math.PI * 2);
    ctx.fillStyle = BALL;
    ctx.fill();
    ctx.strokeStyle = BALL_RIM;
    ctx.stroke();
  }
}

/** Colour ramp from transparent to hot (dark red → orange → pale yellow). */
function ramp(v: number): [number, number, number, number] {
  const t = Math.max(0, Math.min(1, v));
  const r = Math.round(120 + 135 * Math.min(1, t * 1.6));
  const g = Math.round(20 + 220 * Math.max(0, t - 0.35) / 0.65);
  const b = Math.round(30 + 150 * Math.max(0, t - 0.8) / 0.2);
  return [r, g, b, Math.round(255 * Math.pow(t, 0.6) * 0.88)];
}

export function drawHeat(ctx: CanvasRenderingContext2D, f: PitchFrame, grid: Float32Array) {
  let max = 0;
  for (const v of grid) max = Math.max(max, v);
  if (max <= 0) return;
  const img = new ImageData(PITCH_LENGTH, PITCH_WIDTH);
  for (let i = 0; i < grid.length; i++) {
    const [r, g, b, a] = ramp(grid[i] / max);
    img.data.set([r, g, b, a], i * 4);
  }
  const off = document.createElement("canvas");
  off.width = PITCH_LENGTH;
  off.height = PITCH_WIDTH;
  off.getContext("2d")!.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(off, f.ox, f.oy, PITCH_LENGTH * f.k, PITCH_WIDTH * f.k);
  ctx.restore();
}


function itemColor(item: TopDownItem, map: AnalysisInfo["team_map"], colors: Record<TeamSide, string>): string {
  if (item.team === -3) return REFEREE;
  const side = sideOf([item.id, item.kind, item.team, 0, 0, 0, 0, null], map);
  return side ? colors[side] : UNKNOWN;
}

/** Top-down replay frame: trails, players (faded when out of the picture), ball. */
export function drawTopDown(
  ctx: CanvasRenderingContext2D, f: PitchFrame, frame: { items: TopDownItem[]; ball: TopDownItem | null },
  map: AnalysisInfo["team_map"], colors: Record<TeamSide, string>, mirror = false,
) {
  const X = (x: number) => f.ox + (mirror ? PITCH_LENGTH - x : x) * f.k;
  const Y = (y: number) => f.oy + (mirror ? PITCH_WIDTH - y : y) * f.k;
  const r = Math.max(4, f.k * 1.15);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const trail = (item: TopDownItem, color: string, width: number) => {
    if (item.trail.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    item.trail.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.stroke();
    ctx.globalAlpha = 1;
  };
  for (const item of frame.items) trail(item, itemColor(item, map, colors), Math.max(1.5, f.k * 0.35));
  if (frame.ball) trail(frame.ball, BALL, Math.max(1, f.k * 0.25));
  // Ghosts first, so players in the picture stay on top.
  const ordered = [...frame.items].sort((a, b) => Number(b.ghost) - Number(a.ghost));
  for (const item of ordered) {
    const referee = item.team === -3;
    ctx.globalAlpha = item.ghost ? 0.3 : 1;
    ctx.beginPath();
    ctx.arc(X(item.x), Y(item.y), referee ? r * 0.75 : r, 0, Math.PI * 2);
    ctx.fillStyle = itemColor(item, map, colors);
    ctx.fill();
    ctx.lineWidth = Math.max(1, f.k * 0.22);
    ctx.strokeStyle = TRAMA.ring;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (frame.ball) {
    ctx.beginPath();
    ctx.arc(X(frame.ball.x), Y(frame.ball.y), Math.max(3, r * 0.55), 0, Math.PI * 2);
    ctx.fillStyle = BALL;
    ctx.fill();
    ctx.lineWidth = Math.max(1, f.k * 0.2);
    ctx.strokeStyle = BALL_RIM;
    ctx.stroke();
  }
  ctx.restore();
}
