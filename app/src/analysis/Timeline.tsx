import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TagEvent } from "../api/types";
import { formatTime } from "../lib/format";
import { siglaTitle, type Codebook, type Team } from "./codebook";
import { readEvent, type Reading } from "./perspective";
import { buildRows, type Row } from "./rows";
import "./Timeline.css";

const LABEL_W = 210; // keep in step with .tl-label / .tl-corner in Timeline.css
const MAX_PPS = 60;
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900];

interface Props {
  events: TagEvent[];
  team: Team;
  book: Codebook;
  duration: number;
  openId: string | null;
  selectedId: string | null;
  getTime: () => number;
  isPlaying: () => boolean;
  onSelect: (ev: TagEvent | null) => void;
  onSeek: (t: number) => void;
  onResize: (ev: TagEvent, edge: "start" | "end", t: number) => void;
  onPlay: (items: TagEvent[]) => void;
  /** AI proposals waiting for review: one dashed row, not editable. */
  proposals?: TagEvent[];
  onProposal?: (ev: TagEvent) => void;
  /** Moments of the match from an outside source (goals, cards and substitutions of the analysed team): a row of signs to jump to. */
  marks?: TimelineMark[];
}

export interface TimelineMark {
  id: string;
  t: number;
  icon: string;
  color: string;
  title: string;
}

/**
 * Dragging an edge of a bar. A press on the handle without moving is a click, not a resize (no empty undo step);
 * a cancelled drag (pointercancel, the panel going away) resizes nothing.
 */
export class EdgeDrag {
  private moved = false;
  private last: number;

  constructor(private ev: Pick<TagEvent, "start" | "end">, readonly edge: "start" | "end") {
    this.last = edge === "start" ? ev.start : ev.end;
  }

  /** The pointer is at time t: where the bar is drawn meanwhile. */
  move(t: number): { start: number; end: number; t: number } {
    if (t !== this.last) this.moved = true;
    this.last = t;
    return {
      start: this.edge === "start" ? Math.min(t, this.ev.end - 0.2) : this.ev.start,
      end: this.edge === "end" ? Math.max(t, this.ev.start + 0.2) : this.ev.end,
      t,
    };
  }

  /** The pointer is released: the time to resize to, or null when the edge never moved. */
  release(): number | null {
    const original = this.edge === "start" ? this.ev.start : this.ev.end;
    return this.moved && this.last !== original ? this.last : null;
  }
}

/** A sign is placed with ±15 s or so: jumping lands a little before it. */
const MARK_LEAD_S = 12;

