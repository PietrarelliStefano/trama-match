import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { ExportFiles, ExportHistoryDialog, RevealButton } from "../editor/ExportHistory";
import { dateTimeLabel } from "../lib/dates";
import { isActive, jobsSummary, onOpenJobsCentre, refreshJobs, setJobsCentreOpen, type Job, type JobsState } from "../lib/jobs";
import { notify } from "../lib/notify";
import { cancelPreparing } from "../lib/preparing";
import { navigate, PAGE_LABELS, type Page } from "../lib/router";
import "./JobsIndicator.css";

interface Props {
  projectId: string;
  state: JobsState;
  /** Opens the page where a job is followed. */
  onOpen: (page: Page, job: Job) => void;
}

const STATUS: Record<Job["status"], string> = {
  queued: "In coda per la notte",
  pending: "In coda",
  running: "In corso",
  done: "Finito",
  error: "Non riuscito",
  cancelled: "Annullato",
};
/**
 * The background jobs of the open match, in the top bar: a small ring while something runs (with the share done),
 * and on click the list — running and just finished — each with its progress and the page where it lives.
 * Exports (A1) have their whole life here: preparing the graphics, queued for the night, going, and once over
 * their files, «Mostra nel Finder» and «Togli»; those of the other matches are under «Altre gare».
 */
export function JobsIndicator({ projectId, state, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { jobs, active, others } = state;
  const failed = jobs.filter((j) => j.status === "error").length;
  const overall = active.length ? active.reduce((sum, j) => sum + j.progress, 0) / active.length : 0;
  const summary = jobsSummary(active);

  // «Apri i lavori» of a notice opens the list; while open, the other matches are asked for too.
  useEffect(() => onOpenJobsCentre(() => setOpen(true)), []);
  useEffect(() => {
    setJobsCentreOpen(open);
    return () => setJobsCentreOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector<HTMLElement>(".jobs-btn")?.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const cancel = async (job: Job) => {
    const match = job.projectId ?? projectId;
    if (job.prepId) cancelPreparing(job.prepId);
    else if (job.kind === "import") await api.cancelExternalJob(match, job.rawId).catch(() => undefined);
    else if (job.kind === "export") await api.cancelExport(match, job.rawId).catch(() => undefined);
    void refreshJobs(projectId);
  };
  const remove = async (job: Job) => {
    const match = job.projectId ?? projectId;
    await api.deleteExport(match, job.rawId).catch((e: Error) => notify(e.message, { tone: "error" }));
    void refreshJobs(projectId);
  };
  const row = (job: Job) => (
    <JobRow key={job.id} job={job} projectId={projectId} onCancel={cancel} onRemove={remove}
      onOpen={() => {
        setOpen(false);
        if (job.projectId) navigate({ screen: "project", projectId: job.projectId, page: job.page });
        else onOpen(job.page, job);
      }} />
  );

  const title = summary || (failed ? `${failed === 1 ? "Un lavoro non riuscito" : `${failed} lavori non riusciti`}` : "Lavori in background: niente in corso");
  return (
    <div className="jobs" ref={box}>
      <button
        className={`btn ghost sm jobs-btn${active.length ? " running" : ""}${failed && !active.length ? " failed" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Lavori in background. ${title}`}
        title={title}
      >
        <Ring progress={active.length ? overall : null} />
        {active.length > 0 && <span className="jobs-text tabular">{summary}</span>}
        {active.length === 0 && failed > 0 && <span className="jobs-dot" aria-hidden />}
      </button>
      {open && (
        <div className="jobs-pop" role="dialog" aria-label="Lavori in background">
          <div className="jobs-head">
            <strong>Lavori in background</strong>
            <span className="muted">{active.length ? `${active.length} in corso` : "niente in corso"}</span>
          </div>
          {jobs.length === 0 && (
            <p className="muted jobs-empty">
              Qui compaiono la preparazione dei video, la pre-analisi AI, le importazioni e gli export di questa gara, con l'avanzamento.
            </p>
          )}
          <ul className="jobs-list">{jobs.map(row)}</ul>
          {others.length > 0 && (
            <>
              <div className="jobs-head jobs-others"><strong>Altre gare</strong></div>
              <ul className="jobs-list">{others.map(row)}</ul>
            </>
          )}
          <div className="jobs-foot">
            <button className="btn ghost sm" onClick={() => { setOpen(false); setHistory(true); }}>Tutti gli export…</button>
          </div>
        </div>
      )}
      {history && <ExportHistoryDialog projectId={projectId} onClose={() => { setHistory(false); void refreshJobs(projectId); }} />}
    </div>
  );
}

function JobRow({ job, projectId, onCancel, onRemove, onOpen }: {
  job: Job;
  projectId: string;
  onCancel: (job: Job) => void;
  onRemove: (job: Job) => void;
  onOpen: () => void;
}) {
  const percent = Math.round(job.progress * 100);
  const match = job.projectId ?? projectId;
  const exp = job.export;
  const canCancel = (isActive(job) || job.status === "queued") && (job.kind === "import" || job.kind === "export");
  const label = job.projectName ? `${job.label} · ${job.projectName}` : job.label;
  return (
    <li className={`jobs-row ${job.status}`}>
      <div className="jobs-row-top">
        <span className="jobs-label" title={label}>{label}</span>
        <span className={`badge tabular${job.status === "done" ? " ok" : job.status === "error" ? " danger" : ""}`}>
          {job.status === "running" ? `${percent}%` : STATUS[job.status]}
        </span>
      </div>
      {isActive(job) && (
        <div className="progress" aria-label={`${job.label}: ${percent}%`}>
          <i style={{ width: `${percent}%` }} />
        </div>
      )}
      {(isActive(job) || job.status === "queued") && job.step && <div className="muted jobs-step tabular">{job.step}</div>}
      {job.status === "error" && job.error && <div className="jobs-error">{job.error}</div>}
      {job.status === "done" && exp && <ExportFiles projectId={match} job={exp} />}
      <div className="jobs-row-foot">
        <span className="muted">{!isActive(job) && job.finishedAt ? dateTimeLabel(job.finishedAt) : ""}</span>
        {canCancel && (
          <button className="btn ghost sm bordered" onClick={() => onCancel(job)}>Annulla</button>
        )}
        {job.status === "done" && exp && <RevealButton projectId={match} job={exp} />}
        {exp && !isActive(job) && job.status !== "queued" && (
          <button className="btn ghost sm" onClick={() => onRemove(job)} title="Toglie dall'elenco; i file restano">Togli</button>
        )}
        <button className="btn ghost sm bordered" onClick={onOpen}>
          {job.projectId ? "Apri la gara" : `Apri ${PAGE_LABELS[job.page]}`}
        </button>
      </div>
    </li>
  );
}

/** A ring that fills with the progress; an outline with nothing running. */
function Ring({ progress }: { progress: number | null }) {
  const r = 7, c = 2 * Math.PI * r;
  return (
    <svg className="jobs-ring" width="18" height="18" viewBox="0 0 18 18" aria-hidden>
      <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity={progress === null ? 0.55 : 0.25} strokeWidth="2" />
      {progress !== null && (
        <circle
          cx="9" cy="9" r={r} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round"
          strokeDasharray={`${Math.max(0.06, progress) * c} ${c}`} transform="rotate(-90 9 9)"
        />
      )}
      {progress === null && <path d="M5.8 9.2 8 11.3l4.2-4.6" fill="none" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}
