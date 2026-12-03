import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { PART_LABELS, type Part, type Project, type ProjectInput, type Video } from "../../api/types";
import { DateField } from "../../components/DateField";
import { ConfirmDialog } from "../../components/Dialog";
import { FileBrowser } from "../../components/FileBrowser";
import { VideoPlayer, type PlayerHandle } from "../../components/VideoPlayer";
import { formatBytes, formatDuration, formatTime, resolutionLabel } from "../../lib/format";
import { onFileDrop } from "../../lib/commands";
import { notify } from "../../lib/notify";
import "./GaraPage.css";
import { ExternalDataPanel } from "./ExternalDataPanel";
import { GARA_TABS, setGaraTab, useGaraTab } from "./garaTabs";
import { TramaPanel } from "./TramaPanel";
import { RosterPanel } from "./RosterPanel";

interface Props {
  project: Project;
  onChange: (project: Project) => void;
  reload: () => Promise<void>;
  /** Bumped by the shell when a background import ends: rosters are read again. */
  dataVersion?: number;
}

const PART_ORDER = Object.keys(PART_LABELS) as Part[];

function nextPart(videos: Video[]): Part {
  const used = new Set(videos.map((v) => v.part));
  return PART_ORDER.find((p) => !used.has(p)) ?? "ALTRO";
}

