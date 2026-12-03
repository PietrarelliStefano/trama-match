import { ChevronDown, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { AnalysisInfo, Project, ProjectSummary, QueueItem, QueueKind, QueueState } from "../api/types";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { formatDateTime } from "../lib/format";
import { durationText, hasNewSummary, itemDetail, KIND_LABELS, moveItem, STATUS_LABELS, summaryText } from "./nightQueue";
import "./NightQueueDialog.css";

interface Props {
  projects: ProjectSummary[];
  onClose: () => void;
  /** The queue changed (a run ended, a job was added): Gare reads its cards again. */
  onChange: (state: QueueState) => void;
}

const BADGE: Record<QueueItem["status"], string> = { waiting: "", running: " tabular", done: " ok", error: " danger", skipped: " warn" };

/**
 * «Coda» in Gare (F7): jobs of several matches run one after the other, for example at night.
 * Add, order, start; the summary of the last run stays at the top until the dialog is closed.
 */
export function NightQueueDialog({ projects, onClose, onChange }: Props) {
  const [state, setState] = useState<QueueState | null>(null);
  const [error, setError] = useState("");
  // The summary seen on opening stays visible while the dialog is open, even once marked as read.
  const [showSummary, setShowSummary] = useState(false);

  const apply = useCallback(
    (next: QueueState) => {
      setState(next);
      onChange(next);
    },
    [onChange],
  );

  const act = async (fn: () => Promise<QueueState>) => {
    setError("");
    try {
      apply(await fn());
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    api
      .queue()
      .then((s) => {
        setShowSummary(hasNewSummary(s) || s.run.state === "idle" && !!s.run.finished_at);
        apply(s);
        if (hasNewSummary(s)) void api.queueSeen().then(onChange).catch(() => undefined);
      })
      .catch((e: Error) => setError(e.message));
    // Read once on opening; the polling below follows a working queue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const working = state?.run.state === "running" || state?.run.state === "stopping";
  useEffect(() => {
    if (!working) return;
    const id = window.setInterval(() => {
      api.queue().then((s) => {
        apply(s);
        if (s.run.state === "idle") setShowSummary(true);
      }).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(id);
  }, [working, apply]);

  const items = state?.items ?? [];
  const waiting = items.filter((i) => i.status === "waiting").length;
  const finished = items.filter((i) => i.status !== "waiting" && i.status !== "running").length;

  return (
    <Dialog
      title="Coda delle gare"
      onClose={onClose}
      wide
      footer={
        <>
          {finished > 0 && (
            <button className="btn ghost" onClick={() => void act(api.clearQueue)} title="Toglie dall'elenco i lavori finiti: i risultati restano nelle gare">
              Togli i finiti
            </button>
          )}
          {working ? (
            <button className="btn" onClick={() => void act(api.stopQueue)} disabled={state?.run.state === "stopping"} title="Il lavoro in corso arriva alla fine, poi la coda si ferma">
              {state?.run.state === "stopping" ? "Si ferma dopo il lavoro in corso" : "Ferma dopo il lavoro in corso"}
            </button>
          ) : (
            <button className="btn primary" onClick={() => void act(api.startQueue)} disabled={!waiting}>
              Avvia la coda
            </button>
          )}
        </>
      }
    >
      <p className="muted nq-hint">
        Un lavoro alla volta, nell'ordine dell'elenco. Finché la coda lavora il Mac non va in stop; a coperchio chiuso sì:
        lascialo aperto e collegato alla corrente.
      </p>
      {error && <div className="notice error">{error}</div>}
      {state && showSummary && state.summary.finished_at && <Summary state={state} />}
      {state && items.length === 0 && <p className="muted">La coda è vuota: scegli una gara qui sotto e aggiungi i lavori da fare.</p>}
      {items.length > 0 && (
        <ol className="nq-list">
          {items.map((item, index) => (
            <li key={item.id} className={`nq-item ${item.status}`}>
              <span className="nq-pos num">{index + 1}</span>
              <div className="nq-main">
                <div className="nq-title">
                  <b>{KIND_LABELS[item.kind]}</b>
                  <span className="nq-match">{item.project_name}</span>
                  {item.label && <span className="muted nq-label" title={item.label}>{item.label}</span>}
                </div>
                {itemDetail(item) && <div className={`nq-detail${item.status === "error" ? " error" : ""}`}>{itemDetail(item)}</div>}
                {item.status === "running" && item.progress != null && (
                  <div className="progress"><i style={{ width: `${Math.round(item.progress * 100)}%` }} /></div>
                )}
              </div>
              <span className={`badge${BADGE[item.status]}`}>{STATUS_LABELS[item.status]}</span>
              {item.status === "waiting" && (
                <span className="nq-actions">
                  <button className="btn ghost sm" aria-label="Sposta su" title="Sposta su" onClick={() => void act(() => api.orderQueue(moveItem(items, item.id, -1)))}>
                    <Icon icon={ChevronUp} />
                  </button>
                  <button className="btn ghost sm" aria-label="Sposta giù" title="Sposta giù" onClick={() => void act(() => api.orderQueue(moveItem(items, item.id, 1)))}>
                    <Icon icon={ChevronDown} />
                  </button>
                  <button className="btn ghost sm" onClick={() => void act(() => api.removeFromQueue(item.id))}>
                    Togli
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      <AddJobs projects={projects} queued={items} onAdd={(pid, kind, target) => act(() => api.addToQueue(pid, kind, target))} />
    </Dialog>
  );
}

function Summary({ state }: { state: QueueState }) {
  const s = state.summary;
  const failed = state.items.filter((i) => (i.status === "error" || i.status === "skipped") && i.finished_at && s.started_at && i.finished_at >= s.started_at);
  return (
    <section className="nq-summary" aria-label="Riepilogo dell'ultima coda">
      <div>
        <b>Ultima coda</b>
        {s.started_at && <span className="muted"> · dalle {formatDateTime(s.started_at)}</span>}
        {s.seconds != null && <span className="muted"> · {durationText(s.seconds)}</span>}
      </div>
      <div>{summaryText(s)}</div>
      {s.stopped && <div className={s.stopped.startsWith("Fermata") ? "muted" : "warn-icon nq-stopped"}>{s.stopped}</div>}
      {failed.length > 0 && (
        <ul className="nq-failed">
          {failed.map((i) => (
            <li key={i.id}>
              <b>{KIND_LABELS[i.kind]}</b> · {i.project_name}
              {i.label ? ` · ${i.label}` : ""}: {i.error}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface Candidate {
  kind: QueueKind;
  target: string;
  label: string;
  hint: string;
}

/** The jobs a match can give to the queue: pre-analysis of each video, the working copy of those that need one. */
function AddJobs({ projects, queued, onAdd }: { projects: ProjectSummary[]; queued: QueueItem[]; onAdd: (pid: string, kind: QueueKind, target: string) => Promise<void> }) {
  const [projectId, setProjectId] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);

  useEffect(() => {
    if (!projectId) {
      setCandidates(null);
      return;
    }
    let stop = false;
    void (async () => {
      const project: Project = await api.getProject(projectId);
      const analyses = await Promise.all(project.videos.map((v) => api.getAnalysis(projectId, v.id).catch(() => null as AnalysisInfo | null)));
      if (stop) return;
      const list: Candidate[] = [];
      project.videos.forEach((v, i) => {
        const a = analyses[i];
        const hint = v.missing ? "file non trovato" : a?.status === "done" ? "già fatta: si rifà" : a?.status === "error" ? "non riuscita l'ultima volta" : "";
        list.push({ kind: "analysis", target: v.id, label: v.file_name, hint });
        if (!v.playable && v.proxy_status !== "done") list.push({ kind: "proxy", target: v.id, label: v.file_name, hint: v.missing ? "file non trovato" : "" });
      });
      setCandidates(list);
    })().catch(() => setCandidates([]));
    return () => {
      stop = true;
    };
  }, [projectId]);

  const isQueued = (c: Candidate) =>
    queued.some((q) => q.project_id === projectId && q.kind === c.kind && q.target === c.target && (q.status === "waiting" || q.status === "running"));

  return (
    <section className="nq-add">
      <label className="field">
        <span>Aggiungi lavori di una gara</span>
        <select id="nq-project" className="select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">Scegli la gara…</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {candidates && candidates.length === 0 && <p className="muted">Questa gara non ha video da analizzare.</p>}
      {candidates && candidates.length > 0 && (
        <ul className="nq-candidates">
          {candidates.map((c) => (
            <li key={`${c.kind}:${c.target}`}>
              <span>
                <b>{KIND_LABELS[c.kind]}</b> · {c.label}
                {c.hint && <span className="muted"> ({c.hint})</span>}
              </span>
              <button className="btn sm" disabled={isQueued(c)} onClick={() => void onAdd(projectId, c.kind, c.target)}>
                {isQueued(c) ? "In coda" : "Aggiungi"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="muted nq-hint">Gli export si mettono in coda dalla pagina Export della gara, con «Metti in coda».</p>
    </section>
  );
}
