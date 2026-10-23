/** Drawing a 105×68 pitch, players and heat maps on a canvas. */
import type { AnalysisInfo, AnalysisSample, TeamSide } from "../api/types";
import { PITCH_LENGTH, PITCH_WIDTH, sideOf } from "./ai";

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

export function drawPitch(ctx: CanvasRenderingContext2D, f: PitchFrame, grass = "#2f6b33", line = "rgba(255,255,255,0.85)") {
  const { k, ox, oy } = f;
  const X = (x: number) => ox + x * k;
  const Y = (y: number) => oy + y * k;
  ctx.fillStyle = grass;
  ctx.fillRect(ox - 6, oy - 6, PITCH_LENGTH * k + 12, PITCH_WIDTH * k + 12);
  ctx.strokeStyle = line;
  ctx.lineWidth = Math.max(1, k * 0.18);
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
    if (!pos) continue;
    const side = sideOf(obj, map);
    ctx.beginPath();
    ctx.arc(f.ox + pos[0] * f.k, f.oy + pos[1] * f.k, r, 0, Math.PI * 2);
    ctx.fillStyle = side ? colors[side] : obj[2] === -3 ? "#d94fd1" : "#b8bec6";
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.stroke();
  }
  const ball = sample.ball?.[3];
  if (ball) {
    ctx.beginPath();
    ctx.arc(f.ox + ball[0] * f.k, f.oy + ball[1] * f.k, Math.max(2.5, r * 0.6), 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#111";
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
