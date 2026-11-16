import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TagEvent, TeamSide, Video } from "../api/types";
import { MOMENTO_INFO, type Codebook } from "../analysis/codebook";
import { matchMinute } from "../analysis/derive";
import { readEvent } from "../analysis/perspective";
import { ConfirmDialog } from "../components/Dialog";
import { formatTime } from "../lib/format";
import { isTyping } from "../lib/keys";
import { offsetsOf, scrollToShow, windowOf } from "../lib/virtualList";
import { QualityDialog } from "./QualityDialog";
import { NEEDS_TRACKING, needsTracking, parseImportanceReason, recurrenceText, type CodeRanking, type RankList } from "./patterns";
import type { BenchmarkRow } from "./quality";
import { phaseEdges } from "./proposals";
import { clipOutcome } from "./reasonParts";
import { genericOf, SUBPHASE_NAME, type Suggestion } from "./refineTransitions";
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
  /** The video on screen, for the minute of play on the rows (without it, the video time). */
  video?: Pick<Video, "part" | "kickoff_offset" | "second_half">;
  /** Generic transitions (imported «Transizione+/-») and the sub-phase the tracking suggests, by tag id. */
  suggestions?: Map<string, Suggestion>;
  /** How many tags of the video (proposed or accepted) have a suggested sub-phase to apply. */
  suggested?: number;
  /** Gives every generic transition of the video its suggested sub-phase, without accepting anything. */
  onSuggestions?: () => void;
  /** Accepts as they are, without the suggested sub-phase (onAccept applies it). */
  onAcceptPlain?: (items: TagEvent[]) => void;
}

export type RankScope = "match" | "team";

const THRESHOLD = 0.7;
/** Above this many proposals, accepting them in one go asks first. */
export const CONFIRM_ABOVE = 20;
type By = "time" | "score" | "importance";

/** Heights of the rows of the list (they include the 4 px between rows): keep in step with Ai.css. */
const ITEM_H = 32;
const HEAD_H = 58;
const REST_HEAD_H = 34;

type Row =
  | { kind: "head"; key: string; group: QueueGroup }
  | { kind: "patterns"; key: string; group: QueueGroup }
  | { kind: "item"; key: string; group: QueueGroup; p: TagEvent; pos: number };

/** How many of a set are the AI's and how many imported, in words: «266 dell'AI e 130 importate». */
export function originCounts(items: TagEvent[]): { ai: number; imported: number; text: string } {
  const imported = items.filter((p) => p.origin === "import").length;
  const ai = items.length - imported;
  const text = [ai ? `${ai} dell'AI` : "", imported ? `${imported} ${imported === 1 ? "importata" : "importate"}` : ""].filter(Boolean).join(" e ");
  return { ai, imported, text };
}

