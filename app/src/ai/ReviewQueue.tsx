import { useEffect, useMemo, useRef, useState } from "react";
import type { TagEvent, TeamSide } from "../api/types";
import { MOMENTO_INFO, type Codebook } from "../analysis/codebook";
import { readEvent } from "../analysis/perspective";
import { formatTime } from "../lib/format";
import { isTyping } from "../lib/keys";
import { QualityDialog } from "./QualityDialog";
import type { BenchmarkRow } from "./quality";
import { ordered } from "./review";

interface Props {
  proposals: TagEvent[];
  /** Every item of the project, for the quality figures. */
  events: TagEvent[];
  /** The AI's events against imported ones, computed once when the quality window opens. */
  benchmark?: () => Promise<BenchmarkRow[] | null> | BenchmarkRow[] | null;
  team: TeamSide;
  book: Codebook;
  /** The analysis is ready: proposals can be made. */
  canPropose: boolean;
  /** Proposals being computed. */
  proposing?: boolean;
  selectedId: string | null;
  onSelect: (ev: TagEvent | null) => void;
  onPropose: () => void;
  /** Opens the rules the proposals follow. */
  onRules: () => void;
  onAccept: (items: TagEvent[], edit?: boolean) => void;
  onReject: (items: TagEvent[]) => void;
  onPlay: (ev: TagEvent) => void;
}

const THRESHOLD = 0.7;

/** AI proposals waiting for the analyst: A accept, E accept and edit, X reject, ← → move, Enter play. */
export function ReviewQueue({ proposals, events, benchmark, team, book, canPropose, proposing = false, selectedId, onSelect, onPropose, onRules, onAccept, onReject, onPlay }: Props) {
  const [by, setBy] = useState<"time" | "score">("time");
  const [showQuality, setShowQuality] = useState(false);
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
  const list = useMemo(() => ordered(proposals, by), [proposals, by]);
  const index = list.findIndex((p) => p.id === selectedId);
  const selected = index >= 0 ? list[index] : null;
  const listRef = useRef<HTMLDivElement>(null);
  const reliable = list.filter((p) => (p.ai_score ?? 0) >= THRESHOLD);
  const doubtful = list.filter((p) => (p.ai_score ?? 0) < THRESHOLD);

  // After accepting or rejecting, move on to the next proposal.
  const next = (from: number) => list[from + 1] ?? list[from - 1] ?? null;

  useEffect(() => {
    listRef.current?.querySelector(".rq-item.selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  // Captured before the code window: in the queue these letters review, they do not tag.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector(".scrim")) return;
      const take = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
        if (!list.length) return;
        take();
        const i = index < 0 ? 0 : Math.min(list.length - 1, Math.max(0, index + (e.code === "ArrowRight" ? 1 : -1)));
        onSelect(list[i]);
        return;
      }
      if (!selected) return;
      if (e.code === "KeyA" || e.code === "KeyE") {
        take();
        onAccept([selected], e.code === "KeyE");
        if (e.code === "KeyA") onSelect(next(index));
      } else if (e.code === "KeyX") {
        take();
        onReject([selected]);
        onSelect(next(index));
      } else if (e.code === "Enter") {
        take();
        onPlay(selected);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <div className="rq">
      {showQuality && (
        <QualityDialog events={events} team={team} book={book} bench={bench.rows} benchLoading={bench.loading} onClose={() => { opened.current++; setShowQuality(false); }} />
      )}
      <div className="rq-head">
        <button className={`btn sm${proposals.length ? "" : " primary"}`} onClick={onPropose} disabled={!canPropose || proposing} title={canPropose ? "" : "Serve prima la pre-analisi AI (scheda AI)"}>
          {proposing ? "Calcolo le proposte…" : proposals.length ? "Rifai le proposte" : "Proponi i tag"}
        </button>
        <button className="btn ghost bordered sm" onClick={onRules} title="Altezze, zone e durate con cui l'AI decide le fasi: le regole di questo programma">
          Regole
        </button>
        <button className="btn ghost bordered sm" onClick={openQuality} title="Quante proposte erano giuste, per tipo">
          Qualità AI
        </button>
        {list.length > 0 && (
          <select className="select sm" value={by} onChange={(e) => setBy(e.target.value as "time" | "score")} aria-label="Ordina">
            <option value="time">Per tempo</option>
            <option value="score">Per affidabilità</option>
          </select>
        )}
      </div>
      {!list.length ? (
        <p className="muted rq-empty">
          {canPropose
            ? "Nessuna proposta in attesa. L'AI propone possesso, transizioni e fasi (costruzione, sviluppo, pressing, blocco) dove non hai ancora taggato."
            : "Avvia la pre-analisi nella scheda AI: poi qui l'AI proporrà i momenti da confermare."}
        </p>
      ) : (
        <>
          <div className="rq-bulk">
            <span className="muted tabular">{list.length} da rivedere</span>
            <button className="btn ghost sm" disabled={!reliable.length} onClick={() => onAccept(reliable)}>
              Accetta le {reliable.length} ≥ {Math.round(THRESHOLD * 100)}%
            </button>
            <button className="btn ghost sm" disabled={!doubtful.length} onClick={() => onReject(doubtful)} title="Le scartate non vengono riproposte; ⌘Z per annullare">
              Scarta le {doubtful.length} &lt; {Math.round(THRESHOLD * 100)}%
            </button>
          </div>
          <div className="rq-list" ref={listRef}>
            {list.map((p) => {
              const r = readEvent(p, team, book);
              const info = r.momento ? MOMENTO_INFO[r.momento] : null;
              const score = Math.round((p.ai_score ?? 0) * 100);
              const isSel = p.id === selectedId;
              return (
                <div key={p.id} className={`rq-item${isSel ? " selected" : ""}`} onClick={() => onSelect(p)}>
                  <div className="rq-line">
                    {info && <span className="rq-chip" style={{ color: info.color, borderColor: info.color }}>{info.label}</span>}
                    <b className="rq-name">{r.name}</b>
                    <span className="muted tabular">{formatTime(p.start)}–{formatTime(p.end)}</span>
                    <span className={`rq-score tabular${score >= 70 ? " ok" : score >= 50 ? " mid" : " low"}`} title="Affidabilità">{score}%</span>
                  </div>
                  {isSel && (
                    <>
                      <p className="rq-reason muted">{p.ai_reason}</p>
                      <div className="rq-actions">
                        <button className="btn sm primary" onClick={(e) => { e.stopPropagation(); onAccept([p]); onSelect(next(index)); }}>Accetta (A)</button>
                        <button className="btn sm" onClick={(e) => { e.stopPropagation(); onAccept([p], true); }}>Modifica (E)</button>
                        <button className="btn sm" onClick={(e) => { e.stopPropagation(); onReject([p]); onSelect(next(index)); }}>Scarta (X)</button>
                        <button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); onPlay(p); }}>▶ (Invio)</button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <p className="muted rq-keys">← → scorri · A accetta · E accetta e modifica · X scarta · Invio riproduci</p>
        </>
      )}
    </div>
  );
}
