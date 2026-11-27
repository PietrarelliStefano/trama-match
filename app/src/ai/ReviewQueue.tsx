/**
 * «Rivedere» in Analisi: one list of the confirmed tags and the proposals (AI and imported) of the video on screen.
 * Chips by origin (Confermati / Proposte AI / Importati, combinable, with counts), phase or code, text, and order
 * (tempo / affidabilità / importanza: the imported proposals grouped per code, with «Punti di forza / deboli»).
 * What is listed and in which order is pure logic in analysis/reviewList.ts; the rows are drawn only where they are
 * seen (lib/virtualList.ts). Keys: ↑ ↓ every item, ← → the proposals, A accept, E accept and edit, X reject,
 * Enter play. A confirmed tag selected opens the inspector of the page; a proposal its detail under the list.
 */
import { ArrowDown, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, Ellipsis, Play, Star } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TagEvent, TeamSide, Video } from "../api/types";
import { FLAGS, MOMENTO_INFO, type Codebook, type Momento } from "../analysis/codebook";
import { matchMinute } from "../analysis/derive";
import { readEvent, zoneName } from "../analysis/perspective";
import {
  afterDecision, arrange, codeOptions, facetCounts, FACET_LABEL, FACETS, filterItems, isProposal, localStore, ORDER_LABEL,
  readReviewPrefs, reviewItems, stepProposal, stepSelection, writeReviewPrefs,
  type Facet, type ReviewFilter, type ReviewGroup, type ReviewItem, type ReviewOrder,
} from "../analysis/reviewList";
import { ConfirmDialog } from "../components/Dialog";
import { formatTime } from "../lib/format";
import { isTyping } from "../lib/keys";
import { offsetsOf, scrollToShow, windowOf } from "../lib/virtualList";
import { NEEDS_TRACKING, needsTracking, parseImportanceReason, recurrenceText, type CodeRanking, type RankList } from "./patterns";
import { phaseEdges } from "./proposals";
import { clipOutcome, rankFigures } from "./reasonParts";
import { genericOf, genericWords, SUBPHASE_NAME, type Suggestion } from "./refinePhases";
import { bulkTargets } from "./review";

interface Props {
  /** Every item of the video on screen: tags and proposals (the rejected ones are left out here). */
  events: TagEvent[];
  team: TeamSide;
  book: Codebook;
  /** The analysis is ready: proposals can be made. */
  canPropose: boolean;
  /** Proposals being computed. */
  proposing?: boolean;
  /** The selected item: a tag (its inspector is open) or a proposal (its detail is under the list). */
  selectedId: string | null;
  onSelect: (ev: TagEvent | null) => void;
  /** Makes the AI proposals (offered when there is nothing to review). */
  onPropose: () => void;
  /** Opens «Impostazioni AI» (pre-analysis, rules, weights…). */
  onSettings: () => void;
  onAccept: (items: TagEvent[], edit?: boolean) => void;
  onReject: (items: TagEvent[]) => void;
  onPlay: (items: TagEvent[]) => void;
  /** Ranking of the imported proposals per code (patterns.ts), null while not computed. */
  rankings?: CodeRanking[] | null;
  /** The ranking is being computed. */
  ranking?: boolean;
  /** Patterns from this match only, or from the team's last matches too (only this match is listed either way). */
  scope?: RankScope;
  onScope?: (scope: RankScope) => void;
  /** What is known of the other matches: being read, how many, none. */
  scopeNote?: string;
  scopeLoading?: boolean;
  /** The video on screen, for the minute of play on the rows (without it, the video time). */
  video?: Pick<Video, "part" | "kickoff_offset" | "second_half">;
  /** Generic phases (imported «Transizione+/-», «Sviluppo») and the sub-phase the tracking suggests, by tag id. */
  suggestions?: Map<string, Suggestion>;
  /** How many tags of the video (proposed or accepted) have a suggested sub-phase to apply. */
  suggested?: number;
  /** Gives every generic phase of the video its suggested sub-phase, without accepting anything. */
  onSuggestions?: () => void;
  /** Accepts as they are, without the suggested sub-phase (onAccept applies it). */
  onAcceptPlain?: (items: TagEvent[]) => void;
}

export type RankScope = "match" | "team";

