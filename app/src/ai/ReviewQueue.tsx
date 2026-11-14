import { useEffect, useMemo, useRef, useState } from "react";
import type { TagEvent, TeamSide } from "../api/types";
import { MOMENTO_INFO, type Codebook } from "../analysis/codebook";
import { readEvent } from "../analysis/perspective";
import { formatTime } from "../lib/format";
import { isTyping } from "../lib/keys";
import { QualityDialog } from "./QualityDialog";
import { recurrenceText, type CodeRanking, type RankList } from "./patterns";
import type { BenchmarkRow } from "./quality";
import { bulkTargets, importanceGroups, ordered, type QueueGroup } from "./review";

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
  /** Ranking of the imported proposals per code (patterns.ts), null while not computed. */
  rankings?: CodeRanking[] | null;
  /** The ranking is being computed. */
  ranking?: boolean;
  /** Opens the weights of the order of importance. */
  onWeights?: () => void;
  /** Patterns from this match only, or from the team's last matches too (only this match is listed either way). */
  scope?: RankScope;
  onScope?: (scope: RankScope) => void;
  /** What is known of the other matches: being read, how many, none. */
  scopeNote?: string;
  scopeLoading?: boolean;
}

export type RankScope = "match" | "team";

const THRESHOLD = 0.7;
type By = "time" | "score" | "importance";

