import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../api/client";
import type { ExternalImport, ExternalJob, ExternalProvider, ExternalSummary, Project } from "../../api/types";
import { FileBrowser } from "../../components/FileBrowser";
import { SportscodeImport } from "./SportscodeImport";
import { Select } from "../../components/Select";

interface Props {
  project: Project;
  /** After an import: the project (roster, analysis, tags) changed. */
  onImported: (summary: ExternalSummary | null) => Promise<void>;
}

const STEPS: Record<string, string> = {
  download: "Scarico i dati aperti",
  read: "Leggo i dati",
  video: "Preparo il video segnaposto",
  write: "Scrivo le posizioni",
  save: "Salvo rose e tag",
};
const POLL_MS = 700;

export function jobActive(job: ExternalJob | null | undefined): boolean {
  return !!job && (job.status === "pending" || job.status === "running");
}

/** What a finished import brought in, in a sentence. */
export function summaryText(job: ExternalJob): string {
  const s = job.summary;
  if (!s) return "";
  const parts = [
    s.samples ? `${String(s.samples).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} posizioni su ${s.videos} video` : "",
    `${s.tags} tag`,
    s.players ? `${s.players} giocatori in rosa` : "",
  ].filter(Boolean);
  return `Importati da ${s.source}: ${parts.join(", ")}.`;
}

/**
 * The import jobs of the project: the latest one, polled while it runs. `onFinished` is called once when a job
 * seen running ends well (the project changed).
 */
