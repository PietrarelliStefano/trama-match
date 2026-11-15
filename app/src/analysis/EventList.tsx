import { useEffect, useMemo, useRef, useState } from "react";
import type { TagEvent, Video } from "../api/types";
import { rankFigures } from "../ai/reasonParts";
import { formatTime } from "../lib/format";
import { isTyping } from "../lib/keys";
import { FLAGS, MOMENTO_INFO, type Codebook, type Momento, type Team } from "./codebook";
import { autoOutcome, matchMinute, outcomeGroup } from "./derive";
import { readEvent, valueName, zoneName } from "./perspective";

interface Props {
  events: TagEvent[];
  video: Video;
  team: Team;
  book: Codebook;
  selectedId: string | null;
  onSelect: (ev: TagEvent) => void;
  onPlay: (items: TagEvent[]) => void;
}

type Filter = "" | Momento | "EV" | "FLAG";

/** The index to select moving `dir` from the selected id: the first (or last) with nothing selected, never past the ends. */
export function stepSelection(ids: string[], selectedId: string | null, dir: 1 | -1): number | null {
  if (!ids.length) return null;
  const i = selectedId ? ids.indexOf(selectedId) : -1;
  if (i < 0) return dir === 1 ? 0 : ids.length - 1;
  return Math.min(ids.length - 1, Math.max(0, i + dir));
}

export function EventList({ events, video, team, book, selectedId, onSelect, onPlay }: Props) {
  const [filter, setFilter] = useState<Filter>("");
  const [query, setQuery] = useState("");
  // «Per importanza»: the ranking of imported tags (ai/patterns.ts), kept on the tag as ai_score when accepted.
  const [sort, setSort] = useState<"time" | "importance">("time");

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = events
      .filter((e) => e.status !== "rejected" && !(e.kind === "moment" && e.end <= e.start))
      .map((ev) => {
        const r = readEvent(ev, team, book);
        const og = outcomeGroup(ev);
        const group = og ? book.groups.get(og) : undefined;
        const tagged = og ? ev.labels[og] : undefined;
        const outcomeId = typeof tagged === "string" ? tagged : autoOutcome(events, ev);
        const outcome = group && outcomeId ? valueName(group, outcomeId, ev, team) : "";
        const flags = Array.isArray(ev.labels.flag) ? ev.labels.flag : [];
        return { ev, r, outcome, flags };
      })
      .filter(({ ev, r, outcome, flags }) => {
        if (filter === "EV" && ev.kind === "moment") return false;
        if (filter === "FLAG" && flags.length === 0) return false;
        if (filter && filter !== "EV" && filter !== "FLAG" && r.momento !== filter) return false;
        if (q && !`${r.name} ${outcome} ${ev.note}`.toLowerCase().includes(q)) return false;
        return true;
      });
    if (sort === "importance") {
      // Ranked tags first, most important first; the others after, in time order.
      const rank = (e: TagEvent) => (e.origin === "import" && e.ai_score != null ? e.ai_score : -1);
      out.sort((a, b) => rank(b.ev) - rank(a.ev) || a.ev.start - b.ev.start);
    }
    return out;
  }, [events, team, book, filter, query, sort]);

  // ↑ ↓ move through the tags as listed (filters and order included) and bring the video there, like a click.
  const listRef = useRef<HTMLUListElement>(null);
  const latest = useRef({ rows, selectedId, onSelect });
  latest.current = { rows, selectedId, onSelect };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "ArrowUp" && e.code !== "ArrowDown") return;
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || document.querySelector(".scrim")) return;
      // Arrows on a list of choices or a slider move that control.
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "SELECT" || (el as HTMLInputElement).type === "range")) return;
      const { rows, selectedId, onSelect } = latest.current;
      if (!rows.length) return;
      // Before the player's ↑ ↓ (speed), which keep working in the other tabs.
      e.preventDefault();
      e.stopImmediatePropagation();
      const step = stepSelection(rows.map((x) => x.ev.id), selectedId, e.code === "ArrowDown" ? 1 : -1);
      if (step !== null && rows[step].ev.id !== selectedId) onSelect(rows[step].ev);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => {
    listRef.current?.querySelector(".el-row.selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  return (
    <div className="el">
      <div className="el-filters" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) auto" }}>
        <select id="el-filter" className="select" value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Filtra">
          <option value="">Tutto</option>
          {(Object.keys(MOMENTO_INFO) as Momento[]).map((m) => (
            <option key={m} value={m}>{MOMENTO_INFO[m].long}</option>
          ))}
          <option value="EV">Solo eventi</option>
          <option value="FLAG">Segnalati</option>
        </select>
        <select className="select" value={sort} onChange={(e) => setSort(e.target.value as "time" | "importance")} aria-label="Ordina" title="Per importanza: i tag importati nell'ordine della coda Proposte (punti di forza o deboli), con posto ed efficacia; gli altri dopo, per tempo">
          <option value="time">Per tempo</option>
          <option value="importance">Per importanza</option>
        </select>
        <input id="el-search" className="input" style={{ gridColumn: "1 / -1", order: 9 }} placeholder="Cerca" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn sm" onClick={() => onPlay(rows.map((x) => x.ev))} disabled={!rows.length} title="Riproduci in sequenza le clip filtrate">
          ▶ Riproduci {rows.length}
        </button>
      </div>
      <ul className="el-list" ref={listRef}>
        {rows.length === 0 && <li className="muted el-empty">Nessun tag con questi filtri.</li>}
        {rows.map(({ ev, r, outcome, flags }) => {
          // By importance: the place in its list and how well the clip went, or the order looks random.
          const rank = sort === "importance" && ev.origin === "import" && ev.ai_score != null ? rankFigures(ev.ai_reason) : null;
          return (
          <li key={ev.id}>
            <button className={`el-row${ev.id === selectedId ? " selected" : ""}`} onClick={() => onSelect(ev)} onDoubleClick={() => onPlay([ev])}>
              <span className="el-time mono">{matchMinute(video, ev.at ?? ev.start) ?? formatTime(ev.at ?? ev.start)}</span>
              <span className="el-chip" style={{ background: r.color }}>{r.momento ?? "EV"}</span>
              <span className="el-name">
                {r.name}
                {outcome && <span className="muted"> · {outcome}</span>}
                {typeof ev.labels.zona === "string" && <span className="muted"> · {zoneName(ev.labels.zona, ev.owner, team)}</span>}
              </span>
              {rank && (
                <span className="el-rank tabular" title={`${rank.position}ª tra i ${rank.list === "forza" ? "punti di forza" : "punti deboli"} di questo codice${rank.effectiveness !== null ? ` · efficacia della clip ${Math.round(rank.effectiveness * 100)}%` : ""}`}>
                  <b>{rank.list === "forza" ? "▲" : "▼"} {rank.position}ª</b>
                  {rank.effectiveness !== null && <span className="muted"> {Math.round(rank.effectiveness * 100)}%</span>}
                </span>
              )}
              {flags.length > 0 && <span className="el-flag" title={flags.map((f) => FLAGS.find((x) => x.id === f)?.name).join(", ")}>★</span>}
            </button>
          </li>
          );
        })}
      </ul>
      {rows.length > 0 && <p className="muted el-keys">↑ ↓ scorri · Invio riproduci · Canc elimina</p>}
    </div>
  );
}
