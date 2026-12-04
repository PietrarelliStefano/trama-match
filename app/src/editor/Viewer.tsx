import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  alphaAt, barPlace, basePoint, bounds, canGoUnder, LENS_RADIUS, lensAt, tracePlate, canLabel, defaultFade, defaults, drawCard, drawGraphic, hitTest, markerNear, MARKER_RX, MARKER_RY, newTiming, pointsAt, rebase,
  reshapePoints, sceneOf, trackHandles, translate, type Scene,
  drawBanner, glassInWindow, lineupDiscShare, lineupHit, lineupPlace, lineupPoint, shapeOfFormat,
} from "./graphics";
import { movePlayer } from "./lineupCard";
import type { GroundView } from "./ground";
import { activeAt, bendArrow, drawnGraphics, itemAt, setKeyframe, sourceTime, trackClock, videoTime, type BannerInfo, type Graphic, type GraphicType, type Placed, type Point } from "./model";
import { PlayerMasker, type BoxSample } from "./playerMask";
import { clockFromVideo, holdClock, presentedTimeOf } from "./videoFrames";
import type { StudioLook } from "./theme";
import type { Tool } from "./shortcuts";
import { cropCenterAt, isVertical, windowAt, windowFor, windowWidth, type VideoFormat } from "./crop";
import { newId } from "../analysis/tagging";
import { cssToken } from "../ai/pitchCanvas";
import { pitchObjects } from "../../../vendor/trama/tokens";
import "./Viewer.css";

export interface ViewerHandle {
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (t: number) => void;
  time: () => number;
  isPlaying: () => boolean;
}

export type { Tool };

interface Props {
  placed: Placed[];
  total: number;
  sources: Map<string, string>;
  /** Where people are in an item's stretch of video, if known. */
  boxesOf: (itemId: string) => BoxSample[] | null;
  /** The engine's precise mask of an item's video at a time; null for what has no video. */
  frontMaskUrl: (itemId: string, t: number) => string | null;
  /** The pitch as seen in an item's stretch of video, if known. */
  viewOf: (itemId: string) => GroundView | null;
  bannerOf: (itemId: string) => BannerInfo | null;
  look?: StudioLook;
  /** Vertical and square formats (F6): the window is shown on the whole frame, the rest dimmed. */
  format?: VideoFormat;
  /** «Come uscirà»: nothing outside the window. */
  asOutput?: boolean;
  /** Set while a point of the picture is being chosen (the player a vertical window follows): the next click. */
  onPickPoint?: (pt: Point) => void;
  tool: Tool | null;
  /** The tool stays on after each drawing, until Esc: nothing asks for a label in between. */
  toolLocked?: boolean;
  selectedGraphicId: string | null;
  /** The graphic whose points are being moved over time. */
  trackingId: string | null;
  presenting: boolean;
  onToolDone: () => void;
  onSelectGraphic: (id: string | null) => void;
  onCreateGraphics: (itemId: string, list: Graphic[]) => void;
  onUpdateGraphic: (id: string, patch: Partial<Graphic>) => void;
  /** Moves a graphic and whatever belongs with it. */
  onMoveGraphic: (id: string, dx: number, dy: number, rebase: (g: Graphic) => Graphic) => void;
  onDeleteGraphic: (id: string) => void;
  onLinked?: (itemId: string, markers: string[]) => void;
  /** A click on a line-up card: it is what the inspector then shows. */
  onPickItem?: (itemId: string) => void;
  /** A starter of a line-up card dragged to a new place on its pitch. */
  onLineupMove?: (itemId: string, playerId: string, x: number, y: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  /** The small bar of quick edits (`GraphicBar`): the viewer keeps it near the selected graphic, while the picture is still. */
  graphicBar?: ReactNode;
}

interface Drag {
  graphic: Graphic;
  itemId: string;
  mode: "create" | "move" | "point" | "bend" | "track" | "lensMove" | "lensSize";
  pointIndex: number;
  origin: Point;
  original: Graphic;
  scene: Scene;
}

/** A gesture made of several clicks: polygon or linked markers. */
type Draft =
  | { kind: "zone"; points: Point[]; down: boolean; free: boolean }
  | { kind: "link"; centers: Point[]; edges: Point[]; press: Point | null; pressEnd: Point | null };

/** A starter of a line-up card being dragged: where he is now, and how far from the pointer his disc was grabbed. */
interface LineupDrag {
  itemId: string;
  playerId: string;
  grab: { x: number; y: number };
  x: number;
  y: number;
  moved: boolean;
}

const HANDLE = 0.012;
/** Half the side of the area that grabs a handle, in pixels on screen: a handle is 12 px, what grabs it 22. */
const HANDLE_GRAB_PX = 11;
const HANDLE_HALF_PX = 6;
const CLOSE_TOLERANCE = 0.02;
const WHEEL_SENSITIVITY = 0.0035;
const MARKER_FADE = 0.5;
const LINK_LINE_FADE = 0.4;
const LINK_LINE_WIDTH = 8;
const MAX_FREE_POINTS = 40;

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, (a.y - b.y) * (9 / 16));

function simplify(points: Point[], max: number): Point[] {
  if (points.length <= max) return points;
  return Array.from({ length: max }, (_, i) => points[Math.round((i * (points.length - 1)) / (max - 1))]);
}

/**
 * Plays a sequence made of pieces of different videos. Two <video> elements
 * alternate (even/odd items) so the next clip is ready and dissolves can show
 * both; graphics are drawn on a canvas over the 16:9 frame.
 */
