import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { formatTime } from "../lib/format";
import { GRAPHIC_LABELS } from "./graphics";
import { itemLength, type Graphic, type Placed } from "./model";
import { ToolIcon } from "./ToolIcon";
import "./SequenceTimeline.css";

const MAX_PPS = 120;
/** Width of the fixed column with the names of the tracks. */
const LABEL_W = 72;
/** Height of a graphic's bar and of its lane. */
const BAR_H = 22;
const LANE_H = 26;

/** What a graphic's bar says: its kind, and its words if it has any. */
export function barLabel(g: Graphic): string {
  const kind = g.group && g.type === "circle" ? "Pallino" : g.fillOnly ? "Area" : GRAPHIC_LABELS[g.type];
  const words = (g.type === "text" ? g.text : g.label)?.trim().replace(/\s+/g, " ");
  return words ? `${kind} · ${words}` : kind;
}

/** Pixels per second at a zoom of 0…1: from the whole montage in the box («Adatta») to `MAX_PPS`. */
export function ppsAt(zoom: number, width: number, total: number): number {
  const fit = fitPps(width, total);
  return fit * Math.pow(Math.max(MAX_PPS / fit, 1), zoom);
}

// Content stays narrower than the box at "fit", so no scrollbar can resize it again.
const fitPps = (width: number, total: number) => Math.max(1, (width - 40 - LABEL_W) / Math.max(total, 10));

/**
 * The zoom (0…1) that shows a stretch of `seconds` across the box with a little room on both sides, and where to
 * scroll to. A stretch as long as the montage gives 0: there is nothing to zoom into.
 */
export function zoomToSpan(start: number, end: number, width: number, total: number, margin = 0.1): { zoom: number; scrollLeft: number } {
  const fit = fitPps(width, total);
  const room = Math.max(1, width - 40 - LABEL_W);
  const wanted = room / (Math.max(0.2, end - start) * (1 + 2 * margin));
  const pps = Math.max(fit, Math.min(MAX_PPS, wanted));
  const zoom = MAX_PPS > fit ? Math.max(0, Math.min(1, Math.log(pps / fit) / Math.log(MAX_PPS / fit))) : 0;
  // Centred: at the top zoom a long stretch does not fit, and its middle is what to look at.
  const scrollLeft = zoom === 0 ? 0 : Math.max(0, ((start + end) / 2) * pps - room / 2);
  return { zoom: Math.round(zoom * 1000) / 1000, scrollLeft: Math.round(scrollLeft) };
}

const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

interface Props {
  placed: Placed[];
  total: number;
  colors: Map<string, string>;
  stale: Set<string>;
  getTime: () => number;
  selectedItemId: string | null;
  selectedGraphicId: string | null;
  onSeek: (t: number) => void;
  onSelectItem: (id: string | null) => void;
  onSelectGraphic: (id: string | null) => void;
  onMove: (from: number, to: number) => void;
  onTrim: (id: string, edge: "start" | "end", delta: number) => void;
  /** New time span of a graphic, from the start of its item. */
  onGraphicTime: (id: string, start: number, duration: number) => void;
}

interface Lane {
  graphic: Graphic;
  start: number;
  end: number;
  lane: number;
  /** Where its item is. */
  itemStart: number;
  itemEnd: number;
}

/** Graphics as bars in sequence time, stacked so overlapping ones stay visible. */
function graphicLanes(placed: Placed[]): { bars: Lane[]; lanes: number } {
  const bars: Lane[] = [];
  const ends: number[] = [];
  const all = placed
    .flatMap((p) => p.item.graphics.map((g) => {
      // Within its item: a graphic left past the end of a shortened item gives no bar of negative width.
      const start = Math.max(p.start, Math.min(p.end, p.start + g.start));
      return { graphic: g, start, end: Math.max(start, Math.min(p.end, p.start + g.start + g.duration)), itemStart: p.start, itemEnd: p.end };
    }))
    .sort((a, b) => a.start - b.start);
  for (const bar of all) {
    let lane = ends.findIndex((e) => e <= bar.start + 0.01);
    if (lane < 0) {
      lane = ends.length;
      ends.push(0);
    }
    ends[lane] = bar.end;
    bars.push({ ...bar, lane });
  }
  return { bars, lanes: Math.max(1, ends.length) };
}