const THRESHOLD = 0.7;
/** Above this many proposals, accepting (or rejecting) them in one go asks first. */
export const CONFIRM_ABOVE = 20;

/** Heights of the rows of the list (they include the 4 px between rows): keep in step with Ai.css. */
const ITEM_H = 32;
const HEAD_H = 58;
const REST_HEAD_H = 34;

type Row =
  | { kind: "head"; key: string; group: ReviewGroup }
  | { kind: "patterns"; key: string; group: ReviewGroup }
  | { kind: "item"; key: string; group: ReviewGroup; item: ReviewItem; pos: number };

/** How many of a set are the AI's and how many imported, in words: «266 dell'AI e 130 importate». */
export function originCounts(items: TagEvent[]): { ai: number; imported: number; text: string } {
  const imported = items.filter((p) => p.origin === "import").length;
  const ai = items.length - imported;
  const text = [ai ? `${ai} dell'AI` : "", imported ? `${imported} ${imported === 1 ? "importata" : "importate"}` : ""].filter(Boolean).join(" e ");
  return { ai, imported, text };
}

const FACET_HINT: Record<Facet, string> = {
  confirmed: "I tuoi tag: fatti con la pulsantiera o proposte accettate",
  ai: "Proposte dell'AI dalla pre-analisi, da accettare o scartare",
  import: "Proposte importate (Sportscode, dati esterni): i tagli sono quelli del file",
};

