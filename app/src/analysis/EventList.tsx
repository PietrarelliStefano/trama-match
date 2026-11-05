import { useMemo, useState } from "react";
import type { TagEvent, Video } from "../api/types";
import { formatTime } from "../lib/format";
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
        <select className="select" value={sort} onChange={(e) => setSort(e.target.value as "time" | "importance")} aria-label="Ordina" title="Per importanza: i tag importati ordinati da Proposte (punti di forza o deboli)">
          <option value="time">Per tempo</option>
          <option value="importance">Ordina per importanza</option>
        </select>
        <input id="el-search" className="input" style={{ gridColumn: "1 / -1", order: 9 }} placeholder="Cerca" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn sm" onClick={() => onPlay(rows.map((x) => x.ev))} disabled={!rows.length} title="Riproduci in sequenza le clip filtrate">
          ▶ Riproduci {rows.length}
        </button>
      </div>
      <ul className="el-list">
        {rows.length === 0 && <li className="muted el-empty">Nessun tag con questi filtri.</li>}
        {rows.map(({ ev, r, outcome, flags }) => (
          <li key={ev.id}>
            <button className={`el-row${ev.id === selectedId ? " selected" : ""}`} onClick={() => onSelect(ev)} onDoubleClick={() => onPlay([ev])}>
              <span className="el-time mono">{matchMinute(video, ev.at ?? ev.start) ?? formatTime(ev.at ?? ev.start)}</span>
              <span className="el-chip" style={{ background: r.color }}>{r.momento ?? "EV"}</span>
              <span className="el-name">
                {r.name}
                {outcome && <span className="muted"> · {outcome}</span>}
                {typeof ev.labels.zona === "string" && <span className="muted"> · {zoneName(ev.labels.zona, ev.owner, team)}</span>}
              </span>
              {flags.length > 0 && <span className="el-flag" title={flags.map((f) => FLAGS.find((x) => x.id === f)?.name).join(", ")}>★</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
