import { useEffect, useMemo, useRef, useState } from "react";
import type { AnalysisData, AnalysisInfo, Project, TagEvent, TeamSide } from "../api/types";
import { MOMENTO_INFO, type Codebook, type Momento } from "../analysis/codebook";
import { Dialog } from "../components/Dialog";
import { formatTime } from "../lib/format";
import { attackDirection, heatGrid, smooth } from "./ai";
import { phaseOptions, phaseRanges, rangesLength } from "./phases";
import { cssToken, drawHeat, drawPitch, fitPitch } from "./pitchCanvas";
import { Select } from "../components/Select";

interface Props {
  project: Project;
  data: AnalysisData;
  info: AnalysisInfo;
  /** The analysed team: phases are read from its point of view. */
  team: TeamSide;
  events: TagEvent[];
  videoId: string;
  book: Codebook;
  onClose: () => void;
}

const PHASES: Momento[] = ["FP", "FNP", "TP", "TN", "PI"];

const W = 840;
const H = 560;

export function HeatmapDialog({ project, data, info, team, events, videoId, book, onClose }: Props) {
  const [side, setSide] = useState<TeamSide>(team);
  const [momento, setMomento] = useState<Momento | null>(null);
  const [rowKey, setRowKey] = useState<string | null>(null);
  const [attackRight, setAttackRight] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const names = { home: project.home_name, away: project.away_name };

  const options = useMemo(() => (momento ? phaseOptions(events, videoId, team, book, momento) : []), [events, videoId, team, book, momento]);
  const ranges = useMemo(
    () => phaseRanges(events, videoId, team, book, { momento, rowKey }),
    [events, videoId, team, book, momento, rowKey],
  );
  const grid = useMemo(
    () => smooth(heatGrid(data, info.team_map, { side, attackRight, ranges }), 2),
    [data, info.team_map, side, attackRight, ranges],
  );
  const phaseLabel = momento
    ? `${MOMENTO_INFO[momento].long}${rowKey ? ` · ${options.find((o) => o.rowKey === rowKey)?.name ?? ""}` : ""}`
    : "Tutto il video";
  const towardsRight = attackRight || attackDirection(data, info.team_map, side) === "right";

  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const f = fitPitch(W, H, 24);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = cssToken("--panel", "#161a1f");
    ctx.fillRect(0, 0, W, H);
    drawPitch(ctx, f);
    drawHeat(ctx, f, grid);
    // Attack direction arrow under the pitch.
    const y = H - 9;
    const x0 = W / 2 - 60;
    const x1 = W / 2 + 60;
    ctx.strokeStyle = ctx.fillStyle = cssToken("--fg", "#e5e8ec");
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
    a.download = `heatmap-${names[side]}-${momento ?? "tutto"}.png`.replace(/\s+/g, "_");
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
      <div className="ai-heat-controls">
        <label className="field-inline">
          <span className="muted">Fase ({names[team]})</span>
          <Select
            className="select"
            value={momento ?? ""}
            onChange={(value) => {
              setMomento((value || null) as Momento | null);
              setRowKey(null);
            }}
          >
            <option value="">Tutto il video</option>
            {PHASES.map((m) => (
              <option key={m} value={m}>{MOMENTO_INFO[m].label} · {MOMENTO_INFO[m].long}</option>
            ))}
          </Select>
        </label>
        {momento && (
          <label className="field-inline">
            <span className="muted">Momento</span>
            <Select className="select" value={rowKey ?? ""} onChange={(value) => setRowKey(value || null)} disabled={!options.length}>
              <option value="">Tutti</option>
              {options.map((o) => (
                <option key={o.rowKey} value={o.rowKey}>{o.name} ({o.count})</option>
              ))}
            </Select>
          </label>
        )}
        {ranges && (
          <span className="muted tabular">
            {ranges.length ? `Tempo considerato ${formatTime(rangesLength(ranges))}` : "Nessun momento taggato per questa fase"}
          </span>
        )}
      </div>
      <canvas ref={canvas} width={W} height={H} className="ai-heat-canvas" />
      <p className="muted ai-note">
        {phaseLabel}: tempo trascorso per zona dai giocatori di {names[side]} nelle inquadrature di gioco con il campo
        riconosciuto. I tratti in primo piano o fuori campo non contano.
      </p>
    </Dialog>
  );
}