export function Timeline(props: Props) {
  const { events, team, book, duration, openId, selectedId, getTime, isPlaying, onSelect, onSeek, onResize, onPlay } = props;
  const { proposals = [], onProposal, marks = [] } = props;
  const scroll = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0); // 0 = fit, 1 = max
  const [follow, setFollow] = useState(true);
  const [view, setView] = useState({ left: 0, width: 800 });
  // Listeners of a drag in progress, removed if the timeline goes away mid-drag.
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);
  const listen = (move: (m: PointerEvent) => void, done: (cancelled: boolean) => void) => {
    endDrag.current?.();
    const up = () => finish(false);
    const cancel = () => finish(true);
    const finish = (cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      endDrag.current = null;
      done(cancelled);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    endDrag.current = () => finish(true);
  };

  // At "fit" the content stays narrower than the box, so no scrollbar can appear and resize it again.
  const fitPps = Math.max(0.01, (view.width - LABEL_W - 32) / Math.max(duration, 1));
  const pps = fitPps * Math.pow(Math.max(MAX_PPS / fitPps, 1), zoom);
  const width = Math.max(1, duration * pps);

  const { overview, rows, readings } = useMemo(() => buildRows(events, team, book), [events, team, book]);
  const proposalRow = useMemo((): Row => {
    for (const ev of proposals) readings.set(ev.id, readEvent(ev, team, book));
    return { key: "ai", label: "Proposte", sub: "AI", color: "var(--muted)", items: proposals };
  }, [proposals, readings, team, book]);

  // Track the visible area for the ruler.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const update = () => setView({ left: el.scrollLeft, width: el.clientWidth });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    el.addEventListener("scroll", onScroll);
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  // Playhead, open moment growth and follow-scroll run outside React.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const t = getTime();
      if (playhead.current) playhead.current.style.transform = `translateX(${LABEL_W + t * pps}px)`;
      const el = scroll.current;
      if (openId && inner.current) {
        for (const bar of inner.current.querySelectorAll<HTMLElement>(`[data-id="${openId}"]`)) {
          const start = Number(bar.dataset.start);
          bar.style.width = `${Math.max(2, (t - start) * pps)}px`;
        }
      }
      if (el && follow && isPlaying()) {
        const x = t * pps;
        const visible = el.clientWidth - LABEL_W;
        if (x < el.scrollLeft || x > el.scrollLeft + visible - 40) el.scrollLeft = Math.max(0, x - visible * 0.25);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [getTime, isPlaying, pps, follow, openId]);

  const changeZoom = (value: number) => {
    const el = scroll.current;
    const t = getTime();
    setZoom(value);
    requestAnimationFrame(() => {
      if (!el) return;
      const nextPps = fitPps * Math.pow(Math.max(MAX_PPS / fitPps, 1), value);
      el.scrollLeft = Math.max(0, t * nextPps - (el.clientWidth - LABEL_W) / 2);
    });
  };

  const timeAt = useCallback(
    (clientX: number) => {
      const rect = inner.current?.getBoundingClientRect();
      if (!rect) return 0;
      return Math.min(duration, Math.max(0, (clientX - rect.left - LABEL_W) / pps));
    },
    [duration, pps],
  );

  // Scrub on empty track or ruler; select / resize on bars.
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const mark = target.closest<HTMLElement>("[data-mark]");
    if (mark) {
      onSeek(Math.max(0, Number(mark.dataset.t) - MARK_LEAD_S));
      return;
    }
    const handle = target.closest<HTMLElement>("[data-edge]");
    const bar = target.closest<HTMLElement>("[data-id]");
    if (handle && bar) {
      const ev = events.find((x) => x.id === bar.dataset.id);
      if (!ev) return;
      e.preventDefault();
      const drag = new EdgeDrag(ev, handle.dataset.edge as "start" | "end");
      const bars = [...(inner.current?.querySelectorAll<HTMLElement>(`[data-id="${ev.id}"]`) ?? [])];
      const draw = (start: number, end: number) => {
        for (const b of bars) {
          b.style.left = `${start * pps}px`;
          b.style.width = `${Math.max(2, (end - start) * pps)}px`;
        }
      };
      listen(
        (m) => {
          const at = drag.move(timeAt(m.clientX));
          draw(at.start, at.end);
          onSeek(at.t);
        },
        (cancelled) => {
          const t = cancelled ? null : drag.release();
          if (t !== null) onResize(ev, drag.edge, t);
          else draw(ev.start, ev.end); // back where it was
        },
      );
      return;
    }
    if (bar) {
      const proposal = proposals.find((x) => x.id === bar.dataset.id);
      if (proposal) {
        onProposal?.(proposal);
        onSeek(proposal.start);
        return;
      }
      const ev = events.find((x) => x.id === bar.dataset.id);
      if (ev) {
        onSelect(ev);
        onSeek(ev.start);
      }
      return;
    }
    if (target.closest(".tl-track, .tl-ruler")) {
      e.preventDefault();
      onSeek(timeAt(e.clientX));
      listen((m) => onSeek(timeAt(m.clientX)), () => undefined);
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const bar = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    const ev = bar && events.find((x) => x.id === bar.dataset.id);
    if (ev) onPlay([ev]);
  };

  const count = events.filter((e) => e.status !== "rejected").length;

  return (
    <div className="tl">
      <div className="tl-toolbar">
        <span className="eyebrow">Timeline</span>
        <span className="muted tabular tl-count">{count} tag</span>
        <div className="tl-tools">
          <label className="tl-follow">
            <input id="tl-follow" type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            Segui
          </label>
          <button className="btn ghost bordered sm" onClick={() => changeZoom(0)} disabled={zoom === 0} title="Tutta la partita nella timeline">
            Adatta
          </button>
          <input
            id="tl-zoom"
            className="tl-zoom"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={zoom}
            onChange={(e) => changeZoom(Number(e.target.value))}
            aria-label="Zoom timeline"
          />
        </div>
      </div>
      <div className="tl-scroll" ref={scroll} onPointerDown={onPointerDown} onDoubleClick={onDoubleClick}>
        <div className="tl-inner" ref={inner} style={{ width: LABEL_W + width + 16 }}>
          <div className="tl-ruler-row">
            <div className="tl-corner" />
            <Ruler pps={pps} width={width} duration={duration} left={view.left} visible={view.width - LABEL_W} />
          </div>
          <TrackRow row={overview} overview width={width} pps={pps} readings={readings} selectedId={selectedId} openId={openId} getTime={getTime} onPlay={onPlay} />
          {marks.length > 0 && (
            <div className="tl-row marks">
              <div className="tl-label" title="Partita (ESPN) · gol, cartellini e cambi della squadra analizzata da ESPN: clic per andare al momento (precisione di qualche secondo)">
                <span className="tl-sub">ESPN</span>
                <span className="tl-name">Partita</span>
                <span className="tl-n tabular">{marks.length}</span>
              </div>
              <div className="tl-track" style={{ width }}>
                {marks.map((m) => (
                  <button key={m.id} className="tl-mark" data-mark={m.id} data-t={m.t} style={{ left: m.t * pps, color: m.color }} title={m.title}>
                    {m.icon}
                  </button>
                ))}
              </div>
            </div>
          )}
          {proposals.length > 0 && (
            <TrackRow row={proposalRow} proposal width={width} pps={pps} readings={readings} selectedId={selectedId} openId={openId} getTime={getTime} onPlay={onPlay} />
          )}
          {rows.map((row) => (
            <TrackRow key={row.key} row={row} width={width} pps={pps} readings={readings} selectedId={selectedId} openId={openId} getTime={getTime} onPlay={onPlay} />
          ))}
          {count === 0 && (
            <div className="tl-empty muted">
              Nessun tag. Premi un tasto della pulsantiera (es. W per Costruzione bassa) mentre guardi la partita.
            </div>
          )}
          <div className="tl-playhead" ref={playhead} />
        </div>
      </div>
    </div>
  );
}

