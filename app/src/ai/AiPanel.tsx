import { ArrowLeftRight, ArrowRight, Check, ChevronDown, ChevronUp, X } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AnalysisData, AnalysisInfo, AnalysisObject, AnalysisSample, Project, TagEvent, TeamSide } from "../api/types";
import type { Codebook } from "../analysis/codebook";
import { isTyping } from "../lib/keys";
import { QualityDialog } from "./QualityDialog";
import { advancedOpen, metricsShown, setAdvancedOpen, setMetricsShown } from "./aiSettingsView";
import type { BenchmarkRow } from "./quality";
import { attackDirection, clusterColor, PITCH_LENGTH, PITCH_WIDTH, reliability, sampleAt } from "./ai";
import { cssToken, drawPitch, drawPlayers, fitPitch } from "./pitchCanvas";
import type { VideoAnalysis } from "./useVideoAnalysis";
import "./Ai.css";

interface Props {
  part: "start" | "status" | "advanced";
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

/**
 * The pre-analysis in «Impostazioni AI» (A4), in three parts: `start` (Avvia / Rifai, one of the commands on top),
 * `status` (models to install, progress, errors, reliability: under the commands) and `advanced` (re-link the tracks,
 * shirts, detections, top view, ends, heat map: under «Avanzate»). Every control is the one of before, moved.
 */
export function AiPanel({ part, project, analysis, overlay, onOverlay, teamRight, onTeamRight, teamName, onHeatmap, getTime, secondHalf }: Props) {
  const { ai, info, data, error } = analysis;
  const running = info?.status === "pending" || info?.status === "running";
  const noModels = !!ai && !ai.installed && !info?.has_data;

  if (part === "start") {
    if (running) return null;
    return (
      <button id="ai-start" className={`btn sm${info || noModels ? "" : " primary"}`} onClick={() => void analysis.start()} disabled={!ai?.installed}
        title={info ? "Rifà la pre-analisi del video: campo, giocatori, arbitro e pallone" : "Riconosce campo, giocatori, arbitro e pallone e li posiziona sul campo"}>
        {info ? "Rifai la pre-analisi" : "Avvia la pre-analisi"}
      </button>
    );
  }

  if (part === "status") {
    if (noModels) {
      return (
        <div className="ai-panel">
          <p className="muted">
            Per riconoscere giocatori, pallone e campo Trama Match deve scaricare i modelli AI. Si fa una volta sola, con
            internet (circa 15 minuti); poi la pre-analisi funziona anche offline.
          </p>
          <ol className="ai-steps muted">
            <li>Apri l'app <b>Terminale</b> del Mac.</li>
            <li>Trascina nella finestra la cartella di Trama Match («Programma») dopo aver scritto <span className="mono">cd </span> e premi Invio.</li>
            <li>Incolla questo comando e premi Invio; quando ha finito, riapri Trama Match.</li>
          </ol>
          <pre className="ai-cmd mono">./scripts/install-ai.sh</pre>
          <p className="muted ai-note">Cartella dei modelli: <span className="mono">{ai.folder}</span></p>
        </div>
      );
    }
    return (
      <div className="ai-panel">
        {!running && !ai?.installed && (
          <p className="hint muted">{ai ? <>Per rifarla servono i modelli AI, che su questo computer non ci sono: si scaricano una volta dal Terminale, nella cartella di Trama Match, con <span className="mono">./scripts/install-ai.sh</span>.</> : "Stato dell'AI non disponibile: controlla che il motore sia avviato."}</p>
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
      </div>
    );
  }

  return (
    <div className="ai-panel">
      {info?.status === "done" && info.has_data && !info.stats.relinked && (
        <div className="notice ai-relink">
          <span>Pre-analisi fatta prima del ricollegamento delle tracce: i giocatori persi per un attimo risultano persone diverse. Ricollegarle rende più lunghe le tracce (vista dall'alto, «Segui il giocatore», proposte).</span>
          <button className="btn sm" onClick={() => void analysis.relink()} disabled={analysis.relinking}>
            {analysis.relinking ? "Ricollegamento…" : "Ricollega le tracce"}
          </button>
        </div>
      )}
      {data && info ? (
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
      ) : (
        <p className="muted ai-note">Squadre per maglia, porte, rilevamenti e heat map compaiono con la pre-analisi.</p>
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
        {s.analysable} campioni di gioco su {s.samples} · {s.tracks} tracce{s.spare_balls ? ` · ${s.spare_balls} rilevamenti di palloni fuori campo scartati` : ""}{s.relinked ? ` · ${s.relinked.joined} tracce ricollegate` : ""}{s.elapsed ? ` · ${Math.round(s.elapsed / 60)} min` : ""}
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
          <span><Icon icon={ArrowRight} size={14} /></span>
          <i className="team-dot" style={{ background: map[k] === "home" ? project.home_color : project.away_color }} />
          <b>{names[map[k]]}</b>
        </div>
      ))}
      <button className="btn ghost sm" onClick={swap} title="Le maglie sono assegnate alla squadra sbagliata">Scambia <Icon icon={ArrowLeftRight} size={14} /></button>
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
              Stimata · conferma <Icon icon={Check} size={14} />
            </button>
          )}
          <button
            className="btn ghost sm"
            onClick={flip}
            title={info.team_map.home_attacks ? "Direzione d'attacco confermata: invertila se è sbagliata" : "La stima è sbagliata: inverti le porte"}
          >
            Inverti porte <Icon icon={ArrowLeftRight} size={14} />
          </button>
        </span>
        <span>Porta {homeLeft ? project.away_name : project.home_name}</span>
      </div>
    </div>
  );
}

interface SettingsProps {
  onClose: () => void;
  /** The analysis is ready: proposals can be made. */
  canPropose: boolean;
  proposing: boolean;
  /** AI proposals of the video still waiting (the button says «Rifai» or «Proponi»). */
  hasProposals: boolean;
  onPropose: () => void;
  onRules: () => void;
  onWeights: () => void;
  /** Every item of the project, for the quality figures. */
  events: TagEvent[];
  team: TeamSide;
  book: Codebook;
  /** The AI's events against imported ones, computed once when the quality window opens. */
  benchmark?: () => Promise<BenchmarkRow[] | null> | BenchmarkRow[] | null;
  /** The rules profile of the match (ProfileSelect). */
  profile: ReactNode;
  /** The profile changed while AI proposals were waiting: they were made with the other one. */
  profileChanged: boolean;
  /** Avvia / Rifai la pre-analisi (AiPanel part="start"); null while it runs. */
  start: ReactNode;
  /** Progress, errors, reliability (AiPanel part="status"). */
  status: ReactNode;
  /** The rest of the pre-analysis (AiPanel part="advanced"). */
  advanced: ReactNode;
  /** The team metrics, when a pre-analysis exists. */
  metrics: ReactNode | null;
  /** A finished pre-analysis whose ends were never confirmed: «Controlla squadre e porte». */
  checkEnds: boolean;
}

/**
 * «Impostazioni AI» (A4): a panel over the right column of Analisi, from both modes. On top at most six commands
 * (profile, pre-analysis, proposals, quality, metrics, «Avanzate»), then the state of the pre-analysis; rules,
 * weights and the controls of the pre-analysis under «Avanzate», closed at first and remembered. Esc or ✕ closes it;
 * the pulsantiera keys keep tagging meanwhile.
 */
export function AiSettings({ onClose, canPropose, proposing, hasProposals, onPropose, onRules, onWeights, events, team, book, benchmark, profile, profileChanged, start, status, advanced, metrics, checkEnds }: SettingsProps) {
  const [showQuality, setShowQuality] = useState(false);
  const [open, setOpen] = useState(advancedOpen);
  const [showMetrics, setShowMetrics] = useState(metricsShown);
  const advancedRef = useRef<HTMLElement>(null);
  const toggleAdvanced = (on = !open) => {
    setOpen(on);
    setAdvancedOpen(on);
  };
  const toggleMetrics = () => {
    setShowMetrics(!showMetrics);
    setMetricsShown(!showMetrics);
  };
  const metricsOn = showMetrics && !!metrics;
  const showEnds = () => {
    toggleAdvanced(true);
    if (metricsOn) toggleMetrics();
    requestAnimationFrame(() => advancedRef.current?.querySelector(".ai-minipitch, .ai-teams")?.scrollIntoView({ block: "nearest" }));
  };
  // The comparison with imported data is computed once per opening of the window, not at every render.
  const [bench, setBench] = useState<{ rows: BenchmarkRow[] | null; loading: boolean }>({ rows: null, loading: false });
  const opened = useRef(0);
  const openQuality = () => {
    const run = ++opened.current;
    setShowQuality(true);
    const result = benchmark?.() ?? null;
    if (!(result instanceof Promise)) {
      setBench({ rows: result, loading: false });
      return;
    }
    setBench({ rows: null, loading: true });
    result
      .then((rows) => run === opened.current && setBench({ rows, loading: false }))
      .catch(() => run === opened.current && setBench({ rows: null, loading: false }));
  };
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isTyping(e.target) || document.querySelector(".scrim")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const proposeButton = (label: string, primary: boolean) => (
    <button className={`btn sm${primary ? " primary" : ""}`} onClick={onPropose} disabled={!canPropose || proposing} title={canPropose ? "Le proposte dell'AI in attesa vengono rifatte; accettate, scartate e importate restano" : "Serve prima la pre-analisi AI"}>
      {proposing ? "Calcolo le proposte…" : label}
    </button>
  );

  return (
    <div className="ai-settings" role="region" aria-label="Impostazioni AI">
      {showQuality && (
        <QualityDialog events={events} team={team} book={book} bench={bench.rows} benchLoading={bench.loading} onClose={() => { opened.current++; setShowQuality(false); }} />
      )}
      <div className="ai-settings-head">
        <h3>Impostazioni AI</h3>
        <button className="btn ghost sm icon" onClick={onClose} title="Chiudi (Esc)" aria-label="Chiudi le impostazioni AI"><Icon icon={X} /></button>
      </div>
      <div className="ai-commands" aria-label="Comandi dell'AI">
        <div className="ai-profile">
          <span className="muted">Profilo</span>
          {profile}
        </div>
        {start}
        {proposeButton(hasProposals ? "Rifai le proposte" : "Proponi i tag", !hasProposals && !profileChanged)}
        <button className="btn ghost bordered sm" onClick={openQuality} title="Quante proposte erano giuste, per tipo, e il confronto con gli eventi importati o ESPN">
          Qualità AI…
        </button>
        {metrics && (
          <button id="ai-metrics" className={`btn ghost bordered sm${metricsOn ? " on" : ""}`} aria-pressed={metricsOn} onClick={toggleMetrics} title="La forma delle due squadre lungo la partita: altezza, ampiezza, compattezza">
            Metriche di squadra
          </button>
        )}
        <button id="ai-advanced" className={`btn ghost bordered sm${open ? " on" : ""}`} aria-expanded={open} aria-controls="ai-advanced-body" onClick={() => toggleAdvanced()} title="Regole, pesi, squadre per maglia, porte, rilevamenti, heat map">
          Avanzate <Icon icon={open ? ChevronUp : ChevronDown} size={14} />
        </button>
      </div>
      {profileChanged && hasProposals && (
        <div className="notice ai-notice">
          <span>Profilo cambiato: le proposte in attesa sono state fatte con le regole di prima.</span>
          {proposeButton("Rifai le proposte", false)}
        </div>
      )}
      {checkEnds && (
        <div className="notice ai-notice">
          <span className="warn-icon">Controlla squadre e porte: le maglie e la direzione d'attacco sono stimate.</span>
          <button className="btn sm" onClick={showEnds}>Controlla</button>
        </div>
      )}
      {!canPropose && <p className="muted ai-note">Le proposte dell'AI nascono dalla pre-analisi.</p>}
      {metricsOn ? (
        <section className="ai-settings-section">{metrics}</section>
      ) : (
        <>
          <section className="ai-settings-section">{status}</section>
          {open && (
            <section id="ai-advanced-body" ref={advancedRef} className="ai-settings-section ai-advanced" aria-label="Avanzate">
              <div className="ai-settings-row">
                <button className="btn ghost bordered sm" onClick={onRules} title="Altezze, zone e durate con cui l'AI decide le fasi: le regole del profilo o di questa gara">
                  Regole…
                </button>
                <button className="btn ghost bordered sm" onClick={onWeights} title="Pesi dell'ordine per importanza dei tag importati: quanto contano esito, progressione, somiglianza tra clip…">
                  Pesi…
                </button>
              </div>
              {advanced}
            </section>
          )}
        </>
      )}
    </div>
  );
}
