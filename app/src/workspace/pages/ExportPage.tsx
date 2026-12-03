import { isConfirmed } from "../../analysis/tagging";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import type { ExportJob, Project, Sequence, TagEvent } from "../../api/types";
import { buildCodebook, type CodebookSettings } from "../../analysis/codebook";
import { binEntries } from "../../editor/Bin";
import { bannerInfos, clipFromEvent, itemLength, normalizeDoc, sequenceLengthOf, type BannerInfo, type Item } from "../../editor/model";
import { buildRequest, canvasRenderer, type OutputOptions } from "../../editor/plan";
import { groundView, type GroundView } from "../../editor/ground";
import { studioLook } from "../../editor/theme";
import { isVertical, outputSize } from "../../editor/crop";
import { openSequenceId, whenSaved } from "../../editor/useSequences";
import { FileBrowser } from "../../components/FileBrowser";
import { jobProgress, prepProgress, prepShare, prepText, PrepCancelled, rememberShare, renderCost, shareOf, STATUS_LABELS, stepText } from "../../editor/exportProgress";
import { formatDateTime, formatTime } from "../../lib/format";
import { refreshJobs as refreshAll } from "../../lib/jobs";
import { notify } from "../../lib/notify";
import "./ExportPage.css";

type Source = "sequence" | "clips" | "tags";

const RESOLUTIONS = { "1080": [1920, 1080], "720": [1280, 720] } as const;