export function GaraPage({ project, onChange, reload, dataVersion = 0 }: Props) {
  const tab = useGaraTab();
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(project.videos[0]?.id ?? null);
  const [removing, setRemoving] = useState<Video | null>(null);
  // A video whose file is not at the saved path (moved, or a match imported from an archive): its new place.
  const [relinking, setRelinking] = useState<Video | null>(null);
  // Bumped when an import filled the rosters: the panel reads the players again.
  const [rosterKey, setRosterKey] = useState(0);
  const player = useRef<PlayerHandle>(null);

  const selected = project.videos.find((v) => v.id === selectedId) ?? project.videos[0] ?? null;

  useEffect(() => {
    if (!selectedId && project.videos[0]) setSelectedId(project.videos[0].id);
  }, [project.videos, selectedId]);

  const now = () => Math.round((player.current?.currentTime() ?? 0) * 1000) / 1000;
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    await reload();
  };

  // «Imposta qui» moves every minute of play and every ESPN event of the video: applied at once (the analyst is
  // on the frame and wants to go on), with the old and the new time in a notice and ten seconds to take it back.
  const setMark = (video: Video, field: "kickoff_offset" | "second_half", what: string) => {
    const before = video[field];
    const after = now();
    if (before != null && Math.abs(before - after) < 0.001) return;
    void run(() => api.updateVideo(project.id, video.id, { [field]: after }));
    const text = before == null
      ? `${what} impostato a ${formatTime(after, video.fps)}`
      : `${what} spostato da ${formatTime(before, video.fps)} a ${formatTime(after, video.fps)}`;
    notify(text, {
      ms: 10000,
      tone: before == null ? "ok" : "warn",
      action: { label: "Annulla", run: () => void run(() => api.updateVideo(project.id, video.id, { [field]: before })) },
    });
  };

  const addVideo = async (path: string) => {
    setPicking(false);
    setAdding(true);
    await run(async () => {
      const video = await api.addVideo(project.id, path, nextPart(project.videos));
      setSelectedId(video.id);
    });
    setAdding(false);
  };

  // A video dragged from the Finder onto the window of the Mac app: added to this match.
  const addRef = useRef(addVideo);
  addRef.current = addVideo;
  useEffect(() => onFileDrop((path) => {
    setGaraTab("video");
    void addRef.current(path);
  }), []);

  // Only the count: the missing kickoff is said once, on the panel where it is set (EM4).
  const counts: Record<string, string> = {
    video: project.videos.length ? String(project.videos.length) : "nessuno",
  };

  return (
    <div className="page gara-page">
      <div className="gara-tabs" role="tablist" aria-label="Sezioni della gara">
        {GARA_TABS.map((t) => (
          <button key={t.id} id={`gara-tab-${t.id}`} role="tab" aria-selected={tab === t.id} aria-controls="gara-panel" className={`part-tab${tab === t.id ? " active" : ""}`} onClick={() => setGaraTab(t.id)}>
            {t.label}
            {counts[t.id] && <span className="gara-tab-note tabular"> {counts[t.id]}</span>}
          </button>
        ))}
      </div>

      {tab === "video" && (
        <div className="gara" id="gara-panel" role="tabpanel" aria-labelledby="gara-tab-video">
          <div className="gara-side">
            <MatchInfo project={project} onSaved={onChange} />

            <section className="panel">
              <div className="panel-head">
                <h2>Video della partita</h2>
                <button className="btn primary sm" onClick={() => setPicking(true)} disabled={adding}>
                  {adding ? "Analisi del file…" : "Aggiungi video"}
                </button>
              </div>
              <div className="panel-body">
                {error && <div className="notice error">{error}</div>}
                {project.videos.length === 0 && (
                  <p className="muted gara-empty">
                    Collega il file della partita, anche diviso per tempi. Il video viene letto dal suo percorso, senza copie.
                  </p>
                )}
                <ul className="video-list">
                  {project.videos.map((v) => (
                    <li key={v.id}>
                      <VideoRow
                        video={v}
                        selected={selected?.id === v.id}
                        onSelect={() => setSelectedId(v.id)}
                        onPart={(part) => run(() => api.updateVideo(project.id, v.id, { part }))}
                        onRetry={() => run(() => api.retryProxy(project.id, v.id))}
                        onRemove={() => setRemoving(v)}
                        onRelink={() => setRelinking(v)}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          </div>

          <section className="gara-preview">
            <div className="gara-player">
              <VideoPlayer
                ref={player}
                src={selected?.ready ? api.streamUrl(project.id, selected) : null}
                fps={selected?.fps ?? 25}
                emptyMessage={
                  !selected
                    ? "Aggiungi un video per vederlo qui."
                    : selected.missing
                      ? "Il file non si trova più nel percorso salvato: usa «Ricollega…» nell'elenco dei video."
                      : "Il video è in preparazione: sarà riproducibile tra poco."
                }
              />
            </div>
            {selected?.ready && (
              <KickoffMark
                label={`Calcio d'inizio · ${PART_LABELS[selected.part]}`}
                value={selected.kickoff_offset}
                required
                fps={selected.fps}
                help="Porta il video al fischio d'inizio e premi «Imposta qui»: il minuto di gioco sarà calcolato da questo punto."
                onGo={(t) => player.current?.seek(t)}
                onSet={() => setMark(selected, "kickoff_offset", "Calcio d'inizio")}
              />
            )}
            {selected?.ready && selected.part === "ALTRO" && (
              <KickoffMark
                label="Inizio 2° tempo · partita intera"
                value={selected.second_half}
                fps={selected.fps}
                help="Se il video contiene tutta la partita, porta il video al fischio d'inizio del secondo tempo e premi «Imposta qui»: le squadre cambiano campo e l'analisi AI ne tiene conto."
                onGo={(t) => player.current?.seek(t)}
                onSet={() => setMark(selected, "second_half", "Inizio del 2° tempo")}
              />
            )}
          </section>
        </div>
      )}

      {tab === "rose" && (
        <div className="gara-rosters" id="gara-panel" role="tabpanel" aria-labelledby="gara-tab-rose">
          {(["home", "away"] as const).map((side) => (
            <RosterPanel
              key={`${side}-${rosterKey}-${dataVersion}`}
              project={project}
              side={side}
              finder={side === "home"}
              onChange={onChange}
              onImported={() => setRosterKey((k) => k + 1)}
            />
          ))}
        </div>
      )}

      {tab === "dati" && (
        <div className="gara-data" id="gara-panel" role="tabpanel" aria-labelledby="gara-tab-dati">
          <ExternalDataPanel
            project={project}
            onImported={async (summary) => {
              await reload();
              if (summary?.players) setRosterKey((k) => k + 1);
            }}
          />
        </div>
      )}

      {tab === "trama" && (
        <div id="gara-panel" role="tabpanel" aria-labelledby="gara-tab-trama">
          <TramaPanel project={project} />
        </div>
      )}

      {picking && <FileBrowser title="Scegli il video della partita" onPick={addVideo} onClose={() => setPicking(false)} />}
      {relinking && (
        <FileBrowser
          title={`Dov'è ora «${relinking.file_name}»?`}
          onPick={(path) => {
            const target = relinking;
            setRelinking(null);
            void run(async () => {
              const video = await api.relinkVideo(project.id, target.id, path);
              // Tags and montages are times on this video: another file of a different length would not match them.
              if (Math.abs(video.duration - target.duration) > 1)
                notify(`Il file scelto dura ${formatDuration(video.duration)}, quello di prima ${formatDuration(target.duration)}: controlla che sia lo stesso video, altrimenti i tag non combaciano.`);
              else notify(`Video ricollegato: ${video.file_name}.`);
            });
          }}
          onClose={() => setRelinking(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Togli il video dalla gara"
          message={
            <>
              Togliere <b>{removing.file_name}</b> dalla gara? Si eliminano anche tutti i tag fatti su questo video. Il
              file originale resta dov'è.
            </>
          }
          confirmLabel="Togli il video"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const target = removing;
            setRemoving(null);
            if (selectedId === target.id) setSelectedId(null);
            void run(() => api.deleteVideo(project.id, target.id));
          }}
        />
      )}
    </div>
  );
}

interface KickoffMarkProps {
  label: string;
  value: number | null;
  /** Without it minutes and match events cannot be placed: the one warning of the page when missing. */
  required?: boolean;
  fps: number;
  help: string;
  onGo: (t: number) => void;
  onSet: () => void;
}

/** A moment of the video set by the analyst (kickoff, second half), with "go" and "set here". */
function KickoffMark({ label, value, required, fps, help, onGo, onSet }: KickoffMarkProps) {
  return (
    <div className={`kickoff panel${required && value == null ? " missing" : ""}`}>
      <div>
        <div className="eyebrow">{label}</div>
        {value == null ? (
          <div className={`kickoff-unset${required ? " warn-icon" : " muted"}`}>Non impostato</div>
        ) : (
          <div className="kickoff-value mono">{formatTime(value, fps)}</div>
        )}
      </div>
      <p className="muted kickoff-help">{help}</p>
      <div className="kickoff-actions">
        {value != null && (
          <button className="btn sm" onClick={() => onGo(value)}>
            Vai
          </button>
        )}
        <button className="btn sm primary" onClick={onSet}>
          Imposta qui
        </button>
      </div>
    </div>
  );
}

function VideoRow({
  video,
  selected,
  onSelect,
  onPart,
  onRetry,
  onRemove,
  onRelink,
}: {
  video: Video;
  selected: boolean;
  onSelect: () => void;
  onPart: (part: Part) => void;
  onRetry: () => void;
  onRemove: () => void;
  onRelink: () => void;
}) {
  const details = [
    formatDuration(video.duration),
    resolutionLabel(video.width, video.height),
    video.fps ? `${String(video.fps).replace(".", ",")} fps` : "",
    video.video_codec.toUpperCase(),
    formatBytes(video.size_bytes),
  ].filter(Boolean);

  return (
    <div className={`video-row${selected ? " selected" : ""}`} onClick={onSelect}>
      <div className="video-row-top">
        <select
          id={`part-${video.id}`}
          className="select part-select"
          value={video.part}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onPart(e.target.value as Part)}
          aria-label="Parte di gara"
        >
          {PART_ORDER.map((p) => (
            <option key={p} value={p}>
              {PART_LABELS[p]}
            </option>
          ))}
        </select>
        <VideoStatus video={video} onRetry={onRetry} onRelink={onRelink} />
        <button
          className="btn ghost sm video-remove"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          Togli
        </button>
      </div>
      <div className="video-name" title={video.path}>
        {video.file_name}
      </div>
      <div className="video-details muted tabular">{details.join(" · ")}</div>
      {/* The selected video says it on its kickoff panel; another one without kickoff says it here, where it is chosen. */}
      {!selected && video.ready && video.kickoff_offset == null && <div className="video-kickoff warn-icon">Calcio d'inizio da impostare</div>}
      {(video.proxy_status === "running" || video.proxy_status === "pending") && (
        <div className="progress" aria-label="Preparazione">
          <i style={{ width: `${Math.round(video.proxy_progress * 100)}%` }} />
        </div>
      )}
      {video.proxy_status === "error" && <div className="video-error">{video.proxy_error}</div>}
    </div>
  );
}

function VideoStatus({ video, onRetry, onRelink }: { video: Video; onRetry: () => void; onRelink: () => void }) {
  if (video.missing && !video.ready)
    return (
      <span className="video-status">
        <span className="badge danger">File non trovato</span>
        <button
          className="btn ghost sm"
          title="Scegli dove si trova ora il file: tag, pre-analisi e montaggi restano"
          onClick={(e) => {
            e.stopPropagation();
            onRelink();
          }}
        >
          Ricollega…
        </button>
      </span>
    );
  if (video.proxy_status === "error")
    return (
      <span className="video-status">
        <span className="badge danger">Errore</span>
        <button
          className="btn ghost sm"
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
        >
          Riprova
        </button>
      </span>
    );
  if (video.proxy_status === "pending") return <span className="badge">In coda</span>;
  if (video.proxy_status === "running")
    return <span className="badge tabular">In preparazione {Math.round(video.proxy_progress * 100)}%</span>;
  return <span className="badge ok">Pronto</span>;
}

/** Match details, saved when a field loses focus. */
function MatchInfo({ project, onSaved }: { project: Project; onSaved: (p: Project) => void }) {
  const [form, setForm] = useState<ProjectInput>(project);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  useEffect(() => setForm(project), [project]);

  const save = async (patch: Partial<ProjectInput>) => {
    const changed = Object.entries(patch).some(([k, v]) => project[k as keyof ProjectInput] !== v);
    if (!changed) return;
    if ((patch.home_name ?? "x").trim() === "" || (patch.away_name ?? "x").trim() === "") {
      setForm(project);
      return;
    }
    setState("saving");
    try {
      onSaved(await api.updateProject(project.id, patch));
      setState("saved");
    } catch {
      setState("error");
    }
  };

  const text = (key: keyof ProjectInput, label: string, type = "text") => (
    <label className="field">
      <span>{label}</span>
      <input
        id={`mi-${key}`}
        className="input"
        type={type}
        value={form[key] ?? ""}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        onBlur={(e) => void save({ [key]: e.target.value })}
      />
    </label>
  );

  const color = (key: "home_color" | "away_color") => (
    <input
      id={`mi-${key}`}
      type="color"
      className="color-input"
      value={form[key]}
      onChange={(e) => {
        setForm((f) => ({ ...f, [key]: e.target.value }));
        void save({ [key]: e.target.value });
      }}
      aria-label="Colore maglia"
    />
  );

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Dati gara</h2>
        <span className="muted save-state" aria-live="polite">
          {state === "saving" && "Salvataggio…"}
          {state === "saved" && "Salvato"}
          {state === "error" && "Non salvato: riprova"}
        </span>
      </div>
      <div className="panel-body">
        <div className="team-row">
          {text("home_name", "Squadra di casa")}
          {color("home_color")}
        </div>
        <div className="team-row">
          {text("away_name", "Squadra ospite")}
          {color("away_color")}
        </div>
        <div className="two-col">
          {text("competition", "Competizione")}
          <DateField
            id="mi-match_date"
            label="Data"
            value={form.match_date ?? ""}
            onChange={(iso) => setForm((f) => ({ ...f, match_date: iso }))}
            onCommit={(iso) => void save({ match_date: iso })}
          />
        </div>
        {text("venue", "Stadio")}
      </div>
    </section>
  );
}
