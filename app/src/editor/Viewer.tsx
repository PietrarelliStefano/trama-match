import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { bounds, defaults, drawGraphic, hitTest, translate } from "./graphics";
import { activeAt, itemAt, sourceTime, type Graphic, type GraphicType, type Placed, type Point } from "./model";
import { newId } from "../analysis/tagging";
import "./Viewer.css";

export interface ViewerHandle {
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (t: number) => void;
  time: () => number;
  isPlaying: () => boolean;
}

interface Props {
  placed: Placed[];
  total: number;
  sources: Map<string, string>;
  tool: GraphicType | null;
  selectedGraphicId: string | null;
  onToolDone: () => void;
  onSelectGraphic: (id: string | null) => void;
  onCreateGraphic: (itemId: string, g: Graphic) => void;
  onUpdateGraphic: (id: string, patch: Partial<Graphic>) => void;
  onPlayingChange?: (playing: boolean) => void;
}

interface Drag {
  graphic: Graphic;
  itemId: string;
  mode: "create" | "move" | "point";
  pointIndex: number;
  origin: Point;
  original: Graphic;
}

const HANDLE = 0.012;

/**
 * Plays a sequence made of pieces of different videos. Two <video> elements
 * alternate (even/odd items) so the next clip is ready and dissolves can show
 * both; graphics are drawn on a canvas over the 16:9 frame.
 */