export function ExportPage({ project }: { project: Project }) {
  const [sequences, setSequences] = useState<Sequence[]>([]);
  const [events, setEvents] = useState<TagEvent[]>([]);
  const [settings, setSettings] = useState<CodebookSettings>({});
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [source, setSource] = useState<Source>("sequence");
  const [sequenceId, setSequenceId] = useState("");
  const [tagCode, setTagCode] = useState("");
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [quality, setQuality] = useState<OutputOptions["quality"]>("alta");
  const [codec, setCodec] = useState<OutputOptions["codec"]>("h264");
  const [resolution, setResolution] = useState<keyof typeof RESOLUTIONS>("1080");
  const [audio, setAudio] = useState(true);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState("");
  // The graphics being drawn before the engine has the job: shown as the first row of the list, with its bar.
  const [prep, setPrep] = useState<{ name: string; done: number; total: number; share: number } | null>(null);
  const prepStopped = useRef(false);
  const [error, setError] = useState("");
  const team = project.analysis_team || "home";

  const refreshJobs = useCallback(() => api.listExports(project.id).then(setJobs).catch(() => undefined), [project.id]);

  useEffect(() => {
    let cancelled = false;
    // The Editor may still be saving the last change: read the sequences after it, and start from the one open there.
    whenSaved(project.id).then(() => api.listSequences(project.id)).then((list) => {
      if (cancelled) return;
      setSequences(list);
      const open = list.find((s) => s.id === openSequenceId(project.id)) ?? list[0];
      if (open) {
        setSequenceId(open.id);
        setName(open.name);
      }
    }).catch((e: Error) => !cancelled && setError(e.message));
    api.listEvents(project.id).then((list) => setEvents(list.filter(isConfirmed))).catch(() => undefined);
    api.getCodebook().then((s) => setSettings(s as CodebookSettings)).catch(() => undefined);
    api.exportFolder(project.id).then((r) => setFolder(r.folder)).catch(() => undefined);
    void refreshJobs();
    return () => {
      cancelled = true;
    };
  }, [project.id, refreshJobs]);

  const running = jobs.some((j) => j.status === "pending" || j.status === "running");
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => void refreshJobs(), 1000);
    return () => window.clearInterval(id);
  }, [running, refreshJobs]);

  const book = useMemo(() => buildCodebook(settings), [settings]);
  const entries = useMemo(() => binEntries(events, project.videos.filter((v) => v.ready), team, book), [events, project.videos, team, book]);
  const codes = useMemo(() => {
    const seen = new Map<string, string>();
    for (const e of entries) if (!seen.has(e.rowKey)) seen.set(e.rowKey, e.rowName);
    return [...seen].sort((a, b) => a[1].localeCompare(b[1], "it"));
  }, [entries]);

  const sequence = sequences.find((s) => s.id === sequenceId);
  const items: Item[] = useMemo(() => {
    if (source === "tags") {
      return entries.filter((e) => (!tagCode || e.rowKey === tagCode) && (!onlyFlagged || e.flagged)).map((e) => clipFromEvent(e.ev, e.label));
    }
    return sequence ? normalizeDoc(sequence.doc).items : [];
  }, [source, entries, tagCode, onlyFlagged, sequence]);

  // Vertical and square (F6) come from the montage; the clips straight from the tags are 16:9.
  const format = source !== "tags" && sequence ? normalizeDoc(sequence.doc).format : undefined;
  const sizeText = (h: number) => (isVertical(format) ? `${outputSize(format, h).width}×${outputSize(format, h).height}` : `${h}p`);

  const length = source === "sequence" ? sequenceLengthOf(items) : items.reduce((t, it) => t + itemLength(it), 0);
  const graphicsCount = items.reduce((n, it) => n + it.graphics.length, 0);

  /** Prepares the graphics now; the engine renders at once, or — `queued` — when the night queue gets to it (F7). */
  const start = async (queued = false) => {
    setError("");
    // The light preset is meant for WhatsApp or email: 720p whatever else is chosen.
    const [width, height] = quality === "leggera" ? RESOLUTIONS["720"] : RESOLUTIONS[resolution];
    const output: OutputOptions = { width, height, fps: 25, codec, quality, audio };
    const mode = source === "sequence" ? "sequence" : "clips";
    const label = source === "tags" ? `Clip ${codes.find(([k]) => k === tagCode)?.[1] ?? "dai tag"}` : name.trim() || sequence?.name || "Montaggio";
    prepStopped.current = false;
    try {
      setBusy("Controllo la cartella…");
      // Before anything is drawn: a folder that is not there or cannot be written is said now, not after the graphics.
      await api.checkExportFolder(project.id, folder);
      setBusy(prepText(0, 0));
      setPrep({ name: label, done: 0, total: 0, share: 0 });
      const cost = renderCost(items);
      // The same view of the pitch as in the editor, for what lies on the ground.
      const views = new Map<string, GroundView>();
      await Promise.all(items.map(async (it) => {
        if (it.kind === "card" || !it.graphics.some((g) => g.ground !== undefined)) return;
        const [a, b] = it.kind === "clip" ? [it.src_in, it.src_out] : [it.at, it.at];
        const res = await api.groundPlane(project.id, it.video_id, a, b);
        if (res.available) views.set(it.id, groundView(res.samples));
      }));
      const viewOf = (it: Item) => views.get(it.id) ?? null;
      // Clips made directly from the tags belong to no sequence, so they have no banner.
      const look = studioLook(sequence ? normalizeDoc(sequence.doc).theme : undefined, project);
      const banners = source !== "tags" && sequence ? bannerInfos(normalizeDoc(sequence.doc), look) : new Map<string, BannerInfo>();
      const bannerOf = (it: Item) => banners.get(it.id) ?? null;
      const { batch } = await api.createLayerBatch(project.id);
      const request = await buildRequest(
        items, { name: label, mode, folder, output, format }, canvasRenderer(width, height, viewOf, bannerOf, look, format),
        (done, total) => {
          if (prepStopped.current) throw new PrepCancelled();
          setBusy(prepText(done, total));
          setPrep({ name: label, done, total, share: prepShare(total, cost) });
        },
        (file, png) => api.putLayer(project.id, batch, file, png as Blob),
        viewOf,
        bannerOf,
      );
      if (prepStopped.current) throw new PrepCancelled();
      setBusy("Avvio l'export…");
      const layers = request.items.reduce((n, it) => n + it.overlays.length + it.under.length + (it.post?.length ?? 0), 0);
      const job = await api.createExport(project.id, { ...request, layers: batch, queue: queued });
      rememberShare(job.id, prepShare(layers, cost));
      if (queued) notify(`«${label}» è nella coda delle gare: parte quando la avvii da Gare › Coda.`);
      await refreshJobs();
      void refreshAll(project.id);
    } catch (e) {
      if (e instanceof PrepCancelled) notify("Export annullato: non è stato scritto nessun file", { subtle: true });
      else setError((e as Error).message);
    } finally {
      setBusy("");
      setPrep(null);
    }
  };

  const cancel = async (job: ExportJob) => {
    try {
      await api.cancelExport(project.id, job.id);
    } catch (e) {
      // Finished in the meantime: the list says how.
      setError((e as Error).message);
    }
    await refreshJobs();
    void refreshAll(project.id);
  };

  return (
    <div className="page export">
      <section className="panel">
        <div className="panel-head"><h2>Cosa esportare</h2></div>
        <div className="panel-body">
          <label className="export-option">
            <input type="radio" name="src" checked={source === "sequence"} onChange={() => setSource("sequence")} />
            <span><b>Montaggio completo</b><span className="muted">Un unico video con tagli, dissolvenze e grafiche.</span></span>
          </label>
          <label className="export-option">
            <input type="radio" name="src" checked={source === "clips"} onChange={() => setSource("clips")} />
            <span><b>Una clip per elemento del montaggio</b><span className="muted">Un file per ogni clip, con le sue grafiche.</span></span>
          </label>
          <label className="export-option">
            <input type="radio" name="src" checked={source === "tags"} onChange={() => setSource("tags")} />
            <span><b>Clip dai tag</b><span className="muted">Un file per ogni tag, senza grafiche: utile per archiviare un codice intero.</span></span>
          </label>

          {source !== "tags" ? (
            <label className="field">
              <span>Montaggio</span>
              <select id="ex-seq" className="select" value={sequenceId} onChange={(e) => {
                setSequenceId(e.target.value);
                setName(sequences.find((s) => s.id === e.target.value)?.name ?? "");
              }}>
                {sequences.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          ) : (
            <div className="two-col">
              <label className="field">
                <span>Codice</span>
                <select id="ex-code" className="select" value={tagCode} onChange={(e) => setTagCode(e.target.value)}>
                  <option value="">Tutti i tag</option>
                  {codes.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                </select>
              </label>
              <label className="ei-check export-flag">
                <input id="ex-flag" type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} />
                Solo segnalati
              </label>
            </div>
          )}
          <p className="muted export-summary tabular">
            {items.length === 0
              ? source === "tags" ? "Nessun tag con questi filtri." : "Il montaggio è vuoto: aggiungi clip nell'Editor."
              : `${items.length} ${items.length === 1 ? "elemento" : "elementi"} · ${formatTime(length)}${graphicsCount ? ` · ${graphicsCount} grafiche` : ""}`}
          </p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Formato e destinazione</h2></div>
        <div className="panel-body">
          {source === "sequence" && (
            <label className="field">
              <span>Nome del file</span>
              <input id="ex-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <div className="two-col">
            <label className="field">
              <span>Qualità</span>
              <select id="ex-q" className="select" value={quality} onChange={(e) => setQuality(e.target.value as OutputOptions["quality"])}>
                <option value="alta">Alta (per proiettare)</option>
                <option value="media">Media (file più leggeri)</option>
                <option value="leggera">{`Leggera (WhatsApp, ${sizeText(720)})`}</option>
              </select>
            </label>
            <label className="field">
              <span>Risoluzione{isVertical(format) ? ` (${format})` : ""}</span>
              <select id="ex-res" className="select" disabled={quality === "leggera"} value={quality === "leggera" ? "720" : resolution} onChange={(e) => setResolution(e.target.value as keyof typeof RESOLUTIONS)}>
                <option value="1080">{sizeText(1080)}</option>
                <option value="720">{sizeText(720)}</option>
              </select>
            </label>
          </div>
          <div className="two-col">
            <label className="field">
              <span>Formato</span>
              <select id="ex-codec" className="select" value={codec} onChange={(e) => setCodec(e.target.value as OutputOptions["codec"])}>
                <option value="h264">MP4 H.264 (si apre ovunque)</option>
                <option value="hevc">MP4 HEVC (metà dello spazio)</option>
              </select>
            </label>
            <label className="ei-check export-flag">
              <input id="ex-audio" type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
              Audio originale
            </label>
          </div>
          <div className="field">
            <span>Cartella</span>
            <div className="export-folder">
              <input id="ex-folder" className="input mono" value={folder} onChange={(e) => setFolder(e.target.value)} />
              <button className="btn" onClick={() => setPicking(true)}>Scegli…</button>
            </div>
          </div>
          {error && <div className="notice error">{error}</div>}
          <div className="export-go-row">
            <button className="btn primary export-go" disabled={!items.length || !!busy || !folder} onClick={() => void start()}>
              {busy || "Esporta"}
            </button>
            <button
              className="btn ghost bordered"
              disabled={!items.length || !!busy || !folder}
              onClick={() => void start(true)}
              title="Prepara le grafiche adesso e lascia il lavoro lungo alla coda delle gare (Gare › Coda), per esempio di notte"
            >
              Metti in coda
            </button>
          </div>
        </div>
      </section>

      <section className="panel export-queue">
        <div className="panel-head"><h2>Export fatti</h2></div>
        <div className="panel-body">
          {jobs.length === 0 && !prep && <p className="muted">Gli export avviati compaiono qui, con l'avanzamento.</p>}
          <ul className="jobs">
            {prep && (
              <li className="job" id="job-prep">
                <div className="job-top">
                  <b className="job-name">{prep.name}</b>
                  <span className="badge tabular">{Math.round(prepProgress(prep.done, prep.total, prep.share) * 100)}%</span>
                </div>
                <div className="progress"><i style={{ width: `${prepProgress(prep.done, prep.total, prep.share) * 100}%` }} /></div>
                <div className="job-actions">
                  <span className="job-step tabular" role="status">{prepText(prep.done, prep.total)}</span>
                  <button className="btn sm" onClick={() => { prepStopped.current = true; }}>Annulla</button>
                </div>
              </li>
            )}
            {jobs.map((j) => {
              const going = j.status === "running" || j.status === "pending";
              const waiting = j.status === "queued";
              const share = jobProgress(j, shareOf(j.id));
              return (
              <li key={j.id} className={`job ${j.status}`}>
                <div className="job-top">
                  <b className="job-name" title={j.name}>{j.name}</b>
                  <JobStatus job={j} percent={Math.round(share * 100)} />
                </div>
                {going && <div className="progress"><i style={{ width: `${share * 100}%` }} /></div>}
                {going && (
                  <div className="job-actions">
                    <span className="job-step tabular" role="status">{stepText(j)}</span>
                    <button className="btn sm job-cancel" onClick={() => void cancel(j)} title="Ferma l'export: nella cartella non resta nessun file">Annulla</button>
                  </div>
                )}
                {waiting && (
                  <div className="job-actions">
                    <span className="job-step" role="status">{stepText(j)}</span>
                    <button className="btn sm job-cancel" onClick={() => void cancel(j)} title="Toglie l'export dalla coda delle gare">Annulla</button>
                  </div>
                )}
                {j.status === "error" && <div className="job-error">{j.error}</div>}
                {j.status === "cancelled" && <div className="muted job-note">{stepText(j)}</div>}
                {j.status === "done" && (
                  <div className="job-files">
                    {j.outputs.slice(0, 4).map((path, i) => (
                      <a key={path} className="job-file mono" href={api.exportFileUrl(project.id, j.id, i)} download title="Scarica">
                        {path.split("/").pop()}
                      </a>
                    ))}
                    {j.outputs.length > 4 && <span className="muted">e altri {j.outputs.length - 4} file</span>}
                  </div>
                )}
                <div className="job-actions muted">
                  <span className="job-date tabular" title={j.folder}>{formatDateTime(j.created_at)} · {j.mode === "sequence" ? "video unico" : j.outputs.length ? `${j.outputs.length} file` : "un file per clip"}</span>
                  {j.status === "done" && (
                    <button className="btn ghost sm" title={j.folder}
                      onClick={() => api.revealExport(project.id, j.id).catch((e: Error) => notify(e.message, { tone: "warn", ms: 12000 }))}>
                      Mostra nel Finder
                    </button>
                  )}
                  {!going && !waiting && (
                    <button className="btn ghost sm" onClick={async () => { await api.deleteExport(project.id, j.id); void refreshJobs(); }} title="Toglie dall'elenco; i file restano">
                      Togli
                    </button>
                  )}
                </div>
              </li>
              );
            })}
          </ul>
          <p className="muted hint">I dati dei tag (CSV, XML Sportscode) si esportano dalla pagina Analisi.</p>
        </div>
      </section>

      {picking && (
        <FileBrowser
          title="Cartella di destinazione"
          mode="folder"
          initialPath={folder || undefined}
          onPick={(path) => {
            setFolder(path);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}

function JobStatus({ job, percent }: { job: ExportJob; percent: number }) {
  if (job.status === "done") return <span className="badge ok">{STATUS_LABELS.done}</span>;
  if (job.status === "error") return <span className="badge danger">{STATUS_LABELS.error}</span>;
  if (job.status === "cancelled") return <span className="badge">{STATUS_LABELS.cancelled}</span>;
  if (job.status === "pending") return <span className="badge">{STATUS_LABELS.pending}</span>;
  if (job.status === "queued") return <span className="badge">{STATUS_LABELS.queued}</span>;
  return <span className="badge tabular">{percent}%</span>;
}
