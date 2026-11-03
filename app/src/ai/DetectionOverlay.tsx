import { useEffect, useRef } from "react";
import type { AnalysisData, AnalysisInfo, TeamSide } from "../api/types";
import { sampleAt, sideOf } from "./ai";

interface Props {
  data: AnalysisData;
  teamMap: AnalysisInfo["team_map"];
  colors: Record<TeamSide, string>;
  /** Frame aspect ratio of the video (width / height). */
  aspect: number;
  getTime: () => number;
}

const SHOT_NOTES: Record<string, string> = {
  primo_piano: "Primo piano: non analizzato",
  altro: "Inquadratura non di gioco: non analizzata",
  replay: "Replay: non analizzato",
};

/** Players, referee and ball found by the AI, drawn over the picture (object-fit: contain). */
export function DetectionOverlay({ data, teamMap, colors, aspect, getTime }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);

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
      const sample = sampleAt(data, getTime());
      const key = `${w}x${h}:${sample?.t ?? "-"}`;
      if (key === last) return;
      last = key;
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      if (!ctx || !sample) return;
      // Picture rectangle inside the element.
      const pw = Math.min(w, h * aspect);
      const ph = pw / aspect;
      const ox = (w - pw) / 2;
      const oy = (h - ph) / 2;
      ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
      ctx.font = `600 ${Math.round(10 * dpr)}px -apple-system, sans-serif`;
      for (const obj of sample.objs) {
        const [, , team, x1, y1, x2, y2, pos] = obj;
        if (x2 <= x1 || y2 <= y1) continue; // positions from outside data: no box in the picture
        const side = sideOf(obj, teamMap);
        const color = side ? colors[side] : team === -3 ? "#d94fd1" : "#b8bec6";
        const bx = ox + x1 * pw;
        const by = oy + y1 * ph;
        const bw = (x2 - x1) * pw;
        const bh = (y2 - y1) * ph;
        // Ellipse at the feet (where the pitch position is measured) and a light box.
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.35;
        ctx.strokeRect(bx, by, bw, bh);
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.ellipse(bx + bw / 2, by + bh, Math.max(bw * 0.6, 6 * dpr), Math.max(bw * 0.2, 2 * dpr), 0, 0, Math.PI * 2);
        ctx.stroke();
        if (!pos) {
          // Not placed on the pitch: dashed ellipse.
          ctx.setLineDash([3 * dpr, 3 * dpr]);
          ctx.strokeStyle = "rgba(0,0,0,0.6)";
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      if (sample.ball) {
        const [bx, by] = sample.ball;
        ctx.beginPath();
        ctx.arc(ox + bx * pw, oy + by * ph, 7 * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2 * dpr;
        ctx.stroke();
      }
      const note = SHOT_NOTES[sample.shot] ?? (sample.H ? "" : "Campo non riconosciuto");
      if (note) {
        const tw = ctx.measureText(note).width;
        ctx.fillStyle = "rgba(0,0,0,0.65)";
        ctx.fillRect(ox + 8 * dpr, oy + ph - 26 * dpr, tw + 16 * dpr, 18 * dpr);
        ctx.fillStyle = "#e5e8ec";
        ctx.fillText(note, ox + 16 * dpr, oy + ph - 13 * dpr);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [data, teamMap, colors, aspect, getTime]);

  return <canvas ref={canvas} className="ai-overlay" aria-hidden />;
}
