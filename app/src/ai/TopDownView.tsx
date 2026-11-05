import { useEffect, useMemo, useRef } from "react";
import type { AnalysisData, AnalysisInfo, Project, TeamSide } from "../api/types";
import { buildTopDown, topDownAt, type TopDownIndex } from "./ai";
import { cssToken, drawPitch, drawTopDown, fitPitch, PRINT_GRASS, PRINT_LINE } from "./pitchCanvas";

interface Props {
  data: AnalysisData;
  teamMap: AnalysisInfo["team_map"];
  colors: Record<TeamSide, string>;
  mirror: boolean;
  getTime: () => number;
  /** From this time on the positions are turned round (second half of a whole-match video): draw them back as filmed. */
  flipFrom?: number | null;
}

export function useTopDownIndex(data: AnalysisData | null): TopDownIndex | null {
  return useMemo(() => (data ? buildTopDown(data) : null), [data]);
}

/** Animated pitch seen from above, following the video time. */
export function TopDownView({ data, teamMap, colors, mirror, getTime, flipFrom }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const index = useTopDownIndex(data)!;

  useEffect(() => {
    let raf = 0;
    let last = "";
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      const t = getTime();
      const key = `${w}x${h}:${t.toFixed(3)}`;
      if (key === last || !w || !h) return;
      last = key;
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = cssToken("--pitch", "#14281a");
      ctx.fillRect(0, 0, w, h);
      const f = fitPitch(w, h, 16 * dpr);
      drawPitch(ctx, f);
      drawTopDown(ctx, f, topDownAt(index, t), teamMap, colors, mirror !== (flipFrom != null && t >= flipFrom));
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [index, teamMap, colors, mirror, getTime, flipFrom]);

  return <canvas ref={canvas} className="ai-topdown" aria-label="Vista dall'alto" />;
}

interface SnapshotOptions {
  data: AnalysisData;
  teamMap: AnalysisInfo["team_map"];
  project: Project;
  mirror: boolean;
  t: number;
  /** "12' 34\"" or the video time. */
  label: string;
  flipFrom?: number | null;
}

/** Still image of the top-down view, for reports (PNG, 2000 px wide). */
export function topDownSnapshot({ data, teamMap, project, mirror, t, label, flipFrom }: SnapshotOptions): string {
  const W = 2000;
  const H = 1420;
  const head = 110;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  const colors = { home: project.home_color, away: project.away_color };
  // Header: teams with their colours, and the moment.
  ctx.textBaseline = "middle";
  ctx.font = "600 40px -apple-system, 'Helvetica Neue', Arial, sans-serif";
  let x = 50;
  for (const side of ["home", "away"] as const) {
    ctx.beginPath();
    ctx.arc(x + 16, head / 2, 16, 0, Math.PI * 2);
    ctx.fillStyle = colors[side];
    ctx.fill();
    ctx.strokeStyle = "#222";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#16191d";
    const name = side === "home" ? project.home_name : project.away_name;
    ctx.fillText(name, x + 44, head / 2);
    x += 44 + ctx.measureText(name).width + 60;
  }
  ctx.textAlign = "right";
  ctx.fillStyle = "#555b63";
  ctx.fillText(label, W - 50, head / 2);
  ctx.textAlign = "left";
  // Pitch.
  ctx.save();
  ctx.translate(0, head);
  const f = fitPitch(W, H - head, 40);
  drawPitch(ctx, f, PRINT_GRASS, PRINT_LINE);
  // A report shows the two teams only: dots whose team is unknown are left out.
  const frame = topDownAt(buildTopDown(data), t, 0);
  frame.items = frame.items.filter((i) => i.team === 0 || i.team === 1);
  drawTopDown(ctx, f, frame, teamMap, colors, mirror !== (flipFrom != null && t >= flipFrom));
  ctx.restore();
  return c.toDataURL("image/png");
}