export function SequenceTimeline(props: Props) {
  const { placed, total, colors, stale, getTime, selectedItemId, selectedGraphicId } = props;
  const scroll = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0);
  const [width, setWidth] = useState(800);
  const [drag, setDragState] = useState<{ index: number; dx: number; target: number } | null>(null);
  const dragRef = useRef(drag);
  const setDrag = (d: typeof drag) => {
    dragRef.current = d;
    setDragState(d);
  };
  const [trim, setTrim] = useState<{ id: string; edge: "start" | "end"; delta: number } | null>(null);

  const [barDrag, setBarDrag] = useState<{ id: string; start: number; end: number } | null>(null);

  const span = Math.max(total, 10);
  const pps = ppsAt(zoom, width, total);
  const content = span * pps;
  const { bars, lanes } = useMemo(() => graphicLanes(placed), [placed]);

  // What is selected, as a stretch of the montage: «Selezione» brings it to the full width.
  const selectedSpan = useMemo(() => {
    const bar = bars.find((b) => b.graphic.id === selectedGraphicId);
    if (bar) return { start: bar.start, end: bar.end };
    const item = placed.find((p) => p.item.id === selectedItemId);
    return item ? { start: item.start, end: item.end } : null;
  }, [bars, placed, selectedGraphicId, selectedItemId]);
  const toSelection = selectedSpan ? zoomToSpan(selectedSpan.start, selectedSpan.end, width, total) : null;
  const whyNoSelection = !selectedSpan
    ? "Seleziona una clip o una grafica: lo zoom la porta a tutta larghezza"
    : toSelection!.zoom === 0 ? "La selezione è lunga quanto il montaggio: è già a tutta larghezza" : "";
  const pendingScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingScroll.current === null || !scroll.current) return;
    scroll.current.scrollLeft = pendingScroll.current;
    pendingScroll.current = null;
  }, [zoom]);
  const zoomSelection = () => {
    if (!toSelection || whyNoSelection) return;
    pendingScroll.current = toSelection.scrollLeft;
    if (toSelection.zoom === zoom && scroll.current) scroll.current.scrollLeft = toSelection.scrollLeft;
    setZoom(toSelection.zoom);
  };

  // The gesture under way: its window listeners, removed at its end, on pointercancel and when the timeline goes away.
  const gesture = useRef<(() => void) | null>(null);
  const follow = (move: (m: PointerEvent) => void, up: (m: PointerEvent) => void, cancel: () => void) => {
    gesture.current?.();
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (gesture.current === stop) gesture.current = null;
    };
    const onUp = (m: PointerEvent) => {
      stop();
      up(m);
    };
    const onCancel = () => {
      stop();
      cancel();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    gesture.current = stop;
  };
  useEffect(() => () => gesture.current?.(), []);

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (playhead.current) playhead.current.style.transform = `translateX(${getTime() * pps}px)`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [getTime, pps]);

  const timeAt = (clientX: number) => {
    const r = inner.current!.getBoundingClientRect();
    return Math.max(0, Math.min(total, (clientX - r.left - LABEL_W) / pps));
  };

  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    props.onSeek(timeAt(e.clientX));
    follow((m) => props.onSeek(timeAt(m.clientX)), () => undefined, () => undefined);
  };

  const startItemDrag = (e: React.PointerEvent, p: Placed) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const handle = (e.target as HTMLElement).dataset.edge as "start" | "end" | undefined;
    const x0 = e.clientX;
    if (handle) {
      const move = (m: PointerEvent) => setTrim({ id: p.item.id, edge: handle, delta: (m.clientX - x0) / pps });
      const up = (m: PointerEvent) => {
        setTrim(null);
        const delta = (m.clientX - x0) / pps;
        if (Math.abs(delta) > 0.01) props.onTrim(p.item.id, handle, delta);
      };
      follow(move, up, () => setTrim(null));
      return;
    }
    let moved = false;
    const move = (m: PointerEvent) => {
      const dx = m.clientX - x0;
      if (!moved && Math.abs(dx) < 5) return;
      moved = true;
      const x = (p.start + (p.end - p.start) / 2) * pps + dx;
      let target = placed.findIndex((q) => x < ((q.start + q.end) / 2) * pps);
      if (target < 0) target = placed.length;
      setDrag({ index: p.index, dx, target });
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (d) {
        const to = d.target > d.index ? d.target - 1 : d.target;
        if (to !== d.index) props.onMove(d.index, to);
      }
      if (!moved) {
        props.onSelectItem(p.item.id);
        props.onSeek(p.start + 0.001);
      }
    };
    follow(move, up, () => setDrag(null));
  };

  /** Drag a graphic's bar to move it, or its ends to change when it appears and disappears. */
  const startBarDrag = (e: React.PointerEvent, b: Lane) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const edge = (e.target as HTMLElement).dataset.edge as "start" | "end" | undefined;
    const x0 = e.clientX;
    let moved = false;
    let current = { id: b.graphic.id, start: b.start, end: b.end };
    const move = (m: PointerEvent) => {
      const d = (m.clientX - x0) / pps;
      if (!moved && Math.abs(m.clientX - x0) < 3) return;
      moved = true;
      let [start, end] = [b.start, b.end];
      if (edge === "start") start = Math.max(b.itemStart, Math.min(b.end - 0.1, b.start + d));
      else if (edge === "end") end = Math.min(b.itemEnd, Math.max(b.start + 0.1, b.end + d));
      else {
        const shift = Math.max(b.itemStart - b.start, Math.min(b.itemEnd - b.end, d));
        [start, end] = [b.start + shift, b.end + shift];
      }
      current = { id: b.graphic.id, start, end };
      setBarDrag(current);
    };
    const up = () => {
      setBarDrag(null);
      if (moved) {
        props.onGraphicTime(b.graphic.id, current.start - b.itemStart, current.end - current.start);
      } else {
        props.onSelectGraphic(b.graphic.id);
        props.onSeek(b.start + b.graphic.fadeIn + 0.001);
      }
    };
    follow(move, up, () => setBarDrag(null));
  };

  const ticks = useMemo(() => {
    const step = TICK_STEPS.find((s) => s * pps >= 70) ?? 900;
    const out = [];
    for (let t = 0; t <= span; t += step) out.push(t);
    return out;
  }, [pps, span]);

  return (
    <div className="st">
      <div className="st-tools">
        <span className="muted tabular">
          {placed.length} elementi · {formatTime(total)}
        </span>
        <div className="st-zoom">
          {/* Not `disabled`: a disabled button shows no tooltip, and the tooltip is what says why. */}
          <button id="st-fit" className="btn ghost bordered sm" aria-disabled={zoom === 0} onClick={() => setZoom(0)}
            title={zoom === 0 ? "Il montaggio è già tutto visibile: usa il cursore o «Selezione» per ingrandire" : "Mostra tutto il montaggio"}>Adatta</button>
          <button id="st-zoom-sel" className="btn ghost bordered sm" aria-disabled={!!whyNoSelection} onClick={zoomSelection}
            title={whyNoSelection || "Ingrandisce la clip o la grafica selezionata a tutta larghezza"}>Selezione</button>
          <input id="st-zoom" type="range" min={0} max={1} step={0.01} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Zoom" />
        </div>
      </div>
      <div className="st-scroll" ref={scroll}>
        <div className="st-inner" ref={inner} style={{ width: LABEL_W + content + 16, "--label-w": `${LABEL_W}px` } as CSSProperties}>
          <div className="st-row">
            <span className="st-lane-label" aria-hidden />
            <div className="st-ruler st-track" onPointerDown={scrub}>
              {ticks.map((t) => (
                <div key={t} className="st-tick" style={{ left: t * pps }}>
                  <span>{formatTime(t)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="st-row st-lane st-video">
            <span className="st-lane-label">Video</span>
            <div className="st-track" onPointerDown={scrub}>
            {placed.map((p) => {
              const length = itemLength(p.item);
              let left = p.start * pps;
              let w = length * pps;
              if (trim && trim.id === p.item.id) {
                if (trim.edge === "start") {
                  left += trim.delta * pps;
                  w -= trim.delta * pps;
                } else w += trim.delta * pps;
              }
              const dragging = drag?.index === p.index;
              return (
                <div
                  key={p.item.id}
                  className={`st-item${p.item.kind === "freeze" ? " freeze" : ""}${p.item.kind === "card" ? " card" : ""}${p.item.id === selectedItemId ? " selected" : ""}${dragging ? " dragging" : ""}`}
                  style={{ left, width: Math.max(4, w), transform: dragging ? `translateX(${drag.dx}px)` : undefined, "--c": colors.get(p.item.id) ?? "var(--muted)" } as CSSProperties}
                  onPointerDown={(e) => startItemDrag(e, p)}
                  title={`${p.item.label} · ${formatTime(length)}`}
                >
                  {p.overlapIn > 0 && <span className="st-dissolve" style={{ width: p.overlapIn * pps }} />}
                  <span className="st-item-label">
                    {stale.has(p.item.id) && <b className="st-stale" title="Il tag d'origine è cambiato">!</b>}
                    {p.item.kind === "freeze" ? "❚❚ " : ""}
                    {p.item.label}
                  </span>
                  <span className="st-item-len tabular">{length.toFixed(1).replace(".", ",")} s</span>
                  {/* Freezes and cards only change length from their end. */}
                  {p.item.kind === "clip" && <span className="st-trim" data-edge="start" />}
                  <span className="st-trim end" data-edge="end" />
                </div>
              );
            })}
            {drag && <div className="st-drop" style={{ left: (placed[drag.target]?.start ?? total) * pps }} />}
            </div>
          </div>
          <div className="st-row st-lane st-graphics" style={{ height: 8 + lanes * LANE_H }}>
            <span className="st-lane-label">Grafiche</span>
            <div className="st-track" onPointerDown={scrub}>
            {bars.map((b) => {
              const shown = barDrag?.id === b.graphic.id ? barDrag : b;
              return (
                <div
                  key={b.graphic.id}
                  role="button"
                  className={`st-gbar${b.graphic.id === selectedGraphicId ? " selected" : ""}`}
                  style={{ left: shown.start * pps, width: Math.max(6, (shown.end - shown.start) * pps), top: 4 + b.lane * LANE_H, height: BAR_H, "--c": b.graphic.color } as CSSProperties}
                  onPointerDown={(e) => startBarDrag(e, b)}
                  title={`${barLabel(b.graphic)} · ${(shown.end - shown.start).toFixed(1).replace(".", ",")} s`}
                >
                  <ToolIcon type={b.graphic.group && b.graphic.type === "circle" ? "link" : b.graphic.type} size={14} />
                  <span className="st-gbar-label">{barLabel(b.graphic)}</span>
                  {b.graphic.id === selectedGraphicId && (
                    <>
                      <span className="st-gedge" data-edge="start" />
                      <span className="st-gedge end" data-edge="end" />
                    </>
                  )}
                </div>
              );
            })}
            </div>
          </div>
          <div className="st-playhead" ref={playhead} />
        </div>
      </div>
    </div>
  );
}
