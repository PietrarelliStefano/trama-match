import { useMemo, useState } from "react";
import { PART_LABELS, type TagEvent, type Video } from "../api/types";
import { formatTime } from "../lib/format";
import { MOMENTO_INFO, type Codebook, type Momento, type Team } from "../analysis/codebook";
import { autoOutcome, matchMinute, outcomeGroup } from "../analysis/derive";
import { readEvent, valueName } from "../analysis/perspective";

export interface BinEntry {
  ev: TagEvent;
  label: string;
  color: string;
  momento: Momento | null;
  rowKey: string;
  rowName: string;
  outcome: string;
  minute: string | null;
  flagged: boolean;
}

/** Tags as clips, named for the analysed team. */
export function binEntries(events: TagEvent[], videos: Video[], team: Team, book: Codebook): BinEntry[] {
  const byVideo = new Map(videos.map((v) => [v.id, v]));
  const order = new Map(videos.map((v, i) => [v.id, i]));
  const perVideo = new Map<string, TagEvent[]>();
  for (const e of events) perVideo.set(e.video_id, [...(perVideo.get(e.video_id) ?? []), e]);
  return events
    .filter((e) => e.status !== "rejected" && e.end > e.start && byVideo.has(e.video_id))
    .map((ev) => {
      const r = readEvent(ev, team, book);
      const og = outcomeGroup(ev);
      const group = og ? book.groups.get(og) : undefined;
      const tagged = og ? ev.labels[og] : undefined;
      const outcomeId = typeof tagged === "string" ? tagged : autoOutcome(perVideo.get(ev.video_id) ?? [], ev);
      const minute = matchMinute(byVideo.get(ev.video_id)!, ev.at ?? ev.start);
      const prefix = r.momento ? `${MOMENTO_INFO[r.momento].label} · ` : "";
      return {
        ev,
        label: `${prefix}${r.name}${minute ? ` · ${minute}` : ""}`,
        color: r.color,
        momento: r.momento,
        rowKey: r.rowKey,
        rowName: `${prefix}${r.name}`,
        outcome: group && outcomeId ? valueName(group, outcomeId, ev, team) : "",
        minute,
        flagged: Array.isArray(ev.labels.flag) && ev.labels.flag.length > 0,
      };
    })
    .sort((a, b) => (order.get(a.ev.video_id) ?? 0) - (order.get(b.ev.video_id) ?? 0) || a.ev.start - b.ev.start);
}

interface Props {
  entries: BinEntry[];
  videos: Video[];
  onAdd: (entries: BinEntry[]) => void;
  /** Videos from outside the tagging. */
  external: Video[];
  /** Those already used in a montage cannot be removed. */
  usedExternal: Set<string>;
  onAddExternal: (video: Video) => void;
  onImportExternal: () => void;
  onRemoveExternal: (video: Video) => void;
}

export function Bin({ entries, videos, onAdd, external, usedExternal, onAddExternal, onImportExternal, onRemoveExternal }: Props) {
  const [code, setCode] = useState("");
  const [videoId, setVideoId] = useState("");
  const [flagged, setFlagged] = useState(false);
  const [query, setQuery] = useState("");

  const codes = useMemo(() => {
    const seen = new Map<string, string>();
    for (const e of entries) if (!seen.has(e.rowKey)) seen.set(e.rowKey, e.rowName);
    return [...seen].sort((a, b) => a[1].localeCompare(b[1], "it"));
  }, [entries]);

  const visible = entries.filter((e) => {
    if (code && e.rowKey !== code) return false;
    if (videoId && e.ev.video_id !== videoId) return false;
    if (flagged && !e.flagged) return false;
    const q = query.trim().toLowerCase();
    return !q || `${e.label} ${e.outcome} ${e.ev.note}`.toLowerCase().includes(q);
  });

  return (
    <div className="bin">
      <div className="bin-head">
        <h2>Clip taggate</h2>
        <span className="muted tabular">{visible.length}</span>
      </div>
      <div className="bin-filters">
        <select id="bin-code" className="select" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Codice">
          <option value="">Tutti i codici</option>
          {codes.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
        {videos.length > 1 && (
          <select id="bin-video" className="select" value={videoId} onChange={(e) => setVideoId(e.target.value)} aria-label="Parte di gara">
            <option value="">Tutta la gara</option>
            {videos.map((v) => <option key={v.id} value={v.id}>{PART_LABELS[v.part]}</option>)}
          </select>
        )}
        <input id="bin-search" className="input" placeholder="Cerca (esito, nota…)" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="bin-check">
          <input id="bin-flag" type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} />
          Solo segnalate
        </label>
      </div>
      <ul className="bin-list">
        {entries.length === 0 && <li className="muted bin-empty">Nessun tag: le clip nascono dai tag della pagina Analisi.</li>}
        {entries.length > 0 && visible.length === 0 && <li className="muted bin-empty">Nessuna clip con questi filtri.</li>}
        {visible.map((e) => (
          <li key={e.ev.id} className="bin-row" onDoubleClick={() => onAdd([e])}>
            <i className="bin-dot" style={{ background: e.color }} />
            <span className="bin-text">
              <span className="bin-name">{e.label}</span>
              <span className="muted bin-meta tabular">
                {formatTime(e.ev.end - e.ev.start)}
                {e.outcome && ` · ${e.outcome}`}
                {e.flagged && " · ★"}
              </span>
            </span>
            <button className="btn ghost sm icon" onClick={() => onAdd([e])} title="Aggiungi in fondo al montaggio" aria-label="Aggiungi">+</button>
          </li>
        ))}
      </ul>
      <button className="btn sm" disabled={!visible.length} onClick={() => onAdd(visible)}>
        Aggiungi tutte ({visible.length})
      </button>
      <div className="bin-head bin-external">
        <h2>Clip esterne</h2>
        <span className="muted tabular">{external.length}</span>
      </div>
      <ul className="bin-list bin-list-external">
        {external.map((v) => (
          <li key={v.id} className="bin-row" onDoubleClick={() => v.ready && onAddExternal(v)}>
            <i className="bin-dot" style={{ background: "var(--muted)" }} />
            <span className="bin-text">
              <span className="bin-name" title={v.path}>{v.file_name}</span>
              <span className="muted bin-meta tabular">
                {v.missing ? "File non trovato" : v.ready ? formatTime(v.duration) : `Preparazione… ${Math.round(v.proxy_progress * 100)}%`}
              </span>
            </span>
            <span className="bin-actions">
              <button className="btn ghost sm icon" disabled={!v.ready} onClick={() => onAddExternal(v)} title="Aggiungi in fondo al montaggio" aria-label="Aggiungi">+</button>
              <button className="btn ghost sm icon" disabled={usedExternal.has(v.id)} onClick={() => onRemoveExternal(v)}
                title={usedExternal.has(v.id) ? "È usata in un montaggio" : "Togli dall'elenco (il file resta dov'è)"} aria-label="Togli">✕</button>
            </span>
          </li>
        ))}
      </ul>
      <button id="bin-import" className="btn sm" onClick={onImportExternal}>Inserisci clip esterna…</button>
    </div>
  );
}
