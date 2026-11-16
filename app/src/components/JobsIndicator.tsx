import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { dateTimeLabel } from "../lib/dates";
import { isActive, jobsSummary, refreshJobs, type Job, type JobsState } from "../lib/jobs";
import type { Page } from "../lib/router";
import "./JobsIndicator.css";

interface Props {
  projectId: string;
  state: JobsState;
  /** Opens the page where a job is followed. */
  onOpen: (page: Page, job: Job) => void;
}

const STATUS: Record<Job["status"], string> = {
  pending: "In coda",
  running: "In corso",
  done: "Finito",
  error: "Non riuscito",
  cancelled: "Annullato",
};
const PAGE_NAMES: Record<Page, string> = { gara: "Gara", analisi: "Analisi", editor: "Editor", export: "Export", report: "Report" };

/**
 * The background jobs of the open match, in the top bar: a small ring while something runs (with the share done),
 * and on click the list — running and just finished — each with its progress and the page where it lives.
 */
export function JobsIndicator({ projectId, state, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { jobs, active } = state;
  const failed = jobs.filter((j) => j.status === "error").length;
  const overall = active.length ? active.reduce((sum, j) => sum + j.progress, 0) / active.length : 0;
  const summary = jobsSummary(active);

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
    if (job.kind === "import") await api.cancelExternalJob(projectId, job.rawId).catch(() => undefined);
    if (job.kind === "export") await api.cancelExport(projectId, job.rawId).catch(() => undefined);
    void refreshJobs(projectId);
  };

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
          <ul className="jobs-list">
            {jobs.map((job) => (
              <li key={job.id} className={`jobs-row ${job.status}`}>
                <div className="jobs-row-top">
                  <span className="jobs-label" title={job.label}>{job.label}</span>
                  <span className={`badge tabular${job.status === "done" ? " ok" : job.status === "error" ? " danger" : isActive(job) ? " warn" : ""}`}>
                    {job.status === "running" ? `${Math.round(job.progress * 100)}%` : STATUS[job.status]}
                  </span>
                </div>
                {isActive(job) && (
                  <div className="progress" aria-label={`${job.label}: ${Math.round(job.progress * 100)}%`}>
                    <i style={{ width: `${Math.round(job.progress * 100)}%` }} />
                  </div>
                )}
                {job.status === "error" && job.error && <div className="jobs-error">{job.error}</div>}
                <div className="jobs-row-foot">
                  <span className="muted">{!isActive(job) && job.finishedAt ? dateTimeLabel(job.finishedAt) : ""}</span>
                  {isActive(job) && (job.kind === "import" || job.kind === "export") && (
                    <button className="btn ghost sm bordered" onClick={() => void cancel(job)}>Annulla</button>
                  )}
                  <button
                    className="btn ghost sm bordered"
                    onClick={() => {
                      setOpen(false);
                      onOpen(job.page, job);
                    }}
                  >
                    Apri {PAGE_NAMES[job.page]}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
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
