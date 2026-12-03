import { ArrowDown, ArrowUp, ArrowUpToLine } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { NightQueueState, QueueCandidate } from "../api/types";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { formatDate, formatDuration } from "../lib/format";
import { clockOf, formatSpan, moved, RESULT_LABELS, summaryCounts, type Move } from "../lib/nightQueue";
import "./NightQueue.css";

interface Props {
  state: NightQueueState | null;
  onState: (state: NightQueueState) => void;
  reload: () => Promise<void>;
  onClose: () => void;
}

/** «Coda» (F7): the pre-analyses of several matches, in order, one at a time; pause, add matches, the morning summary. */
export function NightQueueDialog({ state, onState, reload, onClose }: Props) {
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const act = async (fn: () => Promise<NightQueueState | void>) => {
    setError("");
    try {
      const next = await fn();
      if (next) onState(next);
      else await reload();
    } catch (e) {
      setError((e as Error).message);
      await reload();
    }
  };
  const move = (id: string, how: Move) => state && act(() => api.reorderQueue(moved(state.items, id, how)));
  const items = state?.items ?? [];
  const waiting = items.filter((i) => i.status === "waiting");

  return (
    <>
      <Dialog
        title="Coda"
        wide
        onClose={onClose}
        footer={
          <>
            <button className="btn" onClick={() => setAdding(true)}>
              Aggiungi gare…
            </button>
            {state?.paused ? (
              <button className="btn primary" onClick={() => act(api.startQueue)}>
                Avvia
              </button>
            ) : (
              <button className="btn" onClick={() => act(api.pauseQueue)} title="Le pre-analisi restano in fila e non parte la successiva: la riempi di giorno e la avvii prima di uscire">
                Metti in pausa
              </button>
            )}
            <button className="btn" onClick={onClose}>
              Chiudi
            </button>
          </>
        }
      >
        <div className="nq">
          <p className="muted nq-intro">
            Le pre-analisi partono una alla volta, nell'ordine dell'elenco. Lascia il Mac collegato alla corrente: Trama Match
            lo tiene sveglio mentre la coda lavora, ma con il coperchio chiuso va in stop comunque.
          </p>
          {error && <div className="notice error">{error}</div>}
          {state?.paused && (
            <div className={`notice${state.pause_reason ? " warn-icon" : ""}`}>
              {state.pause_reason ? `Coda in pausa: ${state.pause_reason}` : "Coda in pausa: premi «Avvia» per farla partire."}
            </div>
          )}

          {!!state?.others.length && (
            <section className="nq-block">
              <h3 className="nq-head">Prima della coda</h3>
              <ul className="nq-list">
                {state.others.map((o, i) => (
                  <li key={`${o.kind}-${o.project_id}-${i}`} className="nq-row other">
                    <span className="nq-name">{o.project_name}</span>
                    <span className="muted">{o.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="nq-block">
            <h3 className="nq-head">
              Pre-analisi <span className="num muted">{items.length || ""}</span>
            </h3>
            {items.length === 0 && (
              <p className="muted nq-empty">
                Nessuna pre-analisi in coda. Con «Aggiungi gare…» scegli le partite da analizzare: la coda le fa una dopo l'altra.
              </p>
            )}
            <ol className="nq-list">
              {items.map((item) => {
                const at = waiting.findIndex((w) => w.id === item.id);
                return (
                  <li key={item.id} className={`nq-row${item.status === "running" ? " running" : ""}`}>
                    <span className="nq-pos num">{item.position}</span>
                    <span className="nq-what">
                      <span className="nq-name">{item.project_name}</span>
                      <span className="muted nq-video">
                        {item.part} · {item.video_name} · {formatDuration(item.duration)}
                      </span>
                      {item.status === "running" && (
                        <span className="nq-progress">
                          <span className="progress" aria-label="Avanzamento">
                            <i style={{ width: `${Math.round(item.progress * 100)}%` }} />
                          </span>
                          <span className="muted tabular">
                            {Math.round(item.progress * 100)}% · da {formatSpan(item.elapsed_s) || "pochi secondi"}
                          </span>
                        </span>
                      )}
                    </span>
                    <span className="nq-actions">
                      {item.status === "running" ? (
                        <span className="badge">In corso</span>
                      ) : (
                        <>
                          <button className="btn ghost sm icon" title="In cima" aria-label={`Metti in cima ${item.project_name}`} disabled={at === 0} onClick={() => move(item.id, "top")}>
                            <Icon icon={ArrowUpToLine} />
                          </button>
                          <button className="btn ghost sm icon" title="Su" aria-label={`Sposta su ${item.project_name}`} disabled={at === 0} onClick={() => move(item.id, "up")}>
                            <Icon icon={ArrowUp} />
                          </button>
                          <button className="btn ghost sm icon" title="Giù" aria-label={`Sposta giù ${item.project_name}`} disabled={at === waiting.length - 1} onClick={() => move(item.id, "down")}>
                            <Icon icon={ArrowDown} />
                          </button>
                        </>
                      )}
                      <button
                        className="btn ghost sm"
                        title={item.status === "running" ? "Ferma questa pre-analisi e toglila dalla coda" : "Togli dalla coda"}
                        onClick={() => act(() => api.removeFromQueue(item.id))}
                      >
                        Togli
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>

          {state?.summary && (
            <section className="nq-block">
              <div className="nq-summary-head">
                <h3 className="nq-head">
                  Ultima coda · {formatDate(state.summary.finished_at)} {clockOf(state.summary.started_at)}–{clockOf(state.summary.finished_at)}
                </h3>
                <button className="btn ghost sm" onClick={() => act(api.clearQueueSummary)}>
                  Togli il riepilogo
                </button>
              </div>
              <p className="muted">{summaryCounts(state.summary)}.</p>
              <ul className="nq-list">
                {state.summary.items.map((r, i) => (
                  <li key={`${r.video_id}-${i}`} className="nq-row result">
                    <span className={`badge${r.status === "done" ? " ok" : r.status === "failed" ? " danger" : " warn"}`}>{RESULT_LABELS[r.status]}</span>
                    <span className="nq-what">
                      <span className="nq-name">{r.project_name || "Gara eliminata"}</span>
                      <span className="muted nq-video">{[r.part, r.video_name].filter(Boolean).join(" · ")}</span>
                      {r.reason && <span className="nq-reason">{r.reason}</span>}
                    </span>
                    <span className="muted tabular">{formatSpan(r.duration_s)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </Dialog>
      {adding && (
        <AddMatchesDialog
          onClose={() => setAdding(false)}
          onAdded={(next) => {
            setAdding(false);
            onState(next);
          }}
        />
      )}
    </>
  );
}

/** «Aggiungi gare…»: the matches with videos still to analyse; each adds the pre-analyses it lacks. */
function AddMatchesDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (state: NightQueueState) => void }) {
  const [candidates, setCandidates] = useState<QueueCandidate[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.queueCandidates().then(setCandidates).catch((e) => setError((e as Error).message));
  }, []);
  const toggle = (id: string) =>
    setChosen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const add = async () => {
    setBusy(true);
    setError("");
    try {
      onAdded(await api.addToQueue([...chosen]));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Aggiungi gare alla coda"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Annulla
          </button>
          <button className="btn primary" disabled={!chosen.size || busy} onClick={add}>
            {chosen.size ? `Aggiungi ${chosen.size === 1 ? "1 gara" : `${chosen.size} gare`}` : "Aggiungi"}
          </button>
        </>
      }
    >
      <div className="nq">
        {error && <div className="notice error">{error}</div>}
        {candidates?.length === 0 && <p className="muted">Tutte le gare con un video hanno già la pre-analisi, o sono già in coda.</p>}
        <ul className="nq-list">
          {candidates?.map((c) => (
            <li key={c.project_id}>
              <label className="nq-row nq-pick">
                <input type="checkbox" checked={chosen.has(c.project_id)} onChange={() => toggle(c.project_id)} />
                <span className="nq-what">
                  <span className="nq-name">{c.name}</span>
                  <span className="muted nq-video">
                    {[c.competition, formatDate(c.match_date)].filter(Boolean).join(" · ")}
                    {(c.competition || c.match_date) && " · "}
                    {c.videos === 1 ? "1 video" : `${c.videos} video`} · {formatDuration(c.duration)}
                  </span>
                  {c.missing > 0 && <span className="nq-reason warn-icon">{c.missing === 1 ? "1 video non si trova: verrà saltato" : `${c.missing} video non si trovano: verranno saltati`}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}