export function ReviewQueue({ events, team, book, canPropose, proposing = false, selectedId, onSelect, onPropose, onSettings, onAccept, onReject, onPlay, rankings = null, ranking = false, scope = "match", onScope, scopeNote = "", scopeLoading = false, video, suggestions, suggested = 0, onSuggestions, onAcceptPlain }: Props) {
  const items = useMemo(() => reviewItems(events, team, book), [events, team, book]);
  const hasImports = items.some((x) => x.facet === "import");
  const genericKinds = useMemo(() => items.filter((x) => isProposal(x.ev)).map((x) => genericOf(x.ev)).filter(Boolean), [items]);
  const generic = genericKinds.length;
  const genericText = genericWords(genericKinds);

  // Chips and order as last left on this computer; the order chooses itself until the analyst picks one.
  const [prefs] = useState(() => readReviewPrefs(localStore()));
  const [facets, setFacets] = useState<ReadonlySet<Facet>>(() => new Set(prefs.facets));
  const [order, setOrder] = useState<ReviewOrder | null>(prefs.order);
  const by: ReviewOrder = order === "importance" && !hasImports ? "time" : order ?? (hasImports ? "importance" : "time");
  useEffect(() => writeReviewPrefs(localStore(), { facets: FACETS.filter((f) => facets.has(f)), order }), [facets, order]);
  // Imported proposals arriving (Sportscode): the list shows them, in their order of importance, once.
  const sawImports = useRef(hasImports);
  useEffect(() => {
    if (hasImports && !sawImports.current) {
      setOrder("importance");
      setFacets((f) => new Set([...f, "import"]));
    }
    sawImports.current = hasImports;
  }, [hasImports]);
  const toggleFacet = (f: Facet) =>
    setFacets((cur) => {
      const next = new Set(cur);
      if (next.has(f)) next.delete(f);
      else next.add(f);
      return next.size ? next : cur; // never an empty list by chips alone
    });

  const [filter, setFilter] = useState<ReviewFilter>("");
  const [query, setQuery] = useState("");
  const [rankList, setRankList] = useState<RankList>("strengths");
  const [firstN, setFirstN] = useState<Record<string, number>>({});

  const counts = useMemo(() => facetCounts(items, filter, query), [items, filter, query]);
  const codes = useMemo(() => codeOptions(items), [items]);
  // A code filter whose code is gone (all accepted elsewhere, another video): back to everything.
  useEffect(() => {
    if (filter.startsWith("code:") && !codes.some((c) => c.value === filter)) setFilter("");
  }, [codes, filter]);
  const shown = useMemo(() => filterItems(items, facets, filter, query), [items, facets, filter, query]);
  const groups = useMemo(() => arrange(shown, by, rankings, rankList), [shown, by, rankings, rankList]);
  const flat = useMemo(() => groups.flatMap((g) => g.items.map((x) => x.ev)), [groups]);
  const proposalsShown = useMemo(() => flat.filter(isProposal), [flat]);
  const selected = selectedId ? flat.find((e) => e.id === selectedId) ?? null : null;
  const selectedProposal = selected && isProposal(selected) ? selected : null;
  // Thresholds only on what has a score: imported proposals are never accepted or thrown away at a threshold.
  const { reliable, doubtful } = bulkTargets(proposalsShown, THRESHOLD);

  // Many at once: say how many and whose they are before doing it (one click accepted 396, 266 never looked at).
  const [asking, setAsking] = useState<{ items: TagEvent[]; what: string; reject?: boolean } | null>(null);
  const acceptMany = (list: TagEvent[], what: string) => {
    if (list.length > CONFIRM_ABOVE) setAsking({ items: list, what });
    else onAccept(list);
  };
  const rejectMany = (list: TagEvent[], what: string) => {
    if (list.length > CONFIRM_ABOVE) setAsking({ items: list, what, reject: true });
    else onReject(list);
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

  // The list is drawn only where it is seen: hundreds of items, a few dozen rows on the page.
  const [openPatterns, setOpenPatterns] = useState<Record<string, boolean>>({});
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const g of groups) {
      if (g.kind !== "flat") out.push({ kind: "head", key: `h:${g.key}`, group: g });
      if (g.ranking && g.ranking.order === "costanti" && openPatterns[g.key]) out.push({ kind: "patterns", key: `p:${g.key}`, group: g });
      g.items.forEach((item, i) => out.push({ kind: "item", key: item.ev.id, group: g, item, pos: i }));
    }
    return out;
  }, [groups, openPatterns]);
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
  }, [shown.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const win = windowOf(offsets, view.top, view.height);

  // The selected item stays in view (arrows, accept and reject move the selection).
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || !selectedId) return;
    const row = rowsRef.current.findIndex((r) => r.kind === "item" && r.item.ev.id === selectedId);
    if (row < 0) return;
    const top = scrollToShow(offsetsRef.current, row, el.scrollTop, el.clientHeight);
    if (top !== el.scrollTop) el.scrollTop = top;
  }, [selectedId, by, rankList]);
  // The rows drawn always follow the real scroll position. A scroll made by the code (above), by a list that got
  // shorter or by a change of height (the detail of the selection opening) tells the page only later, with a
  // scroll event: until then the window was the old one and the list could be painted empty. Checked after every
  // render, before the browser paints (declared after the effect that scrolls, so it sees where that one went).
  // No dependency list on purpose: the state changes only when the real scroll differs, so it settles in one pass.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && (el.scrollTop !== view.top || el.clientHeight !== view.height)) setView({ top: el.scrollTop, height: el.clientHeight });
  });

  // Captured on the window before the player: ↑ ↓ every item, ← → the proposals; A E X Enter on the selected
  // proposal (with a tag selected, or none, the letters tag as in «Taggare»).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector(".scrim")) return;
      const take = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      if (e.code === "ArrowUp" || e.code === "ArrowDown" || e.code === "ArrowLeft" || e.code === "ArrowRight") {
        // ⇧ + arrow stays the player's (10 s); arrows on a list of choices or a slider move that control.
        const el = e.target as HTMLElement | null;
        if (e.shiftKey || (el && (el.tagName === "SELECT" || (el as HTMLInputElement).type === "range"))) return;
        const dir = e.code === "ArrowDown" || e.code === "ArrowRight" ? 1 : -1;
        if (e.code === "ArrowUp" || e.code === "ArrowDown") {
          const i = stepSelection(flat.map((x) => x.id), selectedId, dir);
          if (i === null) return;
          take();
          if (flat[i].id !== selectedId) onSelect(flat[i]);
          return;
        }
        const p = stepProposal(flat, selectedId, dir);
        if (!p) return;
        take();
        if (p.id !== selectedId) onSelect(p);
        return;
      }
      if (!selectedProposal || e.shiftKey) return;
      const p = selectedProposal;
      if (e.code === "KeyA" || e.code === "KeyE") {
        take();
        const nextOne = afterDecision(flat, p.id);
        onAccept([p], e.code === "KeyE");
        if (e.code === "KeyA") onSelect(nextOne);
      } else if (e.code === "KeyX") {
        take();
        const nextOne = afterDecision(flat, p.id);
        onReject([p]);
        onSelect(nextOne);
      } else if (e.code === "Enter") {
        take();
        onPlay([p]);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const minuteOf = (p: TagEvent) => (video && matchMinute(video, p.at ?? p.start)) || formatTime(p.at ?? p.start);
  const selectedGroup = selectedProposal ? rows.find((r) => r.kind === "item" && r.item.ev.id === selectedProposal.id)?.group ?? null : null;
  const asked = asking ? originCounts(asking.items) : null;
  const resetFilters = () => {
    setFacets(new Set(FACETS));
    setFilter("");
    setQuery("");
  };

  return (
    <div className="rq">
      {asking && asked && (
        <ConfirmDialog
          title={asking.reject ? `Scartare ${asking.items.length} proposte?` : `Accettare ${asking.items.length} proposte?`}
          confirmLabel={asking.reject ? `Scarta ${asking.items.length}` : `Accetta ${asking.items.length}`}
          confirmTone={asking.reject ? "danger" : "primary"}
          message={
            asking.reject ? (
              <>
                <p className="rq-ask">Stai per scartare <b>{asking.what}</b>. Le scartate non vengono riproposte.</p>
                <p className="rq-ask muted">Dopo puoi tornare indietro con «Annulla» o ⌘Z.</p>
              </>
            ) : (
              <>
                <p className="rq-ask">Stai per accettare <b>{asking.what}</b>: {asked.text}. Diventano tag confermati.</p>
                {asked.ai > 0 && <p className="rq-ask muted">Le proposte dell'AI accettate così non le hai guardate una per una: un momento accettato prende il posto dei tag che copre.</p>}
                <p className="rq-ask muted">Dopo puoi tornare indietro con «Annulla» o ⌘Z.</p>
              </>
            )
          }
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const list = asking.items;
            const reject = asking.reject;
            setAsking(null);
            if (reject) onReject(list);
            else onAccept(list);
          }}
        />
      )}
      {!items.length ? (
        <div className="rq-empty">
          <p className="muted">
            {canPropose
              ? "Niente da rivedere: nessun tag e nessuna proposta in questo video. L'AI propone possesso, transizioni e fasi (costruzione, sviluppo, pressing, blocco) dove non hai ancora taggato."
              : "Niente da rivedere: nessun tag e nessuna proposta in questo video. Con la pre-analisi AI qui arrivano le proposte da confermare; i tag importati da Sportscode arrivano da Gara › Dati esterni."}
          </p>
          <div className="rq-empty-actions">
            {canPropose ? (
              <button className="btn sm primary" onClick={onPropose} disabled={proposing}>{proposing ? "Calcolo le proposte…" : "Proponi i tag"}</button>
            ) : (
              <button className="btn sm primary" onClick={onSettings}>Impostazioni AI…</button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="rq-facets" role="group" aria-label="Mostra">
            {FACETS.map((f) => {
              const on = facets.has(f);
              return (
                <button
                  key={f}
                  className={`rq-facet f-${f}${on ? " on" : ""}`}
                  aria-pressed={on}
                  onClick={() => toggleFacet(f)}
                  onDoubleClick={() => setFacets(new Set([f]))}
                  title={`${FACET_HINT[f]}. Clic: mostra o nascondi · doppio clic: solo questi`}
                >
                  {FACET_LABEL[f]} <span className="tabular">{counts[f]}</span>
                </button>
              );
            })}
          </div>
          <div className="rq-head">
            <select className="select sm rq-filter" value={filter} onChange={(e) => setFilter(e.target.value as ReviewFilter)} aria-label="Filtra per fase o codice">
              <option value="">Tutte le fasi e i codici</option>
              <optgroup label="Fasi">
                {(Object.keys(MOMENTO_INFO) as Momento[]).map((m) => (
                  <option key={m} value={m}>{MOMENTO_INFO[m].long}</option>
                ))}
                <option value="EV">Solo eventi</option>
                <option value="FLAG">Segnalati ★</option>
              </optgroup>
              <optgroup label="Codici">
                {codes.map((c) => (
                  <option key={c.value} value={c.value}>{c.momento ? `${c.momento} · ` : ""}{c.name} ({c.n})</option>
                ))}
              </optgroup>
            </select>
            <select className="select sm rq-by" value={by} onChange={(e) => setOrder(e.target.value as ReviewOrder)} aria-label="Ordina" title="Per importanza: le proposte importate per codice (punti di forza o deboli), poi i tag confermati">
              <option value="time">{ORDER_LABEL.time}</option>
              <option value="score">{ORDER_LABEL.score}</option>
              {hasImports && <option value="importance">{ORDER_LABEL.importance}</option>}
            </select>
            <input className="input sm rq-search" placeholder="Cerca" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Cerca nel nome, nell'esito o nella nota" />
          </div>
          <div className="rq-bulk">
            <span className="muted tabular rq-count">
              {shown.length} in elenco{proposalsShown.length ? ` · ${proposalsShown.length} da rivedere` : ""}
            </span>
            <button className="btn ghost sm" onClick={() => onPlay(flat)} disabled={!flat.length} title="Riproduci in sequenza le clip in elenco, nell'ordine dell'elenco">
              <Icon icon={Play} /> Riproduci
            </button>
            <div className="rq-more" ref={menuRef} onKeyDown={(e) => { if (e.key === "Escape" && menu) { e.stopPropagation(); setMenu(false); } }}>
              <button className="btn ghost bordered sm icon" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu} aria-label="Azioni sulle proposte in elenco" title="Azioni sulle proposte in elenco">
                <Icon icon={Ellipsis} />
              </button>
              {menu && (
                <div className="rq-menu" role="menu">
                  {/* A threshold with nothing under it is not offered («Scarta le 0 < 70%»). */}
                  {reliable.length > 0 && (
                    <button role="menuitem" className="rq-menu-item" autoFocus onClick={() => { setMenu(false); acceptMany(reliable, `le ${reliable.length} proposte dell'AI con affidabilità di almeno ${Math.round(THRESHOLD * 100)}%`); }}>
                      Accetta le {reliable.length} dell'AI ≥ {Math.round(THRESHOLD * 100)}%
                      <span className="muted">Solo proposte dell'AI: l'ordine delle importate non è un'affidabilità</span>
                    </button>
                  )}
                  {doubtful.length > 0 && (
                    <button role="menuitem" className="rq-menu-item" onClick={() => { setMenu(false); rejectMany(doubtful, `le ${doubtful.length} proposte dell'AI con affidabilità sotto il ${Math.round(THRESHOLD * 100)}%`); }}>
                      Scarta le {doubtful.length} dell'AI &lt; {Math.round(THRESHOLD * 100)}%
                      <span className="muted">Le importate non si scartano in blocco</span>
                    </button>
                  )}
                  {proposalsShown.length > 0 ? (
                    <button role="menuitem" className="rq-menu-item" autoFocus={!reliable.length} onClick={() => { setMenu(false); acceptMany(proposalsShown, `tutte le ${proposalsShown.length} proposte in elenco`); }}>
                      Accetta tutte le {proposalsShown.length} in elenco…
                      <span className="muted">{originCounts(proposalsShown).text}</span>
                    </button>
                  ) : (
                    <p className="rq-menu-item muted" role="menuitem" aria-disabled="true">Nessuna proposta in elenco</p>
                  )}
                </div>
              )}
            </div>
          </div>
          {generic > 0 && (
            <p className="rq-subphases muted" role="status">
              {suggested > 0 && onSuggestions ? (
                <>
                  <button className="btn sm" onClick={onSuggestions} title="Contropiede o consolidamento, riaggressione, ripiegamento o temporeggiamento, sviluppo medio o alto: dal tracking, con le regole di questa gara. Le clip restano da accettare; si annulla con ⌘Z">
                    Applica le sottofasi suggerite ({suggested})
                  </button>{" "}
                  {genericText} senza sottofase in coda.
                </>
              ) : canPropose ? (
                `${genericText} senza sottofase: il tracking non basta per suggerirla (palla o giocatori non visti).`
              ) : (
                `${genericText} senza sottofase (contropiede, riaggressione, sviluppo medio o alto…): con la pre-analisi AI la suggerisce il tracking; senza restano generiche.`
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
                  <button className={`btn sm${scope === "team" ? " on" : ""}`} aria-pressed={scope === "team"} onClick={() => onScope("team")} title="Situazioni ricorrenti cercate anche nelle altre gare della squadra in Trama Match: in elenco restano solo le proposte di questa">
                    Ultime gare
                  </button>
                </div>
              )}
              {ranking && !scopeLoading && <span className="muted">Calcolo l'ordine…</span>}
              {!ranking && !rankings && <span className="muted">Ordine non disponibile: serve la pre-analisi AI.</span>}
              {!ranking && rankings && needsTracking(rankings) && (
                <p className="rq-scope muted" role="status">{NEEDS_TRACKING}: per ora l'ordine viene dai soli esiti dei tuoi tag. Avvia la pre-analisi (<button className="rq-link" onClick={onSettings}>Impostazioni AI</button>) per l'ordine completo.</p>
              )}
              {scope === "team" && scopeNote && (
                <p className="rq-scope muted" role="status">{scopeLoading && <span className="spinner rq-spin" />}{scopeNote}</p>
              )}
            </div>
          )}
          {!shown.length ? (
            <div className="rq-empty">
              <p className="muted">Niente con questi filtri.</p>
              <div className="rq-empty-actions"><button className="btn sm" onClick={resetFilters}>Mostra tutto</button></div>
            </div>
          ) : (
            <div className="rq-list" ref={listRef} onScroll={(e) => { const el = e.currentTarget; setView({ top: el.scrollTop, height: el.clientHeight }); }}>
              <div style={{ height: win.before }} />
              {rows.slice(win.first, win.last + 1).map((row) => {
                const g = row.group;
                if (row.kind === "head") {
                  if (g.kind === "confirmed") {
                    return (
                      <div key={row.key} className="rq-group-head rest">
                        <div className="rq-line"><b className="rq-name">Tag confermati</b><span className="muted tabular">{g.items.length}</span></div>
                      </div>
                    );
                  }
                  return (
                    <GroupHead
                      key={row.key}
                      group={g}
                      team={team}
                      book={book}
                      list={rankList}
                      n={firstN[g.key] ?? 5}
                      onN={(n) => setFirstN({ ...firstN, [g.key]: n })}
                      onAccept={(list) => acceptMany(list, `le prime ${list.length} di questo codice`)}
                      open={!!openPatterns[g.key]}
                      onOpen={() => setOpenPatterns((o) => ({ ...o, [g.key]: !o[g.key] }))}
                    />
                  );
                }
                if (row.kind === "patterns") {
                  return <Patterns key={row.key} group={g} list={rankList} onHeight={(h) => setMeasured((m) => (m[row.key] === h ? m : { ...m, [row.key]: h }))} />;
                }
                return (
                  <ItemRow
                    key={row.key}
                    item={row.item}
                    group={g}
                    pos={row.pos}
                    selected={row.item.ev.id === selectedId}
                    minute={minuteOf(row.item.ev)}
                    team={team}
                    byImportance={by === "importance"}
                    suggestion={suggestions?.get(row.item.ev.id)}
                    onSelect={onSelect}
                    onPlay={onPlay}
                  />
                );
              })}
              <div style={{ height: win.after }} />
            </div>
          )}
          {selectedProposal && (
            <Detail
              p={selectedProposal}
              name={readEvent(selectedProposal, team, book).name}
              ranked={!!selectedGroup?.ranking}
              list={rankList}
              suggestion={genericOf(selectedProposal) ? suggestions?.get(selectedProposal.id) : undefined}
              generic={!!genericOf(selectedProposal)}
              analysed={canPropose}
              onAcceptPlain={onAcceptPlain ? () => { const n = afterDecision(flat, selectedProposal.id); onAcceptPlain([selectedProposal]); onSelect(n); } : undefined}
              onAccept={() => { const n = afterDecision(flat, selectedProposal.id); onAccept([selectedProposal]); onSelect(n); }}
              onEdit={() => onAccept([selectedProposal], true)}
              onReject={() => { const n = afterDecision(flat, selectedProposal.id); onReject([selectedProposal]); onSelect(n); }}
              onPlay={() => onPlay([selectedProposal])}
            />
          )}
          <p className="muted rq-keys">
            {selected && !selectedProposal
              ? "↑ ↓ scorri · ← → proposte · Invio riproduci · Canc elimina"
              : "↑ ↓ scorri · ← → proposte · A accetta · E modifica · X scarta · Invio ▶"}
          </p>
        </>
      )}
    </div>
  );
}

interface ItemRowProps {
  item: ReviewItem;
  group: ReviewGroup;
  pos: number;
  selected: boolean;
  minute: string;
  team: TeamSide;
  byImportance: boolean;
  suggestion?: Suggestion;
  onSelect: (ev: TagEvent) => void;
  onPlay: (items: TagEvent[]) => void;
}

/** One row: a tag (filled chip, ✓) or a proposal (outlined chip, reliability or «importata»); ranked ones by place. */
function ItemRow({ item, group: g, pos, selected, minute, team, byImportance, suggestion, onSelect, onPlay }: ItemRowProps) {
  const { ev: p, r, outcome, flags } = item;
  const proposal = isProposal(p);
  const times = `${formatTime(p.start)}–${formatTime(p.end)}`;
  const className = `rq-item${proposal ? " proposal" : " tag"}${selected ? " selected" : ""}`;
  if (g.ranking) {
    // Imported proposals have no reliability: their place in the list, what the clip did and how well.
    const why = parseImportanceReason(p.ai_reason);
    const clip = clipOutcome(why?.clip);
    return (
      <div className={className} onClick={() => onSelect(p)} onDoubleClick={() => onPlay([p])}>
        <span className="rq-rankno tabular" title="Posto tra le clip di questo codice">{why?.position ?? pos + 1}</span>
        <span className="rq-minute tabular" title={times}>{minute}</span>
        <span className="rq-name">{clip || r.name}</span>
        <Effectiveness value={g.figures[p.id]?.E ?? null} />
      </div>
    );
  }
  const info = r.momento ? MOMENTO_INFO[r.momento] : null;
  const color = info?.color ?? r.color;
  const imported = p.origin === "import";
  const score = Math.round((p.ai_score ?? 0) * 100);
  // An AI phase measured close to a threshold of the rules: it could as well be the phase next to it.
  const edges = proposal && !imported ? phaseEdges(p.ai_reason) : [];
  const sub = proposal ? suggestion?.phase : undefined;
  // By importance, an accepted imported tag shows its place in its list and how well the clip went.
  const rank = !proposal && byImportance && imported && p.ai_score != null ? rankFigures(p.ai_reason) : null;
  return (
    <div className={className} onClick={() => onSelect(p)} onDoubleClick={() => onPlay([p])} title={times}>
      <span className="rq-minute tabular">{minute}</span>
      <span className={`rq-chip${proposal ? "" : " solid"}`} style={proposal ? { color, borderColor: color } : { background: color, borderColor: color }}>
        {r.momento ?? "EV"}
      </span>
      <span className="rq-name">
        {proposal ? <b>{r.name}</b> : r.name}
        {outcome && <span className="muted"> · {outcome}</span>}
        {typeof p.labels.zona === "string" && <span className="muted"> · {zoneName(p.labels.zona, p.owner, team)}</span>}
      </span>
      {sub && <span className="rq-sub muted" title="Sottofase suggerita dal tracking"><Icon icon={ArrowRight} size={12} /> {SUBPHASE_NAME[sub]}</span>}
      {edges.length > 0 && (
        <span className="rq-edge" title={`Al limite tra ${edges.map((x) => `${x.between[0]} e ${x.between[1]}`).join(", ")}: guardala prima di accettarla`}>≈</span>
      )}
      {rank && (
        <span className="rq-eff tabular" title={`${rank.position}ª tra i ${rank.list === "forza" ? "punti di forza" : "punti deboli"} di questo codice${rank.effectiveness !== null ? ` · efficacia della clip ${Math.round(rank.effectiveness * 100)}%` : ""}`}>
          <b>{rank.list === "forza" ? <Icon icon={ArrowUp} size={12} /> : <Icon icon={ArrowDown} size={12} />} {rank.position}ª</b>
          {rank.effectiveness !== null && <span className="muted"> {Math.round(rank.effectiveness * 100)}%</span>}
        </span>
      )}
      {flags.length > 0 && <span className="rq-flag" title={flags.map((f) => FLAGS.find((x) => x.id === f)?.name).join(", ")}><Icon icon={Star} size={12} /></span>}
      {!proposal ? (
        <span className="rq-origin ok" title={imported ? "Tag confermato (importato)" : p.origin === "ai" ? "Tag confermato (proposta dell'AI accettata)" : "Tag confermato"}><Icon icon={Check} size={14} /></span>
      ) : imported ? (
        <span className="rq-origin muted" title="Proposta importata: i tagli sono quelli del file. Non ancora ordinata">imp.</span>
      ) : p.ai_score == null ? (
        <span className="rq-score tabular muted" title="Senza affidabilità">–</span>
      ) : (
        <span className={`rq-score tabular${score >= 70 ? " ok" : score >= 50 ? " mid" : " low"}`} title="Affidabilità della proposta dell'AI">{score}%</span>
      )}
    </div>
  );
}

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
  /** A generic phase (transition or development): what the tracking suggests for it (undefined without analysis). */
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
            <span className="muted">{analysed ? "Resta generica: nessuna sottofase suggerita." : "Fase generica: per transizioni e sviluppi la sottofase si può suggerire solo con la pre-analisi AI."}</span>
          )}
        </p>
      )}
      <div className="rq-actions">
        <button className="btn sm primary" onClick={onAccept}>{suggestion?.phase ? `Accetta come ${SUBPHASE_NAME[suggestion.phase]} (A)` : "Accetta (A)"}</button>
        {suggestion?.phase && onAcceptPlain && <button className="btn sm" onClick={onAcceptPlain} title="Accetta senza la sottofase suggerita">Tieni generica</button>}
        <button className="btn sm" onClick={onEdit}>Modifica (E)</button>
        <button className="btn sm" onClick={onReject}>Scarta (X)</button>
        <button className="btn ghost sm" onClick={onPlay}><Icon icon={Play} /> Riproduci (Invio)</button>
      </div>
    </div>
  );
}

