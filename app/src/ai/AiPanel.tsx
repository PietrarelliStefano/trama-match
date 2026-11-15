import { useEffect, useRef, useState } from "react";
import type { AnalysisData, AnalysisInfo, AnalysisObject, AnalysisSample, Project, TeamSide } from "../api/types";
import { attackDirection, clusterColor, PITCH_LENGTH, PITCH_WIDTH, reliability, sampleAt } from "./ai";
import { cssToken, drawPitch, drawPlayers, fitPitch } from "./pitchCanvas";
import type { VideoAnalysis } from "./useVideoAnalysis";
import "./Ai.css";

interface Props {
  project: Project;
  analysis: VideoAnalysis;
  overlay: boolean;
  onOverlay: (on: boolean) => void;
  teamRight: boolean;
  onTeamRight: (on: boolean) => void;
  teamName: string;
  onHeatmap: () => void;
  getTime: () => number;
  /** Start of the 2nd half in a whole-match video: the mini pitch turns there, to stay as the video shows it. */
  secondHalf?: number | null;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function teamColors(project: Project): Record<TeamSide, string> {
  return { home: project.home_color, away: project.away_color };
}

export function AiPanel({ project, analysis, overlay, onOverlay, teamRight, onTeamRight, teamName, onHeatmap, getTime, secondHalf }: Props) {
  const { ai, info, data, error } = analysis;
  const running = info?.status === "pending" || info?.status === "running";

  if (ai && !ai.installed && !info?.has_data) {
    return (
      <div className="ai-panel">
        <h3>Pre-analisi AI</h3>
        <p className="muted">
          Per riconoscere giocatori, pallone e campo MatchMind deve scaricare i modelli AI. Si fa una volta sola, con
          internet (circa 15 minuti); poi la pre-analisi funziona anche offline.
        </p>
        <ol className="ai-steps muted">
          <li>Apri l'app <b>Terminale</b> del Mac.</li>
          <li>Trascina nella finestra la cartella di MatchMind («Programma») dopo aver scritto <span className="mono">cd </span> e premi Invio.</li>
          <li>Incolla questo comando e premi Invio; quando ha finito, riapri MatchMind.</li>
        </ol>
        <pre className="ai-cmd mono">./scripts/install-ai.sh</pre>
        <p className="muted ai-note">Cartella dei modelli: <span className="mono">{ai.folder}</span></p>
      </div>
    );
  }

  return (
    <div className="ai-panel">
      <div className="ai-head">
        <h3>Pre-analisi AI</h3>
        {!running && (
          <button className={`btn sm${info ? "" : " primary"}`} onClick={() => void analysis.start()} disabled={!ai?.installed}>
            {info ? "Rifai" : "Avvia"}
          </button>
        )}
      </div>
      {!running && !ai?.installed && (
        <p className="hint muted">{ai ? <>Per rifarla servono i modelli AI, che su questo computer non ci sono: si scaricano una volta dal Terminale, nella cartella di MatchMind, con <span className="mono">./scripts/install-ai.sh</span>.</> : "Stato dell'AI non disponibile: controlla che il motore sia avviato."}</p>
      )}

      {!info && !running && (
        <p className="muted">
          Riconosce campo, giocatori, arbitro e pallone, e li posiziona sul campo 105×68. Gira in background: puoi continuare
          a taggare. Per una partita intera servono circa 10–15 minuti.
        </p>
      )}

      {running && info && (
        <div className="ai-progress">
          <div className="progress"><i style={{ width: pct(info.progress) }} /></div>
          <span className="muted tabular">
            {info.status === "pending" ? "In coda…" : `Analisi in corso · ${pct(info.progress)}`}
          </span>
        </div>
      )}

      {info?.status === "error" && <p className="ai-error">Analisi non riuscita: {info.error}</p>}
      {error && <p className="ai-error">{error}</p>}

      {info?.status === "done" && <Reliability info={info} />}

      {data && info && (
        <>
          <TeamMapping project={project} data={data} info={info} onChange={(m) => void analysis.setTeamMap(m)} />
          <label className="ai-toggle">
            <input type="checkbox" checked={overlay} onChange={(e) => onOverlay(e.target.checked)} />
            Mostra i rilevamenti sul video
          </label>
          <label className="ai-toggle" title="Vale per la vista dall'alto e per i fermi immagine">
            <input type="checkbox" checked={teamRight} onChange={(e) => onTeamRight(e.target.checked)} />
            Vista dall'alto: {teamName} attacca verso destra
          </label>
          <MiniPitch project={project} data={data} info={info} getTime={getTime} secondHalf={secondHalf ?? null} onChange={(m) => void analysis.setTeamMap(m)} />
          <button className="btn" onClick={onHeatmap}>Heat map…</button>
        </>
      )}
    </div>
  );
}

function Reliability({ info }: { info: AnalysisInfo }) {
  const r = reliability(info);
  const s = info.stats;
  if (!r) return <p className="muted">Nessuna fase di gioco riconosciuta nel video.</p>;
  const rows: [string, number, string][] = [
    ["Campo riconosciuto", r.calibrated, "Momenti di gioco in cui il campo è stato agganciato"],
    ["Giocatori sul campo", r.positioned, "Rilevamenti con una posizione in metri"],
    ["Pallone visto", r.ball, "Il pallone è piccolo: spesso si perde nei lanci lunghi"],
  ];
  return (
    <div className="ai-stats">
      {rows.map(([label, v, hint]) => (
        <div key={label} className="ai-stat" title={hint}>
          <span>{label}</span>
          <div className="progress"><i style={{ width: pct(v), background: v >= 0.75 ? "var(--ok)" : v >= 0.5 ? "var(--warn)" : "var(--danger)" }} /></div>
          <b className="tabular">{pct(v)}</b>
        </div>
      ))}
      <p className="muted ai-note">
        {s.analysable} campioni di gioco su {s.samples} · {s.tracks} tracce{s.spare_balls ? ` · ${s.spare_balls} rilevamenti di palloni fuori campo scartati` : ""}{s.elapsed ? ` · ${Math.round(s.elapsed / 60)} min` : ""}
      </p>
    </div>
  );
}

function TeamMapping({ project, data, info, onChange }: { project: Project; data: AnalysisData; info: AnalysisInfo; onChange: (m: AnalysisInfo["team_map"]) => void }) {
  if (!data.teams.colors_bgr) return <p className="muted">Maglie non distinte: servono più inquadrature di gioco.</p>;
  const map = { "0": info.team_map["0"] ?? "home", "1": info.team_map["1"] ?? "away" } as const;
  const names = { home: project.home_name, away: project.away_name };
  const swap = () => onChange({ ...info.team_map, "0": map["1"], "1": map["0"] });
  return (
    <div className="ai-teams">
      <span className="muted">Maglie riconosciute</span>
      {(["0", "1"] as const).map((k) => (
        <div key={k} className="ai-team">
          <i className="ai-swatch" style={{ background: clusterColor(data, Number(k) as 0 | 1) }} />
          <span>→</span>
          <i className="team-dot" style={{ background: map[k] === "home" ? project.home_color : project.away_color }} />
          <b>{names[map[k]]}</b>
        </div>
      ))}
      <button className="btn ghost sm" onClick={swap} title="Le maglie sono assegnate alla squadra sbagliata">Scambia ⇄</button>
    </div>
  );
}

/** The sample as the video shows it in the 2nd half (the analysis keeps 1st-half ends for the whole match). */
function turned(sample: AnalysisSample): AnalysisSample {
  const turn = (p: [number, number] | null): [number, number] | null => (p ? [PITCH_LENGTH - p[0], PITCH_WIDTH - p[1]] : null);
  return {
    ...sample,
    objs: sample.objs.map((o) => [o[0], o[1], o[2], o[3], o[4], o[5], o[6], turn(o[7])] as AnalysisObject),
    ball: sample.ball ? [sample.ball[0], sample.ball[1], sample.ball[2], turn(sample.ball[3])] : null,
  };
}

function MiniPitch({ project, data, info, getTime, secondHalf, onChange }: { project: Project; data: AnalysisData; info: AnalysisInfo; getTime: () => number; secondHalf: number | null; onChange: (m: AnalysisInfo["team_map"]) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [second, setSecond] = useState(false);
  const homeAttacks = attackDirection(data, info.team_map, "home");
  // Labels as the video shows the ends now: the teams change ends at half time.
  const homeLeft = (homeAttacks === "right") !== second;
  const flip = () => onChange({ ...info.team_map, home_attacks: homeAttacks === "left" ? "right" : "left" });
  const confirm = () => onChange({ ...info.team_map, home_attacks: homeAttacks });

  useEffect(() => {
    let raf = 0;
    let last = "";
    const colors = teamColors(project);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      const t = getTime();
      const isSecond = secondHalf != null && t >= secondHalf;
      setSecond(isSecond);
      const found = sampleAt(data, t);
      const sample = found && isSecond ? turned(found) : found;
      const key = `${w}x${h}:${sample?.t ?? "-"}:${isSecond}`;
      if (key === last || !w || !h) return;
      last = key;
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      const f = fitPitch(w, h, 8 * dpr);
      drawPitch(ctx, f);
      if (sample?.H) drawPlayers(ctx, f, sample, info.team_map, colors);
      else {
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = cssToken("--fg", "#e5e8ec");
        ctx.font = `${Math.round(12 * dpr)}px -apple-system, sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(sample ? "Posizioni non disponibili in questa inquadratura" : "Nessun dato", w / 2, h / 2);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [project, data, info.team_map, getTime, secondHalf]);

  return (
    <div className="ai-minipitch">
      <canvas ref={canvas} />
      <div className="ai-minipitch-legend muted">
        <span>Porta {homeLeft ? project.home_name : project.away_name}</span>
        {secondHalf != null && <span className="ai-minipitch-half">{second ? "2° tempo" : "1° tempo"}</span>}
        <span className="ai-minipitch-dir">
          {!info.team_map.home_attacks && (
            <button className="btn sm" onClick={confirm} title="Le porte scritte qui sono come nel video in questo momento: se è così, conferma (serve anche ad assegnare i portieri)">
              Stimata · conferma ✓
            </button>
          )}
          <button
            className="btn ghost sm"
            onClick={flip}
            title={info.team_map.home_attacks ? "Direzione d'attacco confermata: invertila se è sbagliata" : "La stima è sbagliata: inverti le porte"}
          >
            Inverti porte ⇄
          </button>
        </span>
        <span>Porta {homeLeft ? project.away_name : project.home_name}</span>
      </div>
    </div>
  );
}
