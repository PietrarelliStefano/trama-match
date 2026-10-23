/**
 * Drawing of editor graphics. The same code draws the preview and the PNG
 * layers sent to the export, so the exported video matches the editor.
 */
import type { Graphic, GraphicType, Point } from "./model";

export const GRAPHIC_LABELS: Record<GraphicType, string> = {
  text: "Testo",
  arrow: "Freccia",
  curve: "Freccia curva",
  line: "Linea",
  circle: "Cerchio",
  rect: "Rettangolo",
  zone: "Zona",
  spotlight: "Faretto",
  freehand: "Mano libera",
  timer: "Cronometro",
};

export const PALETTE = ["#ffd400", "#ffffff", "#ff3b30", "#2f8cff", "#34c759", "#111111"];

export function defaults(type: GraphicType): Pick<Graphic, "color" | "width" | "size" | "fill" | "dashed" | "text"> {
  switch (type) {
    case "text":
      return { color: "#ffffff", width: 0, size: 44, text: "Testo" };
    case "timer":
      return { color: "#ffffff", width: 0, size: 40 };
    case "zone":
      return { color: "#ffd400", width: 4, fill: 0.28 };
    case "rect":
    case "circle":
      return { color: "#ffd400", width: 6, fill: 0 };
    case "spotlight":
      return { color: "#ffffff", width: 4, fill: 0.55 };
    default:
      return { color: "#ffd400", width: 7, dashed: false };
  }
}

/** Opacity of a graphic at item-local time, or 0 when not shown. */
export function alphaAt(g: Graphic, local: number): number {
  const t = local - g.start;
  if (t < 0 || t > g.duration) return 0;
  let a = 1;
  if (g.fadeIn > 0) a = Math.min(a, t / g.fadeIn);
  if (g.fadeOut > 0) a = Math.min(a, (g.duration - t) / g.fadeOut);
  return Math.max(0, Math.min(1, a));
}

function timerText(g: Graphic, local: number): string {
  const s = Math.max(0, Math.floor(local - g.start));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Everything that changes how a graphic looks at this time; equal keys mean
 * an identical picture, so the export only draws a new layer when it changes.
 */
export function stateKey(g: Graphic, local: number): string | null {
  const a = alphaAt(g, local);
  if (a <= 0.004) return null;
  return `${g.id}:${a.toFixed(2)}${g.type === "timer" ? `:${timerText(g, local)}` : ""}`;
}

const px = (p: Point, w: number, h: number): [number, number] => [p.x * w, p.y * h];

function arrowHead(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45));
  ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45));
  ctx.closePath();
  ctx.fill();
}

function withAlpha(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})`;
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

/** Draw one graphic on a canvas of size w×h (the 16:9 frame). */
export function drawGraphic(ctx: CanvasRenderingContext2D, g: Graphic, local: number, w: number, h: number) {
  const alpha = alphaAt(g, local);
  if (alpha <= 0) return;
  const k = h / 1080;
  const pts = g.points.map((p) => px(p, w, h));
  if (!pts.length) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = g.color;
  ctx.fillStyle = g.color;
  ctx.lineWidth = Math.max(1, g.width * k);
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 6 * k;
  if (g.dashed) ctx.setLineDash([g.width * 2.6 * k, g.width * 2 * k]);

  switch (g.type) {
    case "line":
    case "freehand": {
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (const p of pts.slice(1)) ctx.lineTo(...p);
      ctx.stroke();
      break;
    }
    case "arrow": {
      const [a, b] = [pts[0], pts[pts.length - 1]];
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
    case "circle": {
      const [c, e] = [pts[0], pts[1] ?? pts[0]];
      ctx.beginPath();
      ctx.ellipse(c[0], c[1], Math.abs(e[0] - c[0]) || 1, Math.abs(e[1] - c[1]) || 1, 0, 0, Math.PI * 2);
      if (g.fill) {
        ctx.fillStyle = withAlpha(g.color, g.fill);
        ctx.fill();
      }
      ctx.stroke();
      break;
    }
    case "rect": {
      const [a, b] = [pts[0], pts[1] ?? pts[0]];
      ctx.beginPath();
      ctx.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      if (g.fill) {
        ctx.fillStyle = withAlpha(g.color, g.fill);
        ctx.fill();
      }
      ctx.stroke();
      break;
    }
    case "zone": {
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (const p of pts.slice(1)) ctx.lineTo(...p);
      ctx.closePath();
      ctx.fillStyle = withAlpha(g.color, g.fill ?? 0.28);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "spotlight": {
      const [c, e] = [pts[0], pts[1] ?? pts[0]];
      const rx = Math.abs(e[0] - c[0]) || 1;
      const ry = Math.abs(e[1] - c[1]) || 1;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.ellipse(c[0], c[1], rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(0, 0, 0, ${g.fill ?? 0.55})`;
      ctx.fill("evenodd");
      ctx.beginPath();
      ctx.ellipse(c[0], c[1], rx, ry, 0, 0, Math.PI * 2);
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
      ctx.fillStyle = "rgba(10, 12, 15, 0.78)";
      roundRect(ctx, x, y, boxW, boxH, size * 0.22);
      ctx.fill();
      ctx.fillStyle = g.color;
      ctx.fillRect(x, y, Math.max(3, size * 0.12), boxH);
      lines.forEach((l, i) => ctx.fillText(l, x + padX, y + padY + size / 2 + i * lineH));
      break;
    }
  }
  ctx.restore();
}

export function drawAll(ctx: CanvasRenderingContext2D, graphics: Graphic[], local: number, w: number, h: number) {
  for (const g of graphics) drawGraphic(ctx, g, local, w, h);
}

/** Rough bounds in frame units, for selection. Text size is estimated. */
export function bounds(g: Graphic): { x0: number; y0: number; x1: number; y1: number } {
  const xs = g.points.map((p) => p.x);
  const ys = g.points.map((p) => p.y);
  let x0 = Math.min(...xs);
  let y0 = Math.min(...ys);
  let x1 = Math.max(...xs);
  let y1 = Math.max(...ys);
  if (g.type === "circle" || g.type === "spotlight") {
    const [c, e] = [g.points[0], g.points[1] ?? g.points[0]];
    const rx = Math.abs(e.x - c.x);
    const ry = Math.abs(e.y - c.y);
    [x0, y0, x1, y1] = [c.x - rx, c.y - ry, c.x + rx, c.y + ry];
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

export function hitTest(g: Graphic, p: Point, tolerance = 0.015): boolean {
  const b = bounds(g);
  return p.x >= b.x0 - tolerance && p.x <= b.x1 + tolerance && p.y >= b.y0 - tolerance && p.y <= b.y1 + tolerance;
}

export function translate(g: Graphic, dx: number, dy: number): Graphic {
  return { ...g, points: g.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
}