/** AI proposals waiting for the analyst: A accept, E accept and edit, X reject, ← → move, Enter play. */
export function ReviewQueue({ proposals, events, benchmark, team, book, canPropose, proposing = false, selectedId, onSelect, onPropose, onRules, onAccept, onReject, onPlay, rankings = null, ranking = false, onWeights, scope = "match", onScope, scopeNote = "", scopeLoading = false }: Props) {
  const hasImports = proposals.some((p) => p.origin === "import");
  const [by, setBy] = useState<By>(hasImports ? "importance" : "time");
  const [rankList, setRankList] = useState<RankList>("strengths");
  const [firstN, setFirstN] = useState<Record<string, number>>({});
  // Imported proposals arriving (Sportscode): the queue switches to their order of importance, once.
  const sawImports = useRef(hasImports);
  useEffect(() => {
    if (hasImports && !sawImports.current) setBy("importance");
    sawImports.current = hasImports;
  }, [hasImports]);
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
  const groups = useMemo<QueueGroup[] | null>(
    () => (by === "importance" ? importanceGroups(proposals, rankings ?? [], rankList) : null),
    [by, proposals, rankings, rankList],
  );
  const list = useMemo(() => (groups ? groups.flatMap((g) => g.items) : ordered(proposals, by === "score" ? "score" : "time")), [groups, proposals, by]);
  const index = list.findIndex((p) => p.id === selectedId);
  const selected = index >= 0 ? list[index] : null;
  const listRef = useRef<HTMLDivElement>(null);
  // Thresholds only on what has a score: imported proposals not ranked yet (ai_score null) are never thrown away in bulk.
  const { reliable, doubtful } = bulkTargets(list, THRESHOLD);
  const hasAi = list.some((p) => p.origin !== "import");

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
        <button className="btn ghost bordered sm" onClick={onRules} title="Altezze, zone e durate con cui l'AI decide le fasi: le regole del profilo o di questa gara">
          Regole
        </button>
        {by === "importance" && list.length > 0 && onWeights && (
          <button className="btn ghost bordered sm" onClick={onWeights} title="Pesi dell'importanza: quanto contano esito, progressione, somiglianza tra clip…">
            Pesi
          </button>
        )}
        <button className="btn ghost bordered sm" onClick={openQuality} title="Quante proposte erano giuste, per tipo">
          Qualità AI
        </button>
        {list.length > 0 && (
          <select className="select sm" value={by} onChange={(e) => setBy(e.target.value as By)} aria-label="Ordina">
            <option value="time">Per tempo</option>
            <option value="score">Per affidabilità</option>
            {hasImports && <option value="importance">Per importanza</option>}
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
            {hasAi && (
              <>
                <button className="btn ghost sm" disabled={!reliable.length} onClick={() => onAccept(reliable)} title="Solo proposte dell'AI, per affidabilità: l'ordine delle importate non è un'affidabilità">
                  Accetta le {reliable.length} ≥ {Math.round(THRESHOLD * 100)}%
                </button>
                <button className="btn ghost sm" disabled={!doubtful.length} onClick={() => onReject(doubtful)} title="Solo proposte dell'AI: le importate non si scartano in blocco. Le scartate non vengono riproposte; ⌘Z per annullare">
                  Scarta le {doubtful.length} &lt; {Math.round(THRESHOLD * 100)}%
                </button>
              </>
            )}
            <button className="btn ghost sm" onClick={() => onAccept(list)} title="Tutte le proposte in elenco; ⌘Z per annullare">
              Accetta tutte
            </button>
          </div>
          {by === "importance" && (
            <div className="rq-rank">
              <div className="rq-toggle" role="group" aria-label="Lista">
                <button className={`btn sm${rankList === "strengths" ? " on" : ""}`} onClick={() => setRankList("strengths")} title="Situazioni che si ripetono e funzionano: ricorrenza × efficacia">
                  Punti di forza
                </button>
                <button className={`btn sm${rankList === "weaknesses" ? " on" : ""}`} onClick={() => setRankList("weaknesses")} title="Situazioni che si ripetono e non funzionano: ricorrenza × (1 − efficacia)">
                  Punti deboli
                </button>
              </div>
              {onScope && (
                <div className="rq-toggle" role="group" aria-label="Costanti calcolate su">
                  <button className={`btn sm${scope === "match" ? " on" : ""}`} onClick={() => onScope("match")} title="Situazioni ricorrenti cercate in questa gara">
                    Questa gara
                  </button>
                  <button className={`btn sm${scope === "team" ? " on" : ""}`} onClick={() => onScope("team")} title="Situazioni ricorrenti cercate anche nelle altre gare della squadra in MatchMind: in elenco restano solo le proposte di questa">
                    Ultime gare della squadra
                  </button>
                </div>
              )}
              {ranking && !scopeLoading && <span className="muted">Calcolo l'ordine…</span>}
              {!ranking && !rankings && <span className="muted">Ordine non disponibile: serve la pre-analisi AI.</span>}
              {scope === "team" && scopeNote && (
                <p className="rq-scope muted" role="status">{scopeLoading && <span className="spinner rq-spin" />}{scopeNote}</p>
              )}
            </div>
          )}
          <div className="rq-list" ref={listRef}>
            {(groups ?? [{ key: "_all", ranking: null, items: list, figures: {} } satisfies QueueGroup]).map((g) => (
              <div key={g.key} className={groups ? "rq-group" : "rq-flat"}>
                {groups && <GroupHead group={g} team={team} book={book} list={rankList} n={firstN[g.key] ?? 5} onN={(n) => setFirstN({ ...firstN, [g.key]: n })} onAccept={onAccept} />}
            {g.items.map((p) => {
              const r = readEvent(p, team, book);
              const info = r.momento ? MOMENTO_INFO[r.momento] : null;
              const score = Math.round((p.ai_score ?? 0) * 100);
              const isSel = p.id === selectedId;
              const ranked = !!g.ranking;
              // Imported proposals have no reliability: their place in the list, and the clip's effectiveness apart.
              const imported = p.origin === "import";
              const figure = g.figures?.[p.id];
              return (
                <div key={p.id} className={`rq-item${isSel ? " selected" : ""}`} onClick={() => onSelect(p)}>
                  <div className="rq-line">
                    {ranked && <span className="rq-rankno tabular" title="Posto nella lista di questo codice">n. {g.items.indexOf(p) + 1}</span>}
                    {info && <span className="rq-chip" style={{ color: info.color, borderColor: info.color }}>{info.label}</span>}
                    <b className="rq-name">{r.name}</b>
                    <span className="muted tabular">{formatTime(p.start)}–{formatTime(p.end)}</span>
                    {imported ? (
                      ranked && figure && figure.E !== null ? (
                        <span className="rq-eff tabular muted" title="Efficacia di questa clip (esito, progressione, avversari superati). Non è l'affidabilità dell'AI: i tag importati sono tuoi.">
                          eff. {Math.round(figure.E * 100)}%
                        </span>
                      ) : (
                        <span className="rq-eff tabular muted" title={ranked ? "Efficacia non letta" : "Non ancora ordinata"}>–</span>
                      )
                    ) : p.ai_score == null ? (
                      <span className="rq-score tabular muted" title="Senza affidabilità">–</span>
                    ) : (
                      <span className={`rq-score tabular${score >= 70 ? " ok" : score >= 50 ? " mid" : " low"}`} title="Affidabilità">{score}%</span>
                    )}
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
            ))}
          </div>
          <p className="muted rq-keys">← → scorri · A accetta · E accetta e modifica · X scarta · Invio riproduci</p>
        </>
      )}
    </div>
  );
}

interface GroupHeadProps {
  group: QueueGroup;
  team: TeamSide;
  book: Codebook;
  list: RankList;
  n: number;
  onN: (n: number) => void;
  onAccept: (items: TagEvent[]) => void;
}

/** One code of the queue by importance: name, «Accetta le prime N» and the recurring situations (patterns). */
function GroupHead({ group, team, book, list, n, onN, onAccept }: GroupHeadProps) {
  const r = group.ranking;
  const name = r ? readEvent(group.items[0], team, book).name : "Altre proposte (AI)";
  const patterns = r ? [...r.patterns].sort((a, b) => (list === "strengths" ? b.strength - a.strength : b.weakness - a.weakness)) : [];
  const take = Math.max(1, Math.min(group.items.length, n));
  return (
    <div className="rq-group-head">
      <div className="rq-line">
        <b className="rq-name">{name}</b>
        <span className="muted tabular">{group.items.length}</span>
        {r && (
          <span className="rq-firstn">
            <button className="btn ghost sm" onClick={() => onAccept(group.items.slice(0, take))} title="Le prime nell'ordine della lista scelta">
              Accetta le prime
            </button>
            <input
              className="input sm tabular"
              type="number"
              min={1}
              max={group.items.length}
              value={take}
              onChange={(e) => onN(Math.max(1, Number(e.target.value) || 1))}
              aria-label={`Quante accettare di ${name}`}
            />
          </span>
        )}
      </div>
      {r && (
        <details className="rq-patterns">
          <summary className="muted">
            Situazioni ricorrenti: {patterns.length ? `${patterns.length} su ${r.clips} clip` : r.code === "rigore" || r.code === "calcio_inizio" ? "solo efficacia" : "nessuna (troppo diverse tra loro, o troppo poche)"}
            {r.matches > 1 ? ` di ${r.matches} partite` : ""} · efficacia media {Math.round(r.mean * 100)}%
          </summary>
          <ul>
            {patterns.map((p) => (
              <li key={p.index}>
                <span>{p.description}</span>
                <span className="muted tabular">
                  {" "}· {p.size} volte{recurrenceText(p)}{p.matchesAll > 1 ? ` (${p.here} in questa)` : ""} · efficacia {Math.round(p.effectiveness * 100)}% · {p.successText}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
