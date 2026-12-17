/**
 * «Export fatti» (A1): every export of a match, as the third column of the old Export page listed them, with the
 * same rows and buttons. Opened from «Tutti gli export…» of the job centre, which keeps only the last ones.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { ExportJob } from "../api/types";
import { Dialog } from "../components/Dialog";
import { formatDateTime } from "../lib/format";
import { refreshJobs as refreshAll } from "../lib/jobs";
import { notify } from "../lib/notify";
import { jobProgress, shareOf, STATUS_LABELS, stepText } from "./exportProgress";
import "./ExportDialog.css";

export function ExportHistoryDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [jobs, setJobs] = useState<ExportJob[] | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(() => api.listExports(projectId).then(setJobs).catch((e: Error) => setError(e.message)), [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  const running = (jobs ?? []).some((j) => j.status === "pending" || j.status === "running");
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => void refresh(), 1000);
    return () => window.clearInterval(id);
  }, [running, refresh]);

  const cancel = async (job: ExportJob) => {
    try {
      await api.cancelExport(projectId, job.id);
    } catch (e) {
      // Finished in the meantime: the list says how.
      setError((e as Error).message);
    }
    await refresh();
    void refreshAll(projectId);
  };
  const remove = async (job: ExportJob) => {
    await api.deleteExport(projectId, job.id).catch((e: Error) => setError(e.message));
    await refresh();
    void refreshAll(projectId);
  };

  return (
    <Dialog title="Export fatti" onClose={onClose} wide footer={<button className="btn" onClick={onClose}>Chiudi</button>}>
      {error && <div className="notice error">{error}</div>}
      {jobs && jobs.length === 0 && <p className="muted">Nessun export per questa gara. Si avviano da «Esporta…» nel Montaggio.</p>}
      {jobs === null && !error && <p className="muted">Leggo gli export…</p>}
      <ul className="export-jobs">
        {(jobs ?? []).map((j) => <ExportJobRow key={j.id} projectId={projectId} job={j} onCancel={cancel} onRemove={remove} />)}
      </ul>
    </Dialog>
  );
}

/** One export: status, bar and step while it goes, files, «Mostra nel Finder» and «Togli» once over. */
export function ExportJobRow({ projectId, job: j, onCancel, onRemove }: {
  projectId: string;
  job: ExportJob;
  onCancel: (job: ExportJob) => void;
  onRemove: (job: ExportJob) => void;
}) {
  const going = j.status === "running" || j.status === "pending";
  const waiting = j.status === "queued";
  const share = jobProgress(j, shareOf(j.id));
  return (
    <li className={`job ${j.status}`}>
      <div className="job-top">
        <b className="job-name" title={j.name}>{j.name}</b>
        <ExportStatus job={j} percent={Math.round(share * 100)} />
      </div>
      {going && <div className="progress"><i style={{ width: `${share * 100}%` }} /></div>}
      {(going || waiting) && (
        <div className="job-actions">
          <span className="job-step tabular" role="status">{stepText(j)}</span>
          <button className="btn sm job-cancel" onClick={() => onCancel(j)} title={waiting ? "Toglie l'export dalla coda delle gare" : "Ferma l'export: nella cartella non resta nessun file"}>Annulla</button>
        </div>
      )}
      {j.status === "error" && <div className="job-error">{j.error}</div>}
      {j.status === "cancelled" && <div className="muted job-note">{stepText(j)}</div>}
      {j.status === "done" && <ExportFiles projectId={projectId} job={j} />}
      <div className="job-actions muted">
        <span className="job-date tabular" title={j.folder}>{formatDateTime(j.created_at)} · {j.mode === "sequence" ? "video unico" : j.outputs.length ? `${j.outputs.length} file` : "un file per clip"}</span>
        {j.status === "done" && <RevealButton projectId={projectId} job={j} />}
        {!going && !waiting && (
          <button className="btn ghost sm" onClick={() => onRemove(j)} title="Toglie dall'elenco; i file restano">
            Togli
          </button>
        )}
      </div>
    </li>
  );
}

/** The files of a finished export, to download: the first four, then how many more. */
export function ExportFiles({ projectId, job }: { projectId: string; job: Pick<ExportJob, "id" | "outputs"> }) {
  return (
    <div className="job-files">
      {job.outputs.slice(0, 4).map((path, i) => (
        <a key={path} className="job-file mono" href={api.exportFileUrl(projectId, job.id, i)} download title="Scarica">
          {path.split("/").pop()}
        </a>
      ))}
      {job.outputs.length > 4 && <span className="muted">e altri {job.outputs.length - 4} file</span>}
    </div>
  );
}

export function RevealButton({ projectId, job }: { projectId: string; job: Pick<ExportJob, "id" | "folder"> }) {
  return (
    <button className="btn ghost sm" title={job.folder}
      onClick={() => api.revealExport(projectId, job.id).catch((e: Error) => notify(e.message, { tone: "warn", ms: 12000 }))}>
      Mostra nel Finder
    </button>
  );
}

function ExportStatus({ job, percent }: { job: ExportJob; percent: number }) {
  if (job.status === "done") return <span className="badge ok">{STATUS_LABELS.done}</span>;
  if (job.status === "error") return <span className="badge danger">{STATUS_LABELS.error}</span>;
  if (job.status === "cancelled") return <span className="badge">{STATUS_LABELS.cancelled}</span>;
  if (job.status === "pending") return <span className="badge">{STATUS_LABELS.pending}</span>;
  if (job.status === "queued") return <span className="badge">{STATUS_LABELS.queued}</span>;
  return <span className="badge tabular">{percent}%</span>;
}