export const Viewer = forwardRef<ViewerHandle, Props>(function Viewer(props, ref) {
  const { placed, total, tool, selectedGraphicId, trackingId } = props;
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const videoA = useRef<HTMLVideoElement>(null);
  const videoB = useRef<HTMLVideoElement>(null);
  const clock = useRef({ heldMs: 0, t: 0, playing: false, last: 0 });
  const [size, setSize] = useState({ w: 640, h: 360 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const drag = useRef<Drag | null>(null);
  const lineupDrag = useRef<LineupDrag | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const hover = useRef<Point | null>(null);
  const setDraft = (d: Draft | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  const [labelEdit, setLabelEdit] = useState<{ id: string; field: "label" | "text"; at: Point; value: string } | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const masker = useRef<PlayerMasker | null>(null);
  const underCanvas = useRef<HTMLCanvasElement | null>(null);
  const bar = useRef<HTMLDivElement>(null);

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

  // Two-finger swipe or wheel over the picture moves through time.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (drag.current) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      setPlayingState(false);
      clock.current.t = Math.max(0, Math.min(latest.current.total, clock.current.t + delta * WHEEL_SENSITIVITY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setPlayingState]);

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
        // A video still seeking or loading: the clock waits for it, instead of running away and making it seek again.
        const waiting = !!single && !!el && holdClock(el.seeking, el.readyState, c.heldMs);
        c.heldMs = waiting ? c.heldMs + (now - c.last) : 0;
        if (waiting) t = c.t;
        if (single && el && el.readyState >= 2 && !el.paused && !el.seeking && single.item.kind === "clip") {
          // By the frame on screen, not by the video's clock: the graphics move with the picture, not between its frames.
          t = clockFromVideo(t, single.start, single.item.src_in, single.item.speed, presentedTimeOf(el));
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
    return () => {
      cancelAnimationFrame(raf);
      // A new key worker would otherwise be left behind at every visit to the Editor.
      masker.current?.dispose();
      masker.current = null;
    };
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
    drawFrame(ctx, W, H);
  }

  function drawFrame(ctx: CanvasRenderingContext2D, FW: number, H: number) {
    const dpr = window.devicePixelRatio || 1;
    const t = clock.current.t;
    const format = latest.current.format;
    const cut = isVertical(format);
    const win = windowWidth(format);
    // The window of the item on top, for dimming the rest.
    let shownWindow: { left: number; width: number } | null = null;
    const { placed: pl, selectedGraphicId: selected, trackingId: tracking, presenting } = latest.current;
    const d = drag.current;
    const tot = latest.current.total;
    // Where the selected graphic is on screen now, for the bar of quick edits.
    let selectedBox: ReturnType<typeof bounds> | null = null;
    // Whether the canvas already holds an opaque picture (a card, or a frame drawn here for graphics under the players).
    let opaque = false;
    for (const p of activeAt(pl, t >= tot ? tot - 0.01 : t)) {
      const local = t - p.start;
      const crossing = p.overlapIn > 0 && local < p.overlapIn;
      const video = p.item.kind === "card" ? null : (p.index % 2 === 0 ? videoA : videoB).current;
      // A card of a vertical or square montage is laid out for the format: drawn in the window, in the middle.
      const cutCard = cut && p.item.kind === "card";
      const W = cutCard ? win * FW : FW;
      shownWindow = !cut ? null : p.item.kind === "card" ? windowAt(0.5, format) : windowAt(cropCenterAt(p.item.crop, videoTime(p.item, local), format), format);
      ctx.save();
      if (cutCard) ctx.translate(((1 - win) / 2) * FW, 0);
      try {
        if (p.item.kind === "card") {
          ctx.save();
          ctx.globalAlpha = crossing ? local / p.overlapIn : 1;
          const ld = lineupDrag.current;
          const held = ld && ld.moved && ld.itemId === p.item.id && p.item.lineup ? movePlayer(p.item.lineup, ld.playerId, ld.x, ld.y) : null;
          drawCard(ctx, held ? { ...p.item, lineup: held } : p.item, W, H, true, latest.current.look);
          ctx.restore();
          const spot = held?.starters.find((x) => x.id === ld!.playerId);
          if (held && spot) {
            // The disc in hand, on the card laid out for the format.
            const shape = shapeOfFormat(format);
            const c = lineupPoint(held, spot, shape);
            ctx.save();
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 2 * dpr;
            ctx.setLineDash([5 * dpr, 4 * dpr]);
            ctx.beginPath();
            ctx.arc(c.x * W, c.y * H, lineupDiscShare(held, shape) * 1.25 * H, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
          opaque = true;
        } else if (crossing && opaque && video) {
          // Its <video> is under the canvas, behind what the outgoing item painted: the picture dissolves in here
          // instead, over the outgoing one and its graphics, as the export's xfade does.
          ctx.save();
          ctx.globalAlpha = local / p.overlapIn;
          drawPicture(ctx, video, W, H);
          ctx.restore();
        }
        const list = drawnGraphics(p.item).map((g) => (d && d.graphic.id === g.id ? d.graphic : g));
        // In a vertical or square montage a lens keeps inside the window of its clip.
        const scene = sceneOf(list, trackClock(p.item, local), latest.current.viewOf(p.item.id), videoTime(p.item, local),
          p.item.kind === "card" ? undefined : windowFor(p.item.crop, videoTime(p.item, local), format));
        let pitchLayer: HTMLCanvasElement | null = null;
        // What lies on the pitch is drawn apart, with the players cut out of it.
        if (p.item.kind !== "card" && list.some((g) => g.under && alphaAt(g, local) > 0)) {
          const layer = (underCanvas.current ??= document.createElement("canvas"));
          if (layer.width !== W || layer.height !== H) {
            layer.width = W;
            layer.height = H;
          }
          const under = layer.getContext("2d")!;
          under.clearRect(0, 0, W, H);
          for (const g of list) drawGraphic(under, g, local, W, H, scene, "under");
          const samples = latest.current.boxesOf(p.item.id);
          const mask = video ? (masker.current ??= new PlayerMasker()).of(video, samples ?? [], latest.current.viewOf(p.item.id), latest.current.frontMaskUrl(p.item.id, video.currentTime)) : null;
          if (mask) {
            under.save();
            under.globalCompositeOperation = "destination-out";
            under.drawImage(mask, 0, 0, W, H);
            under.restore();
          }
          // The picture too, on the same canvas: the page shows <video> and canvas each at its own pace, and a mask
          // made for one frame over the next one leaves a sliver of the graphic on a running player, at every frame.
          if (video && !crossing && drawPicture(ctx, video, W, H)) opaque = true;
          ctx.drawImage(layer, 0, 0);
          pitchLayer = layer;
        }
        if (p.item.kind !== "card") {
          for (const g of list) if (g.type === "lens") drawLensPicture(ctx, g, local, W, H, scene, video, pitchLayer);
        }
        for (const g of list) drawGraphic(ctx, g, local, W, H, scene, "over");
        const banner = latest.current.bannerOf(p.item.id);
        if (banner) {
          ctx.save();
          ctx.globalAlpha = crossing ? local / p.overlapIn : 1;
          if (shownWindow && p.item.kind !== "card") {
            // As in the export: the banner is laid out on the cut video.
            ctx.translate(shownWindow.left * FW, 0);
            drawBanner(ctx, banner, shownWindow.width * FW, H);
          } else {
            drawBanner(ctx, banner, W, H);
          }
          ctx.restore();
        }
        if (presenting) continue;
        const shown = list.find((g) => g.id === selected);
        if (shown) {
          drawSelection(ctx, shown, W, H, scene, dpr);
          if (alphaAt(shown, local) > 0) selectedBox = cutCard ? toCardBox(bounds(shown, scene), format) : bounds(shown, scene);
        }
        const followed = list.find((g) => g.id === tracking);
        if (followed) drawTrackHandles(ctx, followed, W, H, scene, dpr);
      } finally {
        ctx.restore();
      }
    }
    if (shownWindow) dimOutside(ctx, shownWindow, FW, H, !!latest.current.asOutput || !!presenting, dpr);
    // What is being drawn: on a card of a vertical montage, in its window.
    const onCard = onCutCard();
    ctx.save();
    if (onCard) ctx.translate(((1 - win) / 2) * FW, 0);
    const W = onCard ? win * FW : FW;
    if (d && d.mode === "create") {
      drawGraphic(ctx, { ...d.graphic, start: -1, duration: 1e9, fadeIn: 0, fadeOut: 0 }, 0, W, H, d.scene);
    }
    const dr = draftRef.current;
    if (dr) drawDraft(ctx, dr, hover.current, W, H, dpr);
    ctx.restore();
    placeBar(clock.current.playing || d || dr ? null : selectedBox);
  }

  /** The bar of quick edits just above the graphic (below when there is no room), never over it nor out of the picture. */
  function placeBar(box: ReturnType<typeof bounds> | null) {
    const el = bar.current;
    if (!el) return;
    if (!box) {
      if (el.style.visibility !== "hidden") el.style.visibility = "hidden";
      return;
    }
    const { w, h } = sizeRef.current;
    const at = barPlace(box, { w, h }, { w: el.offsetWidth, h: el.offsetHeight });
    const transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
    if (el.style.transform !== transform) el.style.transform = transform;
    if (el.style.visibility !== "visible") el.style.visibility = "visible";
  }

  const sceneAt = (p: Placed, list: Graphic[]) => {
    const local = Math.max(0, clock.current.t - p.start);
    return sceneOf(list, trackClock(p.item, local), props.viewOf(p.item.id), videoTime(p.item, local),
      p.item.kind === "card" ? undefined : windowFor(p.item.crop, videoTime(p.item, local), latest.current.format));
  };

  const toPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = canvas.current!.getBoundingClientRect();
    const pt = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    return onCutCard() ? fromCardBox(pt, latest.current.format) : pt;
  };

  /** A card of a vertical or square montage is drawn in the window: points on it are in its own frame. */
  const onCutCard = () => {
    const { placed: pl, total: tot, format } = latest.current;
    const t = clock.current.t;
    return isVertical(format) && itemAt(pl, t >= tot ? tot - 0.01 : t)?.item.kind === "card";
  };

  /** How near the pointer must be to a handle, in shares of the frame's width: never less than `HANDLE_GRAB_PX` on screen. */
  const grabRadius = () => Math.max(HANDLE, HANDLE_GRAB_PX / Math.max(1, sizeRef.current.w));

  /** The graphics on screen at the playhead, bottom to top, each with the scene of its item. */
  const candidatesAt = () => {
    const t = clock.current.t;
    return activeAt(placed, t >= total ? total - 0.01 : t).flatMap((p) => {
      const local = t - p.start;
      const scene = sceneAt(p, p.item.graphics);
      return p.item.graphics.filter((g) => local >= g.start && local <= g.start + g.duration).map((g) => ({ g, itemId: p.item.id, scene }));
    });
  };

  /** What of the selected graphic (already rebased) is under the pointer: the rim of a lens, the bend dot, a handle. */
  const gripAt = (g: Graphic, scene: Scene, pt: Point): { mode: "lensSize" | "bend" | "point"; index: number } | null => {
    const r = grabRadius();
    if (g.type === "lens") {
      const [, center] = pointsAt(g, scene);
      const away = Math.hypot(pt.x - center.x, (pt.y - center.y) * (9 / 16));
      if (Math.abs(away - (g.radius ?? LENS_RADIUS)) < r * 0.8) return { mode: "lensSize", index: -1 };
    }
    const pts = pointsAt(g, scene);
    // The nearest one: on a short arrow the areas of the ends and of the bend dot overlap.
    let best: { mode: "bend" | "point"; index: number } | null = null;
    let bestD = r;
    if (g.type === "arrow" && !g.tracks) {
      const d = dist({ x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 }, pt);
      if (d < bestD) [best, bestD] = [{ mode: "bend", index: -1 }, d];
    }
    for (const i of reshapePoints(g)) {
      const d = dist(pts[i], pt);
      if (d < bestD) [best, bestD] = [{ mode: "point", index: i }, d];
    }
    return best;
  };

  /** The pointer over the picture says what a press would do there. */
  const cursorAt = (pt: Point): string => {
    if (props.presenting) return "";
    if (trackingId) {
      const followed = candidatesAt().find((c) => c.g.id === trackingId);
      return followed && trackHandles(followed.g, followed.scene).some((h) => dist(h.point, pt) < grabRadius() * 1.3) ? "grab" : "crosshair";
    }
    if (tool || props.onPickPoint) return "crosshair";
    const candidates = candidatesAt();
    const selected = candidates.find((c) => c.g.id === selectedGraphicId);
    const grip = selected ? gripAt(rebase(selected.g, selected.scene), selected.scene, pt) : null;
    if (grip) return grip.mode === "bend" ? "grab" : "nwse-resize";
    if ([...candidates].reverse().some((c) => hitTest(c.g, pt, 0.015, c.scene))) return "move";
    const t = clock.current.t;
    const card = activeAt(placed, t >= total ? total - 0.01 : t).find((p) => p.item.kind === "card" && p.item.lineup);
    if (card?.item.kind === "card" && card.item.lineup && lineupHit(card.item.lineup, pt, shapeOfFormat(latest.current.format))) return "grab";
    return "";
  };
  const showCursor = (pt: Point | null) => {
    if (canvas.current) canvas.current.style.cursor = drag.current && drag.current.mode !== "create" ? "grabbing" : pt ? cursorAt(pt) : "";
  };

  /** New graphic on the item under the playhead. */
  const newGraphic = (type: GraphicType, points: Point[], fade = defaultFade(type)): { itemId: string; place: Placed; g: Graphic } | null => {
    const p = itemAt(placed, Math.min(clock.current.t, total - 0.01));
    if (!p) return null;
    const length = p.end - p.start;
    const local = Math.max(0, clock.current.t - p.start);
    const timing = newTiming(p.item.kind, local, length, fade);
    const base = defaults(type);
    return { itemId: p.item.id, place: p, g: {
        id: newId(), type, ...timing, points, ...base, under: canGoUnder(type) && p.item.kind !== "card",
        ground: (canGoUnder(type) || type === "lens") && p.item.kind !== "card" ? videoTime(p.item, local) : undefined,
      } };
  };

  /** Ends of lines and arrows stick to a marker they are drawn onto. */
  const withAnchors = (g: Graphic, place: Placed): Graphic => {
    if (g.type !== "line" && g.type !== "arrow") return g;
    const scene = sceneAt(place, place.item.graphics);
    const anchors = g.points.map((pt) => markerNear(place.item.graphics, pt, scene)?.id ?? null);
    return anchors.some(Boolean) ? { ...g, anchors } : { ...g, anchors: undefined };
  };

  const finishZone = (points: Point[]) => {
    setDraft(null);
    if (points.length < 3) return;
    const created = newGraphic("zone", simplify(points, MAX_FREE_POINTS));
    if (!created) return;
    finish(created.itemId, [created.g]);
  };

  /** Markers and the lines between them, as one gesture; every piece stays editable. */
  const finishLink = (centers: Point[], edges: Point[]) => {
    setDraft(null);
    // A double click also produces two clicks on the last marker.
    if (centers.length >= 3 && dist(centers[centers.length - 1], centers[centers.length - 2]) < 0.006) {
      centers = centers.slice(0, -1);
      edges = edges.slice(0, -1);
    }
    if (centers.length < 2) return;
    // Rings, then the lines between them: all fully there on the frame the players were chosen on.
    const first = newGraphic("circle", [centers[0], edges[0]], MARKER_FADE + LINK_LINE_FADE);
    if (!first) return;
    const group = newId();
    const { start, duration, fadeIn, fadeOut } = first.g;
    const markers: Graphic[] = centers.map((c, i) => ({
      ...first.g, id: newId(), points: [c, edges[i]], ring: true, group, fadeOut: Math.min(MARKER_FADE, fadeOut),
    }));
    const lineLead = (fadeIn * MARKER_FADE) / (MARKER_FADE + LINK_LINE_FADE);
    const lines: Graphic[] = markers.slice(1).map((m, i) => ({
      id: newId(), type: "line", start: start + lineLead, duration: duration - lineLead, fadeIn: fadeIn - lineLead, fadeOut: Math.min(LINK_LINE_FADE, fadeOut),
      color: m.color, width: LINK_LINE_WIDTH, points: [markers[i].points[0], m.points[0]], anchors: [markers[i].id, m.id], group, under: true, ground: first.g.ground,
    }));
    // Lines first, so they stay under the rings.
    finish(first.itemId, [...lines, ...markers]);
    props.onSelectGraphic(markers[0].id);
    props.onLinked?.(first.itemId, markers.map((m) => m.id));
  };

  const finish = (itemId: string, list: Graphic[]) => {
    props.onCreateGraphics(itemId, list);
    props.onSelectGraphic(list[list.length - 1].id);
    props.onToolDone();
  };

  const finishDraft = () => {
    const d = draftRef.current;
    if (d?.kind === "zone") finishZone(d.points);
    if (d?.kind === "link") finishLink(d.centers, d.edges);
  };

  /** A click (not a press) for text: focus given during a press is taken back by the browser. */
  const onClick = (e: React.MouseEvent) => {
    if (tool !== "text" && tool !== "timer") return;
    const pt = toPoint(e);
    const created = newGraphic(tool, [pt]);
    if (!created) return;
    props.onCreateGraphics(created.itemId, [created.g]);
    props.onSelectGraphic(created.g.id);
    props.onToolDone();
    if (tool === "text") setLabelEdit({ id: created.g.id, field: "text", at: pt, value: "" });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (props.onPickPoint) {
      props.onPickPoint(toPoint(e));
      return;
    }
    setPlayingState(false);
    const pt = toPoint(e);
    const capture = () => (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const t = clock.current.t;
    const here = activeAt(placed, t >= total ? total - 0.01 : t);
    if (trackingId) {
      for (const p of here) {
        const g = p.item.graphics.find((x) => x.id === trackingId);
        if (!g) continue;
        const scene = sceneAt(p, p.item.graphics);
        const handle = trackHandles(g, scene).find((h) => dist(h.point, pt) < Math.max(HANDLE * 1.6, grabRadius() * 1.3));
        if (handle) {
          drag.current = { graphic: g, itemId: p.item.id, mode: "track", pointIndex: handle.index, origin: pt, original: g, scene };
          capture();
        }
      }
      return;
    }
    if (tool === "text" || tool === "timer") return;
    if (tool === "zone") {
      const d = draftRef.current;
      if (d?.kind === "zone") {
        if (d.points.length >= 3 && dist(d.points[0], pt) < CLOSE_TOLERANCE) finishZone(d.points);
        else setDraft({ ...d, points: [...d.points, pt], down: true });
      } else {
        setDraft({ kind: "zone", points: [pt], down: true, free: false });
      }
      capture();
      return;
    }
    if (tool === "link") {
      const d = draftRef.current;
      const base = d?.kind === "link" ? d : { kind: "link" as const, centers: [], edges: [], press: null, pressEnd: null };
      setDraft({ ...base, press: pt, pressEnd: pt });
      capture();
      return;
    }
    if (tool) {
      const created = newGraphic(tool, tool === "curve" ? [pt, pt, pt] : [pt, pt]);
      if (!created) return;
      drag.current = { graphic: created.g, itemId: created.itemId, mode: "create", pointIndex: 1, origin: pt, original: created.g, scene: sceneAt(created.place, []) };
      capture();
      return;
    }
    // Select / move / reshape.
    const candidates = candidatesAt();
    const selected = candidates.find((c) => c.g.id === selectedGraphicId);
    if (selected) {
      const { scene, itemId } = selected;
      const g = rebase(selected.g, scene);
      const grip = gripAt(g, scene, pt);
      if (grip) {
        drag.current = { graphic: g, itemId, mode: grip.mode, pointIndex: grip.index, origin: pt, original: g, scene };
        capture();
        return;
      }
    }
    const hit = [...candidates].reverse().find((c) => hitTest(c.g, pt, 0.015, c.scene));
    props.onSelectGraphic(hit?.g.id ?? null);
    if (!hit) {
      // A line-up card: clicking it opens it in the inspector, and its discs can be dragged about the pitch.
      const card = [...here].reverse().find((p) => p.item.kind === "card" && p.item.lineup);
      if (card && card.item.kind === "card" && card.item.lineup) {
        props.onPickItem?.(card.item.id);
        const id = lineupHit(card.item.lineup, pt, shapeOfFormat(latest.current.format));
        const spot = card.item.lineup.starters.find((x) => x.id === id);
        if (spot && props.onLineupMove) {
          const at = lineupPlace(card.item.lineup, pt, shapeOfFormat(latest.current.format));
          lineupDrag.current = { itemId: card.item.id, playerId: spot.id, grab: { x: spot.x - at.x, y: spot.y - at.y }, x: spot.x, y: spot.y, moved: false };
          capture();
        }
      }
    }
    if (hit) {
      // A lens pushed into the window by a vertical montage is picked up where it is drawn.
      const start = glassInWindow(rebase(hit.g, hit.scene), hit.scene);
      drag.current = { graphic: start, itemId: hit.itemId, mode: start.type === "lens" ? "lensMove" : "move", pointIndex: -1, origin: pt, original: start, scene: hit.scene };
      capture();
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const pt = toPoint(e);
    hover.current = pt;
    showCursor(pt);
    const dr = draftRef.current;
    if (dr?.kind === "zone" && dr.down) {
      const last = dr.points[dr.points.length - 1];
      if (dr.free || (dr.points.length === 1 && dist(pt, dr.points[0]) > CLOSE_TOLERANCE * 1.2)) {
        if (dist(pt, last) > 0.003) setDraft({ ...dr, free: true, points: [...dr.points, pt] });
      }
    } else if (dr?.kind === "link" && dr.press) {
      dr.pressEnd = pt;
    }
    const ld = lineupDrag.current;
    if (ld) {
      const card = placed.find((p) => p.item.id === ld.itemId)?.item;
      if (card?.kind === "card" && card.lineup) {
        const at = lineupPlace(card.lineup, pt, shapeOfFormat(latest.current.format));
        const [x, y] = [at.x + ld.grab.x, at.y + ld.grab.y];
        // A click that trembles is not a move.
        if (ld.moved || Math.hypot((x - ld.x) * 16, (y - ld.y) * 9) > 0.06) Object.assign(ld, { x, y, moved: true });
      }
      return;
    }
    const d = drag.current;
    if (!d) return;
    if (d.mode === "move") {
      d.graphic = translate(d.original, pt.x - d.origin.x, pt.y - d.origin.y);
    } else if (d.mode === "lensMove") {
      const glass = d.original.points[1];
      d.graphic = { ...d.original, points: [d.original.points[0], { x: glass.x + pt.x - d.origin.x, y: glass.y + pt.y - d.origin.y }] };
    } else if (d.mode === "lensSize") {
      const [, center] = pointsAt(d.original, d.scene);
      d.graphic = { ...d.original, radius: Math.max(0.02, Math.min(0.4, Math.hypot(pt.x - center.x, (pt.y - center.y) * (9 / 16)))) };
    } else if (d.mode === "point" && d.graphic.type === "lens") {
      d.graphic = { ...d.original, points: [pt, d.original.points[1]] };
    } else if (d.mode === "point") {
      const at = basePoint(d.original, pt, d.scene);
      d.graphic = { ...d.graphic, points: d.graphic.points.map((q, i) => (i === d.pointIndex ? at : q)) };
    } else if (d.mode === "bend") {
      d.graphic = bendArrow(d.original, pt);
    } else if (d.mode === "track") {
      d.graphic = setKeyframe(d.original, d.pointIndex, d.scene.clock, pt);
    } else if (d.graphic.type === "lens") {
      d.graphic = { ...d.graphic, radius: Math.max(0.02, Math.hypot(pt.x - d.origin.x, (pt.y - d.origin.y) * (9 / 16))) };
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
    const dr = draftRef.current;
    if (dr?.kind === "zone") {
      if (dr.free) finishZone(dr.points);
      else setDraft({ ...dr, down: false });
    } else if (dr?.kind === "link" && dr.press) {
      const press = dr.press;
      const end = dr.pressEnd ?? press;
      // A quick click gives the standard size; a drag gives the size drawn.
      const edge = dist(press, end) >= 0.004 ? end : { x: press.x + MARKER_RX, y: press.y + MARKER_RY };
      setDraft({ ...dr, centers: [...dr.centers, press], edges: [...dr.edges, edge], press: null, pressEnd: null });
    }
    const ld = lineupDrag.current;
    lineupDrag.current = null;
    if (ld?.moved) props.onLineupMove?.(ld.itemId, ld.playerId, ld.x, ld.y);
    const d = drag.current;
    drag.current = null;
    showCursor(hover.current);
    if (!d) return;
    if (d.mode === "create") {
      let g = d.graphic;
      const [a, b] = [g.points[0], g.points[g.points.length - 1]];
      // A click without dragging gives a lens of the usual size.
      if (g.type === "lens" && (g.radius ?? 0) < 0.03) g = { ...g, radius: LENS_RADIUS };
      if (g.type !== "freehand" && g.type !== "lens" && Math.hypot(a.x - b.x, a.y - b.y) < 0.01) {
        // A click without dragging: give the shape a sensible size.
        const far = { x: a.x + 0.12, y: a.y + 0.08 };
        g = { ...g, points: g.type === "curve" ? [a, { x: a.x + 0.06, y: a.y - 0.04 }, far] : [a, far] };
      }
      if (g.type === "freehand" && g.points.length < 3) return;
      const place = placed.find((p) => p.item.id === d.itemId);
      if (!place) return;
      g = withAnchors(g, place);
      finish(d.itemId, [g]);
      if (canLabel(g) && !props.toolLocked) {
        const c = g.type === "circle" ? g.points[0] : { x: (g.points[0].x + g.points[1].x) / 2, y: (g.points[0].y + g.points[1].y) / 2 };
        setLabelEdit({ id: g.id, field: "label", at: c, value: "" });
      }
    } else if (d.graphic !== d.original) {
      if (d.mode === "lensMove" || d.mode === "lensSize" || (d.mode === "point" && d.graphic.type === "lens")) {
        props.onUpdateGraphic(d.graphic.id, { points: d.graphic.points, radius: d.graphic.radius, ground: d.graphic.ground });
      } else if (d.mode === "move") {
        props.onMoveGraphic(d.graphic.id, d.graphic.points[0].x - d.original.points[0].x, d.graphic.points[0].y - d.original.points[0].y, (o) => rebase(o, d.scene));
      } else if (d.mode === "track") {
        props.onUpdateGraphic(d.graphic.id, { tracks: d.graphic.tracks });
      } else if (d.mode === "bend") {
        props.onUpdateGraphic(d.graphic.id, { type: "curve", points: d.graphic.points, tracks: d.graphic.tracks, anchors: d.graphic.anchors, ground: d.graphic.ground });
      } else {
        const place = placed.find((p) => p.item.id === d.itemId);
        const g = place ? withAnchors(d.graphic, place) : d.graphic;
        props.onUpdateGraphic(g.id, { points: g.points, anchors: g.anchors, ground: g.ground });
      }
    }
  };

  const confirmLabel = () => {
    const edit = labelEdit;
    setLabelEdit(null);
    if (!edit) return;
    const value = edit.value.trim();
    if (edit.field === "text" && !value) props.onDeleteGraphic(edit.id);
    else if (value) props.onUpdateGraphic(edit.id, { [edit.field]: value });
  };

  useEffect(() => {
    if (tool !== "zone" && tool !== "link") setDraft(null);
  }, [tool]);

  // A tool chosen or left by its key, with the pointer still over the picture.
  useEffect(() => {
    showCursor(hover.current);
  });

  useEffect(() => {
    if (!draft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") finishDraft();
      if (e.key === "Escape") setDraft(null);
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
          className={`viewer-canvas${tool || trackingId ? " drawing" : ""}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => {
            hover.current = null;
          }}
          onClick={onClick}
          onDoubleClick={() => finishDraft()}
        />
        {labelEdit && (
          <input
            id="viewer-label"
            className="viewer-label input"
            style={{ left: `${labelEdit.at.x * 100}%`, top: `${labelEdit.at.y * 100}%` }}
            placeholder={labelEdit.field === "text" ? "Scrivi il testo, poi Invio" : "Etichetta (facoltativa), poi Invio"}
            value={labelEdit.value}
            autoFocus
            onChange={(e) => setLabelEdit({ ...labelEdit, value: e.target.value })}
            onBlur={confirmLabel}
            onKeyDown={(e) => {
              if (e.key === "Enter") confirmLabel();
              if (e.key === "Escape") {
                if (labelEdit.field === "text") props.onDeleteGraphic(labelEdit.id);
                setLabelEdit(null);
              }
              e.stopPropagation();
            }}
          />
        )}
        {props.graphicBar && !props.presenting && !tool && !trackingId && !labelEdit && (
          <div className="viewer-bar" ref={bar} style={{ visibility: "hidden" }}>{props.graphicBar}</div>
        )}
        {placed.length === 0 && <div className="viewer-empty muted">Aggiungi clip dal pannello a sinistra per iniziare il montaggio.</div>}
        {tool && !props.presenting && <div className="viewer-hint">{toolHint(tool)}</div>}
        {props.onPickPoint && !tool && !props.presenting && <div className="viewer-hint">Clicca il giocatore da seguire</div>}
      </div>
    </div>
  );
});

function toolHint(tool: Tool): string {
  switch (tool) {
    case "text":
    case "timer":
      return "Clicca dove posizionarlo";
    case "zone":
      return "Clicca un punto per giocatore (Invio o doppio clic per chiudere) oppure trascina a mano libera";
    case "link":
      return "Clicca un giocatore alla volta, o trascina per scegliere la taglia; Invio o doppio clic per chiudere";
    case "disc":
      return "Trascina un riquadro attorno al giocatore";
    case "lens":
      return "Clicca il punto da ingrandire, o trascina per scegliere la grandezza";
    case "freehand":
      return "Disegna trascinando";
    default:
      return "Trascina per disegnare";
  }
}

/**
 * The picture inside a lens: the video and what lies on the pitch, magnified. Only the preview
 * has <video>: the export does the same on the frames, in `render.py`.
 */
function drawLensPicture(
  ctx: CanvasRenderingContext2D, g: Graphic, local: number, W: number, H: number, scene: Scene,
  video: HTMLVideoElement | null, pitchLayer: HTMLCanvasElement | null,
) {
  const view = lensAt(g, local, scene);
  if (!view || !video || video.readyState < 2 || !video.videoWidth) return;
  const r = view.radius * W;
  if (r < 1) return;
  const [cx, cy, tx, ty] = [view.center.x * W, view.center.y * H, view.target.x * W, view.target.y * H];
  const half = r / view.zoom;
  // The video lies in the frame centred, with bars when it is not 16:9.
  const k = Math.min(W / video.videoWidth, H / video.videoHeight);
  const [fx, fy] = [(W - video.videoWidth * k) / 2, (H - video.videoHeight * k) / 2];
  ctx.save();
  ctx.beginPath();
  tracePlate(ctx, cx, cy, r, view.square);
  ctx.clip();
  ctx.fillStyle = "#000";
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(video, (tx - half - fx) / k, (ty - half - fy) / k, (half * 2) / k, (half * 2) / k, cx - r, cy - r, r * 2, r * 2);
  if (pitchLayer) ctx.drawImage(pitchLayer, tx - half, ty - half, half * 2, half * 2, cx - r, cy - r, r * 2, r * 2);
  ctx.restore();
}

function square(ctx: CanvasRenderingContext2D, p: Point, W: number, H: number, half: number) {
  ctx.fillRect(p.x * W - half, p.y * H - half, half * 2, half * 2);
}

function dot(ctx: CanvasRenderingContext2D, p: Point, W: number, H: number, r: number) {
  ctx.beginPath();
  ctx.arc(p.x * W, p.y * H, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

function drawSelection(ctx: CanvasRenderingContext2D, g: Graphic, W: number, H: number, scene: Scene, dpr: number) {
  const b = bounds(g, scene);
  const pts = pointsAt(g, scene);
  const accent = cssToken("--accent", "#E6AD46");
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5 * dpr;
  if (g.type === "text" || g.type === "timer") {
    ctx.setLineDash([5 * dpr, 4 * dpr]);
    ctx.strokeRect(b.x0 * W - 6, b.y0 * H - 6, (b.x1 - b.x0) * W + 12, (b.y1 - b.y0) * H + 12);
    ctx.setLineDash([]);
  }
  ctx.fillStyle = accent;
  ctx.strokeStyle = "#111";
  for (const i of reshapePoints(g)) {
    square(ctx, pts[i], W, H, HANDLE_HALF_PX * dpr);
    ctx.strokeRect(pts[i].x * W - HANDLE_HALF_PX * dpr, pts[i].y * H - HANDLE_HALF_PX * dpr, HANDLE_HALF_PX * 2 * dpr, HANDLE_HALF_PX * 2 * dpr);
  }
  ctx.strokeStyle = accent;
  ctx.fillStyle = "#ffffff";
  if (g.type === "arrow" && !g.tracks) dot(ctx, { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 }, W, H, 6 * dpr);
  if (g.type === "curve") {
    ctx.setLineDash([3 * dpr, 3 * dpr]);
    ctx.beginPath();
    ctx.moveTo(pts[0].x * W, pts[0].y * H);
    ctx.lineTo(pts[1].x * W, pts[1].y * H);
    ctx.lineTo(pts[2].x * W, pts[2].y * H);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

/** Numbered points to drag along with the player. */
function drawTrackHandles(ctx: CanvasRenderingContext2D, g: Graphic, W: number, H: number, scene: Scene, dpr: number) {
  ctx.save();
  ctx.font = `700 ${11 * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const accent = cssToken("--accent", "#E6AD46");
  trackHandles(g, scene).forEach((h, i) => {
    ctx.fillStyle = accent;
    ctx.strokeStyle = "#111";
    ctx.lineWidth = 1.5 * dpr;
    dot(ctx, h.point, W, H, 9 * dpr);
    ctx.fillStyle = "#111";
    ctx.fillText(String(i + 1), h.point.x * W, h.point.y * H);
  });
  ctx.restore();
}

function drawDraft(ctx: CanvasRenderingContext2D, d: Draft, hover: Point | null, W: number, H: number, dpr: number) {
  ctx.save();
  ctx.strokeStyle = pitchObjects.zone;
  ctx.setLineDash([6 * dpr, 6 * dpr]);
  ctx.lineWidth = 2 * dpr;
  const chain = d.kind === "zone" ? d.points : d.centers;
  ctx.beginPath();
  chain.forEach((p, i) => (i ? ctx.lineTo(p.x * W, p.y * H) : ctx.moveTo(p.x * W, p.y * H)));
  if (hover && chain.length) ctx.lineTo(hover.x * W, hover.y * H);
  ctx.stroke();
  if (d.kind === "link") {
    ctx.setLineDash([]);
    const ellipse = (c: Point, e: Point) => {
      ctx.beginPath();
      ctx.ellipse(c.x * W, c.y * H, Math.abs(e.x - c.x) * W || 1, Math.abs(e.y - c.y) * H || 1, 0, 0, Math.PI * 2);
      ctx.stroke();
    };
    d.centers.forEach((c, i) => ellipse(c, d.edges[i]));
    if (d.press && d.pressEnd && dist(d.press, d.pressEnd) >= 0.004) ellipse(d.press, d.pressEnd);
  }
  ctx.restore();
}

/** Keep each <video> on the item it shows, at the right frame. */
/** The video's current frame, letterboxed in the 16:9 canvas; false when there is none yet. */
/** A point of the whole frame in the frame of a card drawn in the window of a vertical or square montage. */
function fromCardBox(pt: Point, format: VideoFormat | undefined): Point {
  const win = windowWidth(format);
  return { x: (pt.x - (1 - win) / 2) / win, y: pt.y };
}

/** A box on such a card, back in the whole frame (for the bar of quick edits). */
function toCardBox(b: { x0: number; y0: number; x1: number; y1: number }, format: VideoFormat | undefined) {
  const win = windowWidth(format);
  const x = (v: number) => (1 - win) / 2 + v * win;
  return { ...b, x0: x(b.x0), x1: x(b.x1) };
}

/** On a vertical or square card the line-up is the 16:9 card in the middle (`drawLineupCard`): its own frame. */
/** What stays out of the cut: dimmed while editing, black in «Come uscirà» and while presenting. */
function dimOutside(ctx: CanvasRenderingContext2D, w: { left: number; width: number }, W: number, H: number, hide: boolean, dpr: number) {
  const [a, b] = [Math.round(w.left * W), Math.round((w.left + w.width) * W)];
  ctx.save();
  ctx.fillStyle = hide ? "#000000" : cssToken("--scrim", "rgba(5, 7, 9, 0.66)");
  ctx.fillRect(0, 0, a, H);
  ctx.fillRect(b, 0, W - b, H);
  if (!hide) {
    ctx.strokeStyle = cssToken("--focus", "#ffffff");
    ctx.lineWidth = Math.max(1, dpr);
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    ctx.strokeRect(a + 0.5, 0.5, b - a - 1, H - 1);
  }
  ctx.restore();
}

function drawPicture(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, W: number, H: number): boolean {
  if (video.readyState < 2 || !video.videoWidth) return false;
  const k = Math.min(W / video.videoWidth, H / video.videoHeight);
  const [fw, fh] = [video.videoWidth * k, video.videoHeight * k];
  ctx.drawImage(video, (W - fw) / 2, (H - fh) / 2, fw, fh);
  return true;
}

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
    const wanted = shown ?? (upcoming && upcoming.index % 2 === slot ? upcoming : null);
    const target = wanted?.item.kind === "card" ? null : wanted;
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