const Ruler = memo(function Ruler({ pps, width, duration, left, visible }: { pps: number; width: number; duration: number; left: number; visible: number }) {
  const step = TICK_STEPS.find((s) => s * pps >= 70) ?? 1800;
  const minor = step >= 10 && (step / 5) * pps >= 8 ? step / 5 : step / 2;
  const t0 = Math.max(0, Math.floor(left / pps / minor) * minor);
  const t1 = Math.min(duration, (left + visible) / pps + step);
  const ticks = [];
  for (let t = t0; t <= t1; t += minor) {
    const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    ticks.push(
      <div key={t} className={`tl-tick${major ? " major" : ""}`} style={{ left: t * pps }}>
        {major && <span>{formatTime(t)}</span>}
      </div>,
    );
  }
  return (
    <div className="tl-ruler" style={{ width }}>
      {ticks}
    </div>
  );
});

interface TrackRowProps {
  row: Row;
  overview?: boolean;
  proposal?: boolean;
  width: number;
  pps: number;
  readings: Map<string, Reading>;
  selectedId: string | null;
  openId: string | null;
  getTime: () => number;
  onPlay: (items: TagEvent[]) => void;
}

const TrackRow = memo(function TrackRow({ row, overview, proposal, width, pps, readings, selectedId, openId, getTime, onPlay }: TrackRowProps) {
  return (
    <div className={`tl-row${overview ? " overview" : ""}${proposal ? " proposals" : ""}`}>
      <button
        className="tl-label"
        onClick={() => onPlay(row.items.filter((e) => e.end > e.start))}
        title={`${row.sub ? `${row.sub} · ` : ""}${row.label} (${row.items.length}): clic per riprodurre tutte le clip`}
      >
        {row.sub && <span className="tl-sub" style={{ color: row.color }} title={siglaTitle(row.sub)}>{row.sub}</span>}
        <span className="tl-name">{row.label}</span>
        <span className="tl-n tabular">{row.items.length}</span>
      </button>
      <div className="tl-track" style={{ width }}>
        {row.items.map((ev) => {
          const r = readings.get(ev.id);
          const open = ev.id === openId;
          const end = open ? Math.max(ev.start, getTime()) : ev.end;
          const cls = `tl-bar${ev.id === selectedId ? " selected" : ""}${open ? " open" : ""}${ev.kind !== "moment" ? " event" : ""}${proposal ? " proposal" : ""}`;
          return (
            <div
              key={ev.id}
              className={cls}
              data-id={ev.id}
              data-start={ev.start}
              style={{ left: ev.start * pps, width: Math.max(2, (end - ev.start) * pps), background: r?.color }}
              title={`${r?.name ?? ""} · ${formatTime(ev.start)}–${formatTime(ev.end)}`}
            >
              {!open && !overview && !proposal && (
                <>
                  <span className="tl-handle" data-edge="start" />
                  <span className="tl-handle end" data-edge="end" />
                </>
              )}
              {ev.kind !== "moment" && ev.at != null && <i className="tl-at" style={{ left: (ev.at - ev.start) * pps }} />}
            </div>
          );
        })}
      </div>
    </div>
  );
});