export const Viewer = forwardRef<ViewerHandle, Props>(function Viewer(props, ref) {
  const { placed, total, tool, selectedGraphicId } = props;
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const videoA = useRef<HTMLVideoElement>(null);
  const videoB = useRef<HTMLVideoElement>(null);
  const clock = useRef({ t: 0, playing: false, last: 0 });
  const [size, setSize] = useState({ w: 640, h: 360 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const drag = useRef<Drag | null>(null);
  const [zoneDraft, setZoneDraft] = useState<Point[] | null>(null);
  const latest = useRef(props);
  latest.current = props;

  const setPlayingState = useCallback((value: boolean) => {
    clock.current.playing = value;
    clock.current.last = performance.now();
    latest.current.onPlayingChange?.(value);
  }, []);

  const play = useCallback(() => {
    if (total <= 0) return;
    if (clock.current.t >= total - 0.02) clock.current.t = 0;
    setPlayingState(true);
  }, [total, setPlayingState]);

  useImperativeHandle(ref, () => ({
    play,
    pause: () => setPlayingState(false),
    toggle: () => (clock.current.playing ? setPlayingState(false) : play()),
    seek: (t: number) => {
      clock.current.t = Math.max(0, Math.min(total, t));
    },
    time: () => clock.current.t,
    isPlaying: () => clock.current.playing,
  }), [total, play, setPlayingState]);

  // Fit a 16:9 frame in the available space.
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      const fit = w / h > 16 / 9 ? { w: (h * 16) / 9, h } : { w, h: (w * 9) / 16 };
      setSize({ w: Math.floor(fit.w), h: Math.floor(fit.h) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Main loop: advance the clock, keep the videos on the right frames, draw graphics.
  useEffect(() => {
    let raf = 0;
    const slots = [videoA, videoB];
    const tick = () => {
      const c = clock.current;
      const now = performance.now();
      const { placed: pl, total: tot, sources: src } = latest.current;
      if (c.playing) {
        const active = activeAt(pl, c.t);
        const single = active.length === 1 && active[0].item.kind === "clip" ? active[0] : null;
        const el = single ? slots[single.index % 2].current : null;
        let t = c.t + (now - c.last) / 1000;
        if (single && el && el.readyState >= 2 && !el.paused && !el.seeking && single.item.kind === "clip") {
          const fromVideo = single.start + (el.currentTime - single.item.src_in) / single.item.speed;
          if (Math.abs(fromVideo - t) < 0.5) t = fromVideo;
        }
        c.t = Math.max(c.t, t);
        if (c.t >= tot) {
          c.t = tot;
          setPlayingState(false);
        }
      }
      c.last = now;
      sync(slots, pl, src, c.t, c.playing, tot);
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // The loop reads current props through `latest`.
  }, [setPlayingState]); // eslint-disable-line react-hooks/exhaustive-deps

  function draw() {
    const cv = canvas.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(sizeRef.current.w * dpr);
    const H = Math.round(sizeRef.current.h * dpr);
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    const t = clock.current.t;
    const { placed: pl, selectedGraphicId: selected } = latest.current;
    const d = drag.current;
    const tot = latest.current.total;
    for (const p of activeAt(pl, t >= tot ? tot - 0.01 : t)) {
      const local = t - p.start;
      for (const g of p.item.graphics) {
        const shown = d && d.graphic.id === g.id ? d.graphic : g;
        drawGraphic(ctx, shown, local, W, H);
        if (shown.id === selected) drawSelection(ctx, shown, W, H);
      }
    }
    if (d && d.mode === "create") {
      drawGraphic(ctx, { ...d.graphic, start: -1, duration: 1e9 }, 0, W, H);
    }
    if (zoneDraftRef.current) {
      const pts = zoneDraftRef.current;
      ctx.save();
      ctx.strokeStyle = "#ffd400";
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x * W, p.y * H) : ctx.moveTo(p.x * W, p.y * H)));
      ctx.stroke();
      ctx.restore();
    }
  }

  const zoneDraftRef = useRef<Point[] | null>(null);
  zoneDraftRef.current = zoneDraft;

  const toPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  /** New graphic on the item under the playhead. */
  const newGraphic = (type: GraphicType, points: Point[]): { itemId: string; g: Graphic } | null => {
    const p = itemAt(placed, Math.min(clock.current.t, total - 0.01));
    if (!p) return null;
    const length = p.end - p.start;
    const local = Math.max(0, clock.current.t - p.start);
    const start = p.item.kind === "freeze" ? 0 : Math.max(0, Math.min(local, length - 0.5));
    const duration = p.item.kind === "freeze" ? length : Math.min(4, length - start);
    return {
      itemId: p.item.id,
      g: { id: newId(), type, start, duration, fadeIn: 0, fadeOut: 0, points, ...defaults(type), width: defaults(type).width ?? 6, color: defaults(type).color },
    };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    setPlayingState(false);
    const pt = toPoint(e);
    if (tool) {
      if (tool === "zone") {
        const pts = zoneDraft ?? [];
        if (pts.length >= 3 && Math.hypot(pts[0].x - pt.x, (pts[0].y - pt.y) * (9 / 16)) < 0.02) {
          finishZone(pts);
        } else {
          setZoneDraft([...pts, pt]);
        }
        return;
      }
      const created = newGraphic(tool, tool === "text" || tool === "timer" ? [pt] : tool === "curve" ? [pt, pt, pt] : [pt, pt]);
      if (!created) return;
      if (tool === "text" || tool === "timer") {
        props.onCreateGraphic(created.itemId, created.g);
        props.onToolDone();
        props.onSelectGraphic(created.g.id);
        return;
      }
      drag.current = { graphic: created.g, itemId: created.itemId, mode: "create", pointIndex: 1, origin: pt, original: created.g };
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    // Select / move / reshape.
    const t = clock.current.t;
    const candidates = activeAt(placed, t >= total ? total - 0.01 : t).flatMap((p) =>
      p.item.graphics.filter((g) => t - p.start >= g.start && t - p.start <= g.start + g.duration).map((g) => ({ g, itemId: p.item.id })),
    );
    const selected = candidates.find((c) => c.g.id === selectedGraphicId);
    if (selected) {
      const index = selected.g.points.findIndex((q) => Math.hypot(q.x - pt.x, (q.y - pt.y) * (9 / 16)) < HANDLE);
      if (index >= 0 && selected.g.type !== "text" && selected.g.type !== "timer") {
        drag.current = { graphic: selected.g, itemId: selected.itemId, mode: "point", pointIndex: index, origin: pt, original: selected.g };
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }
    }
    const hit = [...candidates].reverse().find((c) => hitTest(c.g, pt));
    props.onSelectGraphic(hit?.g.id ?? null);
    if (hit) {
      drag.current = { graphic: hit.g, itemId: hit.itemId, mode: "move", pointIndex: -1, origin: pt, original: hit.g };
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const pt = toPoint(e);
    if (d.mode === "move") {
      d.graphic = translate(d.original, pt.x - d.origin.x, pt.y - d.origin.y);
    } else if (d.mode === "point") {
      d.graphic = { ...d.graphic, points: d.graphic.points.map((q, i) => (i === d.pointIndex ? pt : q)) };
    } else if (d.graphic.type === "freehand") {
      const last = d.graphic.points[d.graphic.points.length - 1];
      if (Math.hypot(last.x - pt.x, last.y - pt.y) > 0.004) d.graphic = { ...d.graphic, points: [...d.graphic.points, pt] };
    } else if (d.graphic.type === "curve") {
      const [a] = d.graphic.points;
      const mid = { x: (a.x + pt.x) / 2, y: (a.y + pt.y) / 2 };
      // Bend to the left of the drag direction; the middle point can then be moved.
      const bend = { x: mid.x - (pt.y - a.y) * 0.3 * (9 / 16), y: mid.y + (pt.x - a.x) * 0.3 * (16 / 9) };
      d.graphic = { ...d.graphic, points: [a, bend, pt] };
    } else {
      d.graphic = { ...d.graphic, points: [d.graphic.points[0], pt] };
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.mode === "create") {
      let g = d.graphic;
      const [a, b] = [g.points[0], g.points[g.points.length - 1]];
      if (g.type !== "freehand" && Math.hypot(a.x - b.x, a.y - b.y) < 0.01) {
        // A click without dragging: give the shape a sensible size.
        const far = { x: a.x + 0.12, y: a.y + 0.08 };
        g = { ...g, points: g.type === "curve" ? [a, { x: a.x + 0.06, y: a.y - 0.04 }, far] : [a, far] };
      }
      if (g.type === "freehand" && g.points.length < 3) return;
      props.onCreateGraphic(d.itemId, g);
      props.onSelectGraphic(g.id);
      props.onToolDone();
    } else if (d.graphic !== d.original) {
      props.onUpdateGraphic(d.graphic.id, { points: d.graphic.points });
    }
  };

  const finishZone = (pts: Point[]) => {
    setZoneDraft(null);
    if (pts.length < 3) return;
    const created = newGraphic("zone", pts);
    if (!created) return;
    props.onCreateGraphic(created.itemId, created.g);
    props.onSelectGraphic(created.g.id);
    props.onToolDone();
  };

  useEffect(() => {
    if (tool !== "zone") setZoneDraft(null);
  }, [tool]);

  useEffect(() => {
    if (!zoneDraft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") finishZone(zoneDraft);
      if (e.key === "Escape") setZoneDraft(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="viewer-stage" ref={stage}>
      <div className="viewer-frame" ref={frame} style={{ width: size.w, height: size.h }}>
        <video ref={videoA} className="viewer-video" playsInline preload="auto" muted />
        <video ref={videoB} className="viewer-video" playsInline preload="auto" muted />
        <canvas
          ref={canvas}
          className={`viewer-canvas${tool ? " drawing" : ""}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={() => zoneDraft && finishZone(zoneDraft)}
        />
        {placed.length === 0 && <div className="viewer-empty muted">Aggiungi clip dal pannello a sinistra per iniziare il montaggio.</div>}
        {tool && <div className="viewer-hint">{toolHint(tool)}</div>}
      </div>
    </div>
  );
});

function toolHint(tool: GraphicType): string {
  switch (tool) {
    case "text":
    case "timer":
      return "Clicca dove posizionarlo";
    case "zone":
      return "Clicca i vertici; Invio o doppio clic per chiudere, Esc per annullare";
    case "freehand":
      return "Disegna trascinando";
    default:
      return "Trascina per disegnare";
  }
}

function drawSelection(ctx: CanvasRenderingContext2D, g: Graphic, W: number, H: number) {
  const b = bounds(g);
  ctx.save();
  ctx.strokeStyle = "#e6ad46";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(b.x0 * W - 6, b.y0 * H - 6, (b.x1 - b.x0) * W + 12, (b.y1 - b.y0) * H + 12);
  ctx.setLineDash([]);
  if (g.type !== "text" && g.type !== "timer" && g.type !== "freehand") {
    ctx.fillStyle = "#e6ad46";
    for (const p of g.points) ctx.fillRect(p.x * W - 5, p.y * H - 5, 10, 10);
  }
  ctx.restore();
}

/** Keep each <video> on the item it shows, at the right frame. */
function sync(
  slots: React.RefObject<HTMLVideoElement>[],
  placed: Placed[],
  sources: Map<string, string>,
  t: number,
  playing: boolean,
  total: number,
) {
  const at = t >= total ? Math.max(0, total - 0.01) : t;
  const active = activeAt(placed, at);
  const upcoming = placed.find((p) => p.start > at + 1e-3) ?? null;
  for (let slot = 0; slot < 2; slot++) {
    const el = slots[slot].current;
    if (!el) continue;
    const shown = active.find((p) => p.index % 2 === slot) ?? null;
    const target = shown ?? (upcoming && upcoming.index % 2 === slot ? upcoming : null);
    if (!target) {
      el.style.opacity = "0";
      if (!el.paused) el.pause();
      continue;
    }
    const url = sources.get(target.item.video_id);
    if (!url) continue;
    if (el.dataset.src !== url) {
      el.dataset.src = url;
      el.src = url;
    }
    const desired = shown ? sourceTime(target, Math.min(at, target.end - 0.02)) : sourceTime(target, target.start);
    const runs = !!shown && playing && target.item.kind === "clip";
    if (runs) {
      const speed = target.item.kind === "clip" ? target.item.speed : 1;
      if (el.playbackRate !== speed) el.playbackRate = speed;
      if (el.readyState >= 1 && Math.abs(el.currentTime - desired) > 0.35 && !el.seeking) el.currentTime = desired;
      if (el.paused) void el.play().catch(() => undefined);
    } else {
      if (!el.paused) el.pause();
      if (el.readyState >= 1 && Math.abs(el.currentTime - desired) > 0.03 && !el.seeking) el.currentTime = desired;
    }
    let alpha = 0;
    if (shown) {
      alpha = shown.overlapIn > 0 && at < shown.start + shown.overlapIn ? (at - shown.start) / shown.overlapIn : 1;
    }
    el.style.opacity = String(Math.max(0, Math.min(1, alpha)));
    el.style.zIndex = String(shown ? target.index + 1 : 0);
    const audible = runs;
    el.muted = !audible;
    if (audible) el.volume = Math.max(0, Math.min(1, alpha));
  }
}