/** AI proposals waiting for the analyst: A accept, E accept and edit, X reject, ← → move, Enter play. */
export function ReviewQueue({ proposals, events, benchmark, team, book, canPropose, proposing = false, selectedId, onSelect, onPropose, onRules, onAccept, onReject, onPlay, rankings = null, ranking = false, onWeights, scope = "match", onScope, scopeNote = "", scopeLoading = false, video, suggestions, suggested = 0, onSuggestions, onAcceptPlain }: Props) {
  const generic = useMemo(() => proposals.filter((p) => genericOf(p)).length, [proposals]);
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
  // Thresholds only on what has a score: imported proposals not ranked yet (ai_score null) are never thrown away in bulk.
  const { reliable, doubtful } = bulkTargets(list, THRESHOLD);

  // After accepting or rejecting, move on to the next proposal.
  const next = (from: number) => list[from + 1] ?? list[from - 1] ?? null;

  // Many at once: say how many and whose they are before doing it (one click accepted 396, 266 never looked at).
  const [asking, setAsking] = useState<{ items: TagEvent[]; what: string } | null>(null);
  const acceptMany = (items: TagEvent[], what: string) => {
    if (items.length > CONFIRM_ABOVE) setAsking({ items, what });
    else onAccept(items);
  };
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [menu]);

  // The list is drawn only where it is seen: hundreds of proposals, a few dozen rows on the page.
  const [openPatterns, setOpenPatterns] = useState<Record<string, boolean>>({});
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const rows = useMemo<Row[]>(() => {
    if (!groups) return list.map((p, i) => ({ kind: "item", key: p.id, group: FLAT, p, pos: i }));
    const out: Row[] = [];
    for (const g of groups) {
      out.push({ kind: "head", key: `h:${g.key}`, group: g });
      if (g.ranking && g.ranking.order === "costanti" && openPatterns[g.key]) out.push({ kind: "patterns", key: `p:${g.key}`, group: g });
      g.items.forEach((p, i) => out.push({ kind: "item", key: p.id, group: g, p, pos: i }));
    }
    return out;
  }, [groups, list, openPatterns]);
  const offsets = useMemo(
    () => offsetsOf(rows.map((r) => (r.kind === "item" ? ITEM_H : r.kind === "head" ? (r.group.ranking ? HEAD_H : REST_HEAD_H) : measured[r.key] ?? 40 + 34 * (r.group.ranking?.patterns.length ?? 0)))),
    [rows, measured],
  );
  const listRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 400 });
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const read = () => setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
    read();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [list.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const win = windowOf(offsets, view.top, view.height);

  // The selected proposal stays in view (arrows, accept and reject move the selection).
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || !selectedId) return;
    const row = rowsRef.current.findIndex((r) => r.kind === "item" && r.p.id === selectedId);
    if (row < 0) return;
    const top = scrollToShow(offsetsRef.current, row, el.scrollTop, el.clientHeight);
    if (top !== el.scrollTop) el.scrollTop = top;
  }, [selectedId, by, rankList]);
  // The rows drawn always follow the real scroll position. A scroll made by the code (above), by a list that got
  // shorter or by a change of height (the detail of the selection opening) tells the page only later, with a
  // scroll event: until then the window was the old one and the list could be painted empty. Checked after every
  // render, before the browser paints (declared after the effect that scrolls, so it sees where that one went).
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && (el.scrollTop !== view.top || el.clientHeight !== view.height)) setView({ top: el.scrollTop, height: el.clientHeight });
  });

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

  const minuteOf = (p: TagEvent) => (video && matchMinute(video, p.at ?? p.start)) || formatTime(p.at ?? p.start);
  const selectedGroup = selected ? rows.find((r) => r.kind === "item" && r.p.id === selected.id)?.group ?? null : null;
  const asked = asking ? originCounts(asking.items) : null;

  return (
    <div className="rq">
      {showQuality && (
        <QualityDialog events={events} team={team} book={book} bench={bench.rows} benchLoading={bench.loading} onClose={() => { opened.current++; setShowQuality(false); }} />
      )}
      {asking && asked && (
        <ConfirmDialog
          title={`Accettare ${asking.items.length} proposte?`}
          confirmLabel={`Accetta ${asking.items.length}`}
          confirmTone="primary"
          message={
            <>
              <p className="rq-ask">Stai per accettare <b>{asking.what}</b>: {asked.text}. Diventano tag confermati.</p>
              {asked.ai > 0 && <p className="rq-ask muted">Le proposte dell'AI accettate così non le hai guardate una per una: un momento accettato prende il posto dei tag che copre.</p>}
              <p className="rq-ask muted">Dopo puoi tornare indietro con «Annulla» o ⌘Z.</p>
            </>
          }
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const items = asking.items;
            setAsking(null);
            onAccept(items);
          }}
        />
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
          <select className="select sm rq-by" value={by} onChange={(e) => setBy(e.target.value as By)} aria-label="Ordina">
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
            <span className="muted tabular rq-count">{list.length} da rivedere</span>
            {/* A threshold with nothing under it is not offered («Scarta le 0 < 70%»). */}
            {reliable.length > 0 && (
              <button className="btn ghost sm" onClick={() => acceptMany(reliable, `le ${reliable.length} proposte dell'AI con affidabilità di almeno ${Math.round(THRESHOLD * 100)}%`)} title="Solo proposte dell'AI, per affidabilità: l'ordine delle importate non è un'affidabilità">
                Accetta le {reliable.length} ≥ {Math.round(THRESHOLD * 100)}%
              </button>
            )}
            {doubtful.length > 0 && (
              <button className="btn ghost sm" onClick={() => onReject(doubtful)} title="Solo proposte dell'AI: le importate non si scartano in blocco. Le scartate non vengono riproposte; ⌘Z per annullare">
                Scarta le {doubtful.length} &lt; {Math.round(THRESHOLD * 100)}%
              </button>
            )}
            <div className="rq-more" ref={menuRef} onKeyDown={(e) => { if (e.key === "Escape" && menu) { e.stopPropagation(); setMenu(false); } }}>
              <button className="btn ghost bordered sm icon" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu} aria-label="Altre azioni" title="Altre azioni">
                ⋯
              </button>
              {menu && (
                <div className="rq-menu" role="menu">
                  <button role="menuitem" className="rq-menu-item" autoFocus onClick={() => { setMenu(false); acceptMany(list, `tutte le ${list.length} proposte in elenco`); }}>
                    Accetta tutte le {list.length}…
                    <span className="muted">{originCounts(list).text}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
          {generic > 0 && (
            <p className="rq-subphases muted" role="status">
              {suggested > 0 && onSuggestions ? (
                <>
                  <button className="btn sm" onClick={onSuggestions} title="Contropiede o consolidamento, riaggressione, ripiegamento o temporeggiamento: dal tracking, con le regole di questa gara. Le clip restano da accettare; si annulla con ⌘Z">
                    Applica le sottofasi suggerite ({suggested})
                  </button>{" "}
                  {generic} transizioni senza sottofase in coda.
                </>
              ) : canPropose ? (
                `${generic} transizioni senza sottofase: il tracking non basta per suggerirla (palla o giocatori non visti).`
              ) : (
                `${generic} transizioni senza sottofase (contropiede, riaggressione…): con la pre-analisi AI la suggerisce il tracking; senza restano generiche.`
              )}
            </p>
          )}
          {by === "importance" && (
            <div className="rq-rank">
              <div className="rq-toggle" role="group" aria-label="Lista">
                <button className={`btn sm${rankList === "strengths" ? " on" : ""}`} aria-pressed={rankList === "strengths"} onClick={() => setRankList("strengths")} title="Situazioni che si ripetono e funzionano: ricorrenza × efficacia">
                  Punti di forza
                </button>
                <button className={`btn sm${rankList === "weaknesses" ? " on" : ""}`} aria-pressed={rankList === "weaknesses"} onClick={() => setRankList("weaknesses")} title="Situazioni che si ripetono e non funzionano: ricorrenza × (1 − efficacia)">
                  Punti deboli
                </button>
              </div>
              {onScope && (
                <div className="rq-toggle" role="group" aria-label="Costanti calcolate su">
                  <button className={`btn sm${scope === "match" ? " on" : ""}`} aria-pressed={scope === "match"} onClick={() => onScope("match")} title="Situazioni ricorrenti cercate in questa gara">
                    Questa gara
                  </button>
                  <button className={`btn sm${scope === "team" ? " on" : ""}`} aria-pressed={scope === "team"} onClick={() => onScope("team")} title="Situazioni ricorrenti cercate anche nelle altre gare della squadra in MatchMind: in elenco restano solo le proposte di questa">
                    Ultime gare
                  </button>
                </div>
              )}
              {ranking && !scopeLoading && <span className="muted">Calcolo l'ordine…</span>}
              {!ranking && !rankings && <span className="muted">Ordine non disponibile: serve la pre-analisi AI.</span>}
              {!ranking && rankings && needsTracking(rankings) && (
                <p className="rq-scope muted" role="status">{NEEDS_TRACKING}: per ora l'ordine viene dai soli esiti dei tuoi tag. Avvia la pre-analisi (scheda AI) per l'ordine completo.</p>
              )}
              {scope === "team" && scopeNote && (
                <p className="rq-scope muted" role="status">{scopeLoading && <span className="spinner rq-spin" />}{scopeNote}</p>
              )}
            </div>
          )}
          <div className="rq-list" ref={listRef} onScroll={(e) => { const el = e.currentTarget; setView({ top: el.scrollTop, height: el.clientHeight }); }}>
            <div style={{ height: win.before }} />
            {rows.slice(win.first, win.last + 1).map((row) => {
              const g = row.group;
              if (row.kind === "head") {
                return (
                  <GroupHead
                    key={row.key}
                    group={g}
                    team={team}
                    book={book}
                    list={rankList}
                    n={firstN[g.key] ?? 5}
                    onN={(n) => setFirstN({ ...firstN, [g.key]: n })}
                    onAccept={(items) => acceptMany(items, `le prime ${items.length} di questo codice`)}
                    open={!!openPatterns[g.key]}
                    onOpen={() => setOpenPatterns((o) => ({ ...o, [g.key]: !o[g.key] }))}
                  />
                );
              }
              if (row.kind === "patterns") {
                return <Patterns key={row.key} group={g} list={rankList} onHeight={(h) => setMeasured((m) => (m[row.key] === h ? m : { ...m, [row.key]: h }))} />;
              }
              const p = row.p;
              const r = readEvent(p, team, book);
              const info = r.momento ? MOMENTO_INFO[r.momento] : null;
              const score = Math.round((p.ai_score ?? 0) * 100);
              const isSel = p.id === selectedId;
              const ranked = !!g.ranking;
              // Imported proposals have no reliability: their place in the list, what the clip did and how well.
              const imported = p.origin === "import";
              const figure = g.figures?.[p.id];
              // One place everywhere (row, detail, the tag once accepted): the one of the ranking, not the row's.
              const why = ranked ? parseImportanceReason(p.ai_reason) : null;
              const outcome = clipOutcome(why?.clip);
              // An AI phase measured close to a threshold of the rules: it could as well be the phase next to it.
              const edges = imported ? [] : phaseEdges(p.ai_reason);
              const sub = suggestions?.get(p.id)?.phase;
              return (
                <div key={row.key} className={`rq-item${isSel ? " selected" : ""}`} onClick={() => onSelect(p)} onDoubleClick={() => onPlay(p)}>
                  {ranked ? (
                    <>
                      <span className="rq-rankno tabular" title="Posto tra le clip di questo codice">{why?.position ?? row.pos + 1}</span>
                      <span className="rq-minute tabular" title={`${formatTime(p.start)}–${formatTime(p.end)}`}>{minuteOf(p)}</span>
                      <span className="rq-name">{outcome || r.name}</span>
                      <Effectiveness value={figure?.E ?? null} />
                    </>
                  ) : (
                    <>
                      {info && <span className="rq-chip" style={{ color: info.color, borderColor: info.color }}>{info.label}</span>}
                      <b className="rq-name">{r.name}</b>
                      {sub && <span className="rq-sub muted" title="Sottofase suggerita dal tracking">→ {SUBPHASE_NAME[sub]}</span>}
                      {edges.length > 0 && (
                        <span className="rq-edge" title={`Al limite tra ${edges.map((x) => `${x.between[0]} e ${x.between[1]}`).join(", ")}: guardala prima di accettarla`}>≈</span>
                      )}
                      <span className="muted tabular rq-times">{formatTime(p.start)}–{formatTime(p.end)}</span>
                      {imported ? (
                        <span className="rq-eff tabular muted" title="Non ancora ordinata">–</span>
                      ) : p.ai_score == null ? (
                        <span className="rq-score tabular muted" title="Senza affidabilità">–</span>
                      ) : (
                        <span className={`rq-score tabular${score >= 70 ? " ok" : score >= 50 ? " mid" : " low"}`} title="Affidabilità">{score}%</span>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            <div style={{ height: win.after }} />
          </div>
          {selected && (
            <Detail
              p={selected}
              name={readEvent(selected, team, book).name}
              ranked={!!selectedGroup?.ranking}
              list={rankList}
              suggestion={genericOf(selected) ? suggestions?.get(selected.id) : undefined}
              generic={!!genericOf(selected)}
              analysed={canPropose}
              onAcceptPlain={onAcceptPlain ? () => { onAcceptPlain([selected]); onSelect(next(index)); } : undefined}
              onAccept={() => { onAccept([selected]); onSelect(next(index)); }}
              onEdit={() => onAccept([selected], true)}
              onReject={() => { onReject([selected]); onSelect(next(index)); }}
              onPlay={() => onPlay(selected)}
            />
          )}
          <p className="muted rq-keys">← → scorri · A accetta · E accetta e modifica · X scarta · Invio riproduci</p>
        </>
      )}
    </div>
  );
}

const FLAT: QueueGroup = { key: "_all", ranking: null, items: [], figures: {} };

/** Effectiveness of a clip as a small bar and its figure; a dash when it was not read. */
function Effectiveness({ value }: { value: number | null }) {
  if (value === null) return <span className="rq-eff tabular muted" title="Efficacia non letta">–</span>;
  const pct = Math.round(value * 100);
  return (
    <span className="rq-eff tabular" title="Efficacia di questa clip (esito, progressione, avversari superati). Non è l'affidabilità dell'AI: i tag importati sono tuoi.">
      <i className="rq-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></i>
      {pct}%
    </span>
  );
}

interface DetailProps {
  p: TagEvent;
  name: string;
  ranked: boolean;
  list: RankList;
  onAccept: () => void;
  onEdit: () => void;
  onReject: () => void;
  onPlay: () => void;
  /** A generic transition: what the tracking suggests for it (undefined without analysis). */
  generic?: boolean;
  suggestion?: Suggestion;
  analysed?: boolean;
  onAcceptPlain?: () => void;
}

/** The selected proposal, always in the same place under the list: why it is there and what to do with it. */
function Detail({ p, name, ranked, list, onAccept, onEdit, onReject, onPlay, generic = false, suggestion, analysed = false, onAcceptPlain }: DetailProps) {
  const parts = ranked ? parseImportanceReason(p.ai_reason) : null;
  return (
    <div className="rq-detail">
      <div className="rq-line">
        <b className="rq-name">{name}</b>
        {parts && <span className="muted">{parts.position}ª tra i {list === "strengths" ? "punti di forza" : "punti deboli"}</span>}
        <span className="muted tabular rq-times">{formatTime(p.start)}–{formatTime(p.end)}</span>
      </div>
      {parts ? (
        <dl className="rq-why">
          <dt>Situazione</dt>
          <dd>{parts.pattern || parts.title}{parts.pattern && <span className="muted"> · {parts.title.toLowerCase()}</span>}</dd>
          {parts.recurs && (
            <>
              <dt>Si ripete</dt>
              <dd>{parts.recurs}</dd>
            </>
          )}
          <dt>Questa clip</dt>
          <dd>{parts.clip}{parts.chosen !== null && <span className="muted"> · dalle tue scelte {Math.round(parts.chosen * 100)}%</span>}</dd>
        </dl>
      ) : (
        p.ai_reason && <p className="rq-reason muted">{p.ai_reason}</p>
      )}
      {generic && (
        <p className="rq-suggestion" role="status">
          {suggestion?.phase ? (
            <>
              <b>Sottofase suggerita: {SUBPHASE_NAME[suggestion.phase]}</b> — {suggestion.reason}
              <span className="muted"> · sicurezza {Math.round(suggestion.confidence * 100)}%</span>
            </>
          ) : suggestion ? (
            <span className="muted">Resta generica: {suggestion.reason}.</span>
          ) : (
            <span className="muted">{analysed ? "Resta generica: nessuna sottofase suggerita." : "Transizione generica: la sottofase si può suggerire solo con la pre-analisi AI."}</span>
          )}
        </p>
      )}
      <div className="rq-actions">
        <button className="btn sm primary" onClick={onAccept}>{suggestion?.phase ? `Accetta come ${SUBPHASE_NAME[suggestion.phase]} (A)` : "Accetta (A)"}</button>
        {suggestion?.phase && onAcceptPlain && <button className="btn sm" onClick={onAcceptPlain} title="Accetta senza la sottofase suggerita">Tieni generica</button>}
        <button className="btn sm" onClick={onEdit}>Modifica (E)</button>
        <button className="btn sm" onClick={onReject}>Scarta (X)</button>
        <button className="btn ghost sm" onClick={onPlay}>▶ (Invio)</button>
      </div>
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
  open: boolean;
  onOpen: () => void;
}

/** One code of the queue by importance: name, «Accetta le prime N» and the way to its recurring situations. */
function GroupHead({ group, team, book, list, n, onN, onAccept, open, onOpen }: GroupHeadProps) {
  const r = group.ranking;
  // What is not ranked: AI proposals, or imported ones waiting for the pre-analysis (they are the analyst's, not the AI's).
  const imported = group.items.filter((p) => p.origin === "import").length;
  const name = r ? readEvent(group.items[0], team, book).name : imported === group.items.length ? "Tag importati (non ordinati)" : imported ? "Altre proposte" : "Altre proposte (AI)";
  const take = Math.max(1, Math.min(group.items.length, n));
  const count = r?.patterns.length ?? 0;
  return (
    <div className={`rq-group-head${r ? "" : " rest"}`}>
      <div className="rq-line">
        <b className="rq-name">{name}</b>
        <span className="muted tabular">{group.items.length}</span>
        {r && (
          <span className="rq-firstn">
            <button className="btn ghost sm" onClick={() => onAccept(group.items.slice(0, take))} title={`Le prime nell'ordine dei ${list === "strengths" ? "punti di forza" : "punti deboli"}`}>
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
      {r && r.order !== "costanti" && r.orderNote ? (
        // No recurring situations to open: what the order of this code comes from, in words.
        <p className="rq-order-note muted" title={r.orderNote}>
          {/* The need for the pre-analysis is said once, above the list. */}
          {r.orderNote.replace(`${NEEDS_TRACKING}: `, "").replace(/^./, (c) => c.toUpperCase())}{r.order === "efficacia" ? ` · efficacia media ${Math.round(r.mean * 100)}%` : ""}
        </p>
      ) : r && (
        <button className="rq-patterns-toggle muted" onClick={onOpen} aria-expanded={open} disabled={!count}>
          <span aria-hidden="true">{count ? (open ? "▾" : "▸") : "·"}</span>{" "}
          {count ? `${count} ${count === 1 ? "situazione ricorrente" : "situazioni ricorrenti"}` : r.code === "rigore" || r.code === "calcio_inizio" ? "Ordinate solo per efficacia" : "Nessuna situazione ricorrente"}
          {r.matches > 1 ? ` in ${r.matches} partite` : ""} · efficacia media {Math.round(r.mean * 100)}%
        </button>
      )}
    </div>
  );
}

/** The recurring situations of a code, opened from its head: a row of the list like the others, as tall as its text. */
function Patterns({ group, list, onHeight }: { group: QueueGroup; list: RankList; onHeight: (h: number) => void }) {
  const r = group.ranking!;
  const patterns = [...r.patterns].sort((a, b) => (list === "strengths" ? b.strength - a.strength : b.weakness - a.weakness));
  const el = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (el.current) onHeight(el.current.offsetHeight + 4);
  });
  return (
    <ul className="rq-patterns" ref={el}>
      {patterns.map((p) => (
        <li key={p.index}>
          <span>{p.description}</span>
          <span className="muted tabular">
            {" "}· {p.size} volte{recurrenceText(p)}{p.matchesAll > 1 ? ` (${p.here} in questa)` : ""} · efficacia {Math.round(p.effectiveness * 100)}% · {p.successText}
          </span>
        </li>
      ))}
    </ul>
  );
}
