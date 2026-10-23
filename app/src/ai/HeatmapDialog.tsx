import { useEffect, useMemo, useRef, useState } from "react";
import type { AnalysisData, AnalysisInfo, Project, TeamSide } from "../api/types";
import { Dialog } from "../components/Dialog";
import { attackDirection, heatGrid, smooth } from "./ai";
import { drawHeat, drawPitch, fitPitch } from "./pitchCanvas";

interface Props {
  project: Project;
  data: AnalysisData;
  info: AnalysisInfo;
  initialSide: TeamSide;
  onClose: () => void;
}

const W = 840;
const H = 560;

export function HeatmapDialog({ project, data, info, initialSide, onClose }: Props) {
  const [side, setSide] = useState<TeamSide>(initialSide);
  const [attackRight, setAttackRight] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const names = { home: project.home_name, away: project.away_name };

  const grid = useMemo(() => smooth(heatGrid(data, info.team_map, { side, attackRight }), 2), [data, info.team_map, side, attackRight]);
  const towardsRight = attackRight || attackDirection(data, info.team_map, side) === "right";

  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const f = fitPitch(W, H, 24);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#161a1f";
    ctx.fillRect(0, 0, W, H);
    drawPitch(ctx, f, "#1f3d24", "rgba(255,255,255,0.55)");
    drawHeat(ctx, f, grid);
    // Attack direction arrow under the pitch.
    const y = H - 9;
    const x0 = W / 2 - 60;
    const x1 = W / 2 + 60;
    ctx.strokeStyle = ctx.fillStyle = "#e5e8ec";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
    const tip = towardsRight ? x1 : x0;
    const back = towardsRight ? -8 : 8;
    ctx.beginPath();
    ctx.moveTo(tip, y);
    ctx.lineTo(tip + back, y - 5);
    ctx.lineTo(tip + back, y + 5);
    ctx.fill();
  }, [grid, towardsRight]);

  const download = () => {
    const url = canvas.current?.toDataURL("image/png");
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = `heatmap-${names[side].replace(/\s+/g, "_")}.png`;
    a.click();
  };

  return (
    <Dialog
      title="Heat map"
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={download}>Salva PNG</button>
          <button className="btn primary" onClick={onClose}>Chiudi</button>
        </>
      }
    >
      <div className="ai-heat-controls">
        <div className="part-tabs" role="tablist" aria-label="Squadra">
          {(["home", "away"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={side === t} className={`part-tab${side === t ? " active" : ""}`} onClick={() => setSide(t)}>
              <i className="team-dot" style={{ background: t === "home" ? project.home_color : project.away_color }} /> {names[t]}
            </button>
          ))}
        </div>
        <label className="ai-toggle">
          <input type="checkbox" checked={attackRight} onChange={(e) => setAttackRight(e.target.checked)} />
          Attacca sempre verso destra
        </label>
      </div>
      <canvas ref={canvas} width={W} height={H} className="ai-heat-canvas" />
      <p className="muted ai-note">
        Tempo trascorso per zona dai giocatori di {names[side]} nelle inquadrature di gioco con il campo riconosciuto. I
        tratti in primo piano o fuori campo non contano.
      </p>
    </Dialog>
  );
}