interface GroupHeadProps {
  group: ReviewGroup;
  team: TeamSide;
  book: Codebook;
  list: RankList;
  n: number;
  onN: (n: number) => void;
  onAccept: (items: TagEvent[]) => void;
  open: boolean;
  onOpen: () => void;
}

/** One code of the list by importance: name, «Accetta le prime N» and the way to its recurring situations. */
function GroupHead({ group, team, book, list, n, onN, onAccept, open, onOpen }: GroupHeadProps) {
  const r = group.ranking;
  const evs = group.items.map((x) => x.ev);
  // What is not ranked: AI proposals, or imported ones waiting for the pre-analysis (they are the analyst's, not the AI's).
  const imported = evs.filter((p) => p.origin === "import").length;
  const name = r ? readEvent(evs[0], team, book).name : imported === evs.length ? "Tag importati (non ordinati)" : imported ? "Altre proposte" : "Altre proposte (AI)";
  const take = Math.max(1, Math.min(evs.length, n));
  const count = r?.patterns.length ?? 0;
  return (
    <div className={`rq-group-head${r ? "" : " rest"}`}>
      <div className="rq-line">
        <b className="rq-name">{name}</b>
        <span className="muted tabular">{evs.length}</span>
        {r && (
          <span className="rq-firstn">
            <button className="btn ghost sm" onClick={() => onAccept(evs.slice(0, take))} title={`Le prime nell'ordine dei ${list === "strengths" ? "punti di forza" : "punti deboli"}`}>
              Accetta le prime
            </button>
            <input
              className="input sm tabular"
              type="number"
              min={1}
              max={evs.length}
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
          <span aria-hidden="true">{count ? (open ? <Icon icon={ChevronDown} /> : <Icon icon={ChevronRight} />) : "·"}</span>{" "}
          {count ? `${count} ${count === 1 ? "situazione ricorrente" : "situazioni ricorrenti"}` : r.code === "rigore" || r.code === "calcio_inizio" ? "Ordinate solo per efficacia" : "Nessuna situazione ricorrente"}
          {r.matches > 1 ? ` in ${r.matches} partite` : ""} · efficacia media {Math.round(r.mean * 100)}%
        </button>
      )}
    </div>
  );
}

/** The recurring situations of a code, opened from its head: a row of the list like the others, as tall as its text. */
function Patterns({ group, list, onHeight }: { group: ReviewGroup; list: RankList; onHeight: (h: number) => void }) {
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
