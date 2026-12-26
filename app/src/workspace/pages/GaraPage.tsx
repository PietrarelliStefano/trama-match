import { Circle, CircleCheck, CircleDot, CircleHelp, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { PART_LABELS, type Part, type Project, type ProjectInput, type Video } from "../../api/types";
import { DateField } from "../../components/DateField";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { FileBrowser } from "../../components/FileBrowser";
import { VideoPlayer, type PlayerHandle } from "../../components/VideoPlayer";
import { formatBytes, formatDuration, formatTime, resolutionLabel } from "../../lib/format";
import { onFileDrop } from "../../lib/commands";
import { notify } from "../../lib/notify";
import { relinkedMessage } from "../../screens/transferMessages";
import "./GaraPage.css";
import { ExternalDataPanel } from "./ExternalDataPanel";
import { GARA_TABS, setGaraTab, takeGaraRequest, useGaraTab } from "./garaTabs";
import { isReady, prepareItems, primaryItem, summaryParts, type PrepareAction, type PrepareExtras, type PrepareItem, type Rosters } from "./prepareList";
import type { GaraTab } from "../../screens/workStatus";
import { TramaPanel } from "./TramaPanel";
import { RosterPanel } from "./RosterPanel";
import { Select } from "../../components/Select";
import { ProfileSelect } from "../../ai/ProfileSelect";
import { profileLine, readRulesSettings, type RulesSettings } from "../../ai/ruleProfiles";
import { navigate } from "../../lib/router";
import { requestAnalisiView } from "./analisiView";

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
  // «Trova il file…» (F8): the video whose file moved.
  const [finding, setFinding] = useState<Video | null>(null);
  // Bumped when an import filled the rosters: the panel reads the players again.
  const [rosterKey, setRosterKey] = useState(0);
  // A2: players per side and the optional data, for the list; «Modifica» reopens the list of a ready match.
  const [rosters, setRosters] = useState<Rosters>(null);
  const [extras, setExtras] = useState<PrepareExtras>({ imports: [], trama: null });
  const [editing, setEditing] = useState(false);
  // A4: the rules profiles, to say which one the match uses.
  const [ruleSettings, setRuleSettings] = useState<RulesSettings | null>(null);
  const [helping, setHelping] = useState(false);
  const player = useRef<PlayerHandle>(null);

  const selected = project.videos.find((v) => v.id === selectedId) ?? project.videos[0] ?? null;
  const prepExtras: PrepareExtras = { ...extras, rules: ruleSettings ? profileLine(ruleSettings, project) : null };
  const items = prepareItems(project, rosters, prepExtras, selected?.ready ? selected.id : null);
  const ready = isReady(items);
  const primary = primaryItem(items);
  const showList = !ready || editing;

  useEffect(() => {
    if (!selectedId && project.videos[0]) setSelectedId(project.videos[0].id);
  }, [project.videos, selectedId]);

  // A match still to prepare opens on its video (both blocking items live there), unless a panel was asked for.
  useEffect(() => {
    if (!takeGaraRequest() && !isReady(prepareItems(project, null, extras))) setGaraTab("video");
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Players per side: read again when a panel changes, an import ends or the ESPN match changes.
  useEffect(() => {
    let alive = true;
    api.listPlayers(project.id)
      .then((players) => alive && setRosters({
        home: players.filter((p) => p.team === "home").length,
        away: players.filter((p) => p.team === "away").length,
      }))
      .catch(() => undefined);
    return () => void (alive = false);
  }, [project.id, project.espn_event, rosterKey, dataVersion, tab]);

  useEffect(() => {
    let alive = true;
    api.getRuleProfiles().then((r) => alive && setRuleSettings(readRulesSettings(r))).catch(() => undefined);
    return () => void (alive = false);
  }, [tab]);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      api.externalJobs(project.id).catch(() => []),
      api.tramaStatus().then((s) => s.linked).catch(() => null),
    ]).then(([jobs, trama]) => {
      if (!alive) return;
      const imports = [...new Set(jobs.filter((j) => j.status === "done").map((j) => j.label || "importazione"))];
      setExtras({ imports, trama });
    });
    return () => void (alive = false);
  }, [project.id, dataVersion]);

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
  const MARK_NAMES = { kickoff_offset: "Calcio d'inizio", second_half: "Inizio del 2° tempo" } as const;

  const addVideo = async (path: string) => {
    setPicking(false);
    setAdding(true);
    await run(async () => {
      const video = await api.addVideo(project.id, path, nextPart(project.videos));
      setSelectedId(video.id);
    });
    setAdding(false);
  };

  const findVideo = async (video: Video, path: string) => {
    setFinding(null);
    await run(async () => {
      const result = await api.relinkVideo(project.id, video.id, path);
      notify(relinkedMessage(result.relinked.length), { tone: "ok", subtle: result.relinked.length === 1 });
    });
  };

  const act = (action: PrepareAction) => {
    const video = project.videos.find((v) => v.id === action.videoId);
    if (action.kind === "add-video") setPicking(true);
    else if (action.kind === "find-match") setGaraTab("rose");
    else if (!video) return;
    else if (action.kind === "find-video") setFinding(video);
    else if (action.kind === "retry-video") void run(() => api.retryProxy(project.id, video.id));
    else if (action.kind === "open-video") {
      setSelectedId(video.id);
      setGaraTab("video");
    } else if (action.kind === "set-kickoff" && action.field) setMark(video, action.field, MARK_NAMES[action.field]);
    if (action.kind !== "find-match" && action.kind !== "add-video") setGaraTab("video");
  };

  // A video dragged from the Finder onto the window of the Mac app: added to this match.
  const addRef = useRef(addVideo);
  addRef.current = addVideo;
  useEffect(() => onFileDrop((path) => {
    setGaraTab("video");
    void addRef.current(path);
  }), []);

  const summary = summaryParts(project, rosters, extras);

  return (
    <div className="page gara-page prep">
      <aside className="prep-side">
        {showList ? (
          <PrepareList
            items={items}
            primary={primary}
            tab={tab}
            onOpen={(item) => setGaraTab(item.tab)}
            onAction={act}
            onClose={ready ? () => setEditing(false) : undefined}
          />
        ) : (
          <section className="panel prep-summary" aria-label="Preparazione della gara">
            <div className="prep-summary-top">
              <span className="badge ok">Pronta</span>
              <button className="btn ghost sm" onClick={() => setEditing(true)}>Modifica</button>
            </div>
            <p className="prep-summary-text tabular">{summary.text}</p>
            {summary.warn && <p className="prep-summary-warn warn-icon">{summary.warn}</p>}
            <nav className="prep-links" aria-label="Sezioni della gara">
              {GARA_TABS.map((t) => (
                <button key={t.id} className={`btn ghost sm${tab === t.id ? " on" : ""}`} aria-pressed={tab === t.id} onClick={() => setGaraTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </nav>
          </section>
        )}
      </aside>

      <div className="prep-main" id="gara-panel">
        {tab === "video" && (
          <div className="prep-video">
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
                        ? "Il file non si trova più nel percorso salvato: usa «Trova il file…» nell'elenco dei video."
                        : "Il video è in preparazione: sarà riproducibile tra poco."
                  }
                />
              </div>
              {selected?.ready && (
                <div className="panel kick-marks">
                  <KickoffMark
                    label={`Calcio d'inizio · ${PART_LABELS[selected.part]}`}
                    value={selected.kickoff_offset}
                    required
                    fps={selected.fps}
                    onGo={(t) => player.current?.seek(t)}
                    onSet={() => setMark(selected, "kickoff_offset", MARK_NAMES.kickoff_offset)}
                    onHelp={() => setHelping(true)}
                  />
                  {selected.part === "ALTRO" && (
                    <KickoffMark
                      label="Inizio 2° tempo · partita intera"
                      value={selected.second_half}
                      required
                      fps={selected.fps}
                      onGo={(t) => player.current?.seek(t)}
                      onSet={() => setMark(selected, "second_half", MARK_NAMES.second_half)}
                    />
                  )}
                </div>
              )}
            </section>

            <section className="panel prep-videos">
              <div className="panel-head">
                <h2>Video della partita</h2>
                <button className="btn sm" onClick={() => setPicking(true)} disabled={adding}>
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
                        onFind={() => setFinding(v)}
                        onRemove={() => setRemoving(v)}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          </div>
        )}

        {tab === "rose" && (
          <div className="prep-match">
            <MatchInfo project={project} onSaved={onChange} part="match" />
            <div className="gara-rosters">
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
          </div>
        )}

        {tab === "aspetto" && (
          <div className="prep-look">
            <MatchInfo project={project} onSaved={onChange} part="look" />
          </div>
        )}

        {tab === "regole" && (
          <section className="prep-rules" aria-label="Regole dell'AI">
            <h3 className="prep-rules-title">Regole dell'AI</h3>
            <p className="muted">Il profilo delle regole con cui l'AI propone i tag su questa gara: altezze, zone e durate. I profili di partenza nascono con gli stessi valori del profilo di base; si tarano nella finestra Regole.</p>
            {ruleSettings ? (
              <div className="prep-rules-row">
                <ProfileSelect id="prep-profile" settings={ruleSettings} match={project} onChange={async (profile) => onChange(await api.updateProject(project.id, { rules_profile: profile }))} />
                <button className="btn ghost bordered sm" onClick={() => {
                  requestAnalisiView("rules");
                  navigate({ screen: "project", projectId: project.id, page: "analisi" });
                }} title="Apre Analisi con la finestra Regole: valori del profilo o di questa gara">Apri le regole…</button>
              </div>
            ) : (
              <p className="muted">Lettura dei profili…</p>
            )}
          </section>
        )}

        {(tab === "dati" || tab === "trama") && (
          <div className="prep-extra">
            <div className="gara-tabs" role="tablist" aria-label="Facoltativi">
              {(["dati", "trama"] as const).map((id) => (
                <button key={id} role="tab" aria-selected={tab === id} className={`part-tab${tab === id ? " active" : ""}`} onClick={() => setGaraTab(id)}>
                  {id === "dati" ? "Dati esterni e Sportscode" : "Trama"}
                </button>
              ))}
            </div>
            {tab === "dati" ? (
              <div className="gara-data">
                <ExternalDataPanel
                  project={project}
                  onImported={async (summary) => {
                    await reload();
                    if (summary?.players) setRosterKey((k) => k + 1);
                  }}
                />
              </div>
            ) : (
              <TramaPanel project={project} />
            )}
          </div>
        )}
      </div>

      {helping && (
        <Dialog title="Calcio d'inizio e 2° tempo" onClose={() => setHelping(false)}>
          <ul className="prep-help">
            <li>Porta il video al fischio d'inizio e premi «Imposta qui»: il minuto di gioco sarà calcolato da questo punto, e gli eventi della partita (gol, cartellini, cambi) si mettono sul video.</li>
            <li>Se il video contiene tutta la partita, fai lo stesso al fischio d'inizio del secondo tempo: le squadre cambiano campo e l'analisi AI ne tiene conto.</li>
            <li>Con la partita divisa in più video, imposta il calcio d'inizio su ognuno: si sceglie il video nell'elenco a destra.</li>
            <li>Dopo «Imposta qui» l'avviso in basso permette di tornare al valore di prima.</li>
          </ul>
        </Dialog>
      )}
      {picking && <FileBrowser title="Scegli il video della partita" onPick={addVideo} onClose={() => setPicking(false)} />}
      {finding && (
        <FileBrowser
          title={`Dov'è «${finding.file_name}»?`}
          onPick={(path) => void findVideo(finding, path)}
          onClose={() => setFinding(null)}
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

const STATE_LABELS: Record<PrepareItem["state"], string> = { done: "Fatto", todo: "Da fare", running: "In corso", warn: "Da completare", info: "" };
const STATE_ICONS = { done: CircleCheck, todo: Circle, running: LoaderCircle, warn: TriangleAlert, info: CircleDot } as const;

/** The preparation list (A2): one row per item, the amber button only on the first blocking item not done. */
function PrepareList({ items, primary, tab, onOpen, onAction, onClose }: {
  items: PrepareItem[];
  primary: PrepareItem | null;
  tab: GaraTab;
  onOpen: (item: PrepareItem) => void;
  onAction: (action: PrepareAction) => void;
  onClose?: () => void;
}) {
  return (
    <section className="panel prep-list" aria-label="Preparazione della gara">
      <div className="panel-head">
        <h2>Preparazione</h2>
        {onClose ? <button className="btn ghost sm" onClick={onClose}>Fatto</button> : <span className="muted tabular">{items.filter((i) => i.blocking && i.state === "done").length} di {items.filter((i) => i.blocking).length}</span>}
      </div>
      <ol className="prep-items">
        {items.map((item) => {
          const open = tab === item.tab || (item.id === "extra" && tab === "trama");
          return (
            <li key={item.id} className={`prep-item ${item.state}${open ? " open" : ""}`}>
              <button className="prep-item-main" onClick={() => onOpen(item)} aria-current={open ? "true" : undefined}>
                <span className={`prep-mark ${item.state}`} role={STATE_LABELS[item.state] ? "img" : undefined} aria-label={STATE_LABELS[item.state] || undefined} aria-hidden={STATE_LABELS[item.state] ? undefined : true}>
                  <Icon icon={STATE_ICONS[item.state]} />
                </span>
                <span className="prep-item-text">
                  <span className="prep-item-title">
                    {item.title}
                    {!item.blocking && item.id !== "match" && <span className="muted prep-optional"> · informativa</span>}
                  </span>
                  <span className={`prep-item-line${item.state === "warn" ? " warn-icon" : ""}`}>{item.line}</span>
                </span>
              </button>
              {item.action && (
                <button className={`btn sm prep-item-action${primary?.id === item.id ? " primary" : ""}`} onClick={() => onAction(item.action!)}>
                  {item.action.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

interface KickoffMarkProps {
  label: string;
  value: number | null;
  /** Without it minutes and match events cannot be placed: a warning when missing. */
  required?: boolean;
  fps: number;
  onGo: (t: number) => void;
  onSet: () => void;
  /** The «?» with the explanation (A2: the long text left the page). */
  onHelp?: () => void;
}

/** A moment of the video set by the analyst (kickoff, second half), as one row: value, "go" and "set here". */
function KickoffMark({ label, value, required, fps, onGo, onSet, onHelp }: KickoffMarkProps) {
  return (
    <div className={`kick-row${required && value == null ? " missing" : ""}`}>
      <span className="eyebrow kick-label">{label}</span>
      {onHelp && (
        <button className="btn ghost sm icon" onClick={onHelp} title="Come si imposta" aria-label="Come si imposta il calcio d'inizio">
          <Icon icon={CircleHelp} />
        </button>
      )}
      {value == null ? (
        <span className={`kickoff-unset${required ? " warn-icon" : " muted"}`}>Non impostato</span>
      ) : (
        <span className="kickoff-value mono">{formatTime(value, fps)}</span>
      )}
      <span className="kick-actions">
        {value != null && <button className="btn sm" onClick={() => onGo(value)}>Vai</button>}
        <button className="btn sm" onClick={onSet}>Imposta qui</button>
      </span>
    </div>
  );
}

function VideoRow({
  video,
  selected,
  onSelect,
  onPart,
  onRetry,
  onFind,
  onRemove,
}: {
  video: Video;
  selected: boolean;
  onSelect: () => void;
  onPart: (part: Part) => void;
  onRetry: () => void;
  onFind: () => void;
  onRemove: () => void;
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
        <Select
          id={`part-${video.id}`}
          className="select part-select"
          value={video.part}
          onClick={(e) => e.stopPropagation()}
          onChange={(value) => onPart(value as Part)}
          aria-label="Parte di gara"
        >
          {PART_ORDER.map((p) => (
            <option key={p} value={p}>
              {PART_LABELS[p]}
            </option>
          ))}
        </Select>
        <VideoStatus video={video} onRetry={onRetry} />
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
      {video.missing && (
        <div className="video-find">
          <button
            className="btn sm"
            title="Il video è stato spostato o la gara viene da un altro computer: sceglilo dove si trova ora (tag e pre-analisi restano)"
            onClick={(e) => {
              e.stopPropagation();
              onFind();
            }}
          >
            Trova il file…
          </button>
          <span className="muted">Tag e pre-analisi restano agganciati.</span>
        </div>
      )}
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

function VideoStatus({ video, onRetry }: { video: Video; onRetry: () => void }) {
  if (video.missing && !video.ready) return <span className="badge danger">File non trovato</span>;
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

/** Match details, saved when a field loses focus: names, competition, date and venue («match»), or colours and logos («look»). */
function MatchInfo({ project, onSaved, part }: { project: Project; onSaved: (p: Project) => void; part: "match" | "look" }) {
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

  const saveState = (
    <span className="muted save-state" aria-live="polite">
      {state === "saving" && "Salvataggio…"}
      {state === "saved" && "Salvato"}
      {state === "error" && "Non salvato: riprova"}
    </span>
  );

  if (part === "look") {
    const logo = (name?: string) => name
      ? <img className="prep-logo" src={api.logoUrl(name)} alt="" />
      : <span className="prep-logo none muted" title="I loghi arrivano con la partita ESPN">—</span>;
    return (
      <section className="panel">
        <div className="panel-head">
          <h2>Loghi e colori</h2>
          {saveState}
        </div>
        <div className="panel-body prep-look-body">
          <div className="prep-team">{logo(project.home_logo)}<b>{project.home_name}</b>{color("home_color")}</div>
          <div className="prep-team">{logo(project.away_logo)}<b>{project.away_name}</b>{color("away_color")}</div>
          <p className="muted prep-note">
            I colori servono alla pre-analisi, alle mappe e ai cartelli del montaggio. I loghi arrivano con la partita ESPN
            (Rose › «Cerca la partita»).
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Dati gara</h2>
        {saveState}
      </div>
      <div className="panel-body prep-match-body">
        {text("home_name", "Squadra di casa")}
        {text("away_name", "Squadra ospite")}
        {text("competition", "Competizione")}
        <DateField
          id="mi-match_date"
          label="Data"
          value={form.match_date ?? ""}
          onChange={(iso) => setForm((f) => ({ ...f, match_date: iso }))}
          onCommit={(iso) => void save({ match_date: iso })}
        />
        {text("venue", "Stadio")}
      </div>
    </section>
  );
}