function useImportJob(projectId: string, onFinished: (summary: ExternalSummary | null) => Promise<void>) {
  const [job, setJob] = useState<ExternalJob | null>(null);
  // Jobs seen pending or running here: only their outcome is shown (an old result is not news).
  const watched = useRef(new Set<string>());
  const finished = useRef(onFinished);
  finished.current = onFinished;

  const last = useRef<ExternalJob | null>(null);

  const refresh = useCallback(async () => {
    const latest = (await api.externalJobs(projectId))[0] ?? null;
    if (latest && jobActive(latest)) watched.current.add(latest.id);
    const prev = last.current;
    last.current = latest;
    setJob(latest);
    if (latest && prev && prev.id === latest.id && jobActive(prev) && latest.status === "done") void finished.current(latest.summary);
    return latest;
  }, [projectId]);

  const active = jobActive(job);
  useEffect(() => {
    let stop = false;
    let timer = 0;
    const tick = async () => {
      try {
        const latest = await refresh();
        if (!stop && jobActive(latest)) timer = window.setTimeout(tick, POLL_MS);
      } catch {
        if (!stop) timer = window.setTimeout(tick, POLL_MS * 4);
      }
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
    // A new job (started here) restarts the polling.
  }, [refresh, active]);

  const started = (j: ExternalJob) => {
    watched.current.add(j.id);
    if (!last.current || last.current.id !== j.id || jobActive(j)) last.current = j;
    setJob(j);
  };
  const shown = job && watched.current.has(job.id) ? job : null;
  return { job: shown, started };
}

/** Tracking and event data from an outside provider, placed on the videos by the kickoff marks. */
export function ExternalDataPanel({ project, onImported }: Props) {
  const [providers, setProviders] = useState<ExternalProvider[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ExternalImport>({ provider: "", files: {}, tracking: true, events: "proposed", roster: true });
  const [picking, setPicking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { job, started } = useImportJob(project.id, onImported);
  const running = jobActive(job);

  useEffect(() => {
    if (!open || providers.length) return;
    api
      .externalProviders()
      .then((r) => {
        setProviders(r.providers);
        setForm((f) => ({ ...f, provider: f.provider || r.providers[0]?.id || "" }));
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, [open, providers.length]);

  const provider = providers.find((p) => p.id === form.provider);
  const ready = !!provider && provider.files.every((f) => f.optional || form.files[f.role]);
  const run = async () => {
    setBusy(true);
    setError("");
    try {
      started(await api.importExternal(project.id, form));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel external">
      <div className="panel-head">
        <h2>Dati esterni</h2>
        <button className="btn sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Chiudi" : "Importa…"}
        </button>
      </div>
      <div className="panel-body">
        {job && (
          <ImportProgress
            job={job}
            onCancel={() => api.cancelExternalJob(project.id, job.id).then(started, () => undefined)}
            onRetry={() => api.retryExternalJob(project.id, job.id).then(started, (e: Error) => setError(e.message))}
          />
        )}
        <p className="muted external-help">Tracking ed eventi di un fornitore (o di un dataset aperto) per questa partita.</p>
      {open && (
        <div className="external-body">
          <label className="field">
            <span>Fornitore e formato</span>
            <Select className="select" value={form.provider} onChange={(value) => setForm({ ...form, provider: value, files: {} })}>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </label>
          {provider?.files.map((f) => (
            <div key={f.role} className="external-file">
              <span className="external-file-label">
                {f.label}
                {f.optional && <span className="muted"> · facoltativo</span>}
              </span>
              <span className="external-file-path mono" title={form.files[f.role] ?? ""}>
                {form.files[f.role]?.split("/").pop() ?? <span className="muted">nessun file</span>}
              </span>
              <button className="btn ghost sm" onClick={() => setPicking(f.role)}>
                Scegli…
              </button>
            </div>
          ))}
          <label className="check">
            <input type="checkbox" checked={form.tracking} onChange={(e) => setForm({ ...form, tracking: e.target.checked })} />
            Tracking al posto della pre-analisi AI (vista dall'alto, heat map, proposte)
          </label>
          <label className="check">
            <input type="checkbox" checked={form.roster} onChange={(e) => setForm({ ...form, roster: e.target.checked })} />
            Rose dai dati (solo se ancora vuote)
          </label>
          <label className="field">
            <span>Eventi</span>
            <Select className="select" value={form.events} onChange={(value) => setForm({ ...form, events: value as ExternalImport["events"] })}>
              <option value="proposed">Da rivedere, tra le proposte (Analisi › Rivedere)</option>
              <option value="confirmed">Già confermati come tag</option>
              <option value="none">Non importare</option>
            </Select>
          </label>
          <p className="muted external-help">
            I dati vengono messi sul video con il calcio d'inizio e l'inizio del 2° tempo segnati qui sopra: segnali prima di importare.
          </p>
          {error && <div className="notice error">{error}</div>}
          <button className="btn primary" disabled={!ready || busy || running} onClick={run}>
            {running ? "Importazione in corso…" : "Importa"}
          </button>
        </div>
      )}

        <SportscodeImport project={project} onRoster={() => void onImported({ source: "sportscode", home: "", away: "", videos: 0, samples: 0, tags: 0, players: 1 })} />
      </div>
      {picking && (
        <FileBrowser
          title={provider?.files.find((f) => f.role === picking)?.label ?? "Scegli il file"}
          kind="data"
          onPick={(path) => {
            setForm((f) => ({ ...f, files: { ...f.files, [picking]: path } }));
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </section>
  );
}

/** The import in progress (or just finished): step, bar, cancel; then what was imported or why it failed. */
function ImportProgress({ job, onCancel, onRetry }: { job: ExternalJob; onCancel: () => void; onRetry: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // A sample match opens in Gara with its import running: the panel is low in the column, bring it into view.
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, [job.id]);
  if (jobActive(job)) {
    const pct = Math.round(job.progress * 100);
    return (
      <div ref={box} className="external-job" role="status" style={{ display: "grid", gap: 6, marginBottom: 10 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "var(--fs-sm)" }}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <strong>{job.label}</strong> · {job.status === "pending" ? "In attesa di un altro lavoro…" : STEPS[job.step] ?? "Importazione"}
          </span>
          <span className="muted tabular">{pct}%</span>
          <button className="btn ghost sm bordered" onClick={onCancel}>
            Annulla
          </button>
        </div>
        <div className="progress" aria-label="Importazione">
          <i style={{ width: `${pct}%` }} />
        </div>
        <p className="muted external-help">Puoi continuare a lavorare: l'importazione va avanti da sola.</p>
      </div>
    );
  }
  if (job.status === "done")
    return (
      <div ref={box} className="notice" style={{ marginBottom: 10 }}>
        {summaryText(job)}
      </div>
    );
  const cancelled = job.status === "cancelled";
  return (
    <div ref={box} className={cancelled ? "notice" : "notice error"} style={{ marginBottom: 10, display: "flex", gap: 8, alignItems: "center" }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        {cancelled
          ? job.kind === "files"
            ? "Importazione annullata: la gara è rimasta com'era."
            : "Importazione annullata."
          : job.error || "Importazione non riuscita."}
      </span>
      <button className="btn ghost sm bordered" onClick={onRetry}>
        Riprova
      </button>
    </div>
  );
}
