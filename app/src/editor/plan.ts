/** Turns a sequence into the render plan the engine executes. */
import { bannerFonts, drawAll, drawBanner, drawCard, inLayer, lensAt, lineupAssets, sceneOf, stateKey, titleAssets, type Layer, type Scene } from "./graphics";
import type { GroundView } from "./ground";
import type { StudioLook } from "./theme";
import { drawnGraphics, itemLength, trackClock, videoTime, type BannerInfo, type Graphic, type Item } from "./model";

export interface OutputOptions {
  width: number;
  height: number;
  fps: number;
  codec: "h264" | "hevc";
  quality: "alta" | "media" | "leggera";
  audio: boolean;
}

export interface PlanOverlay {
  start: number;
  end: number;
  file: string;
}

export interface PlanItem {
  kind: "clip" | "freeze" | "card";
  video_id: string;
  name: string;
  src_in: number;
  src_out: number;
  speed: number;
  at: number;
  duration: number;
  transition: "cut" | "dissolve";
  transition_duration: number;
  overlays: PlanOverlay[];
  /** Layers that go under the players. */
  under: PlanOverlay[];
  /** Magnifiers: the engine works them out frame by frame on the video's own pixels. */
  lenses: PlanLens[];
}

export interface PlanLens {
  square: boolean;
  /** [frame, spot x, spot y, lens x, lens y, radius, zoom]; x, y and radius as in the drawing. */
  frames: number[][];
}

/** Where a lens is at each frame of the output in which it shows. */
export function lensFrames(g: Graphic, length: number, fps: number, sceneAt: (local: number) => Scene): PlanLens {
  const frames: number[][] = [];
  const count = Math.ceil(length * fps);
  for (let n = 0; n < count; n++) {
    const t = Math.min(length, (n + 0.5) / fps);
    const v = lensAt(g, t, sceneAt(t));
    if (v && v.radius > 0) {
      frames.push([n, v.target.x, v.target.y, v.center.x, v.center.y, v.radius, v.zoom].map((x, i) => (i ? Math.round(x * 1e5) / 1e5 : x)));
    }
  }
  return { square: !!g.square, frames };
}

export interface ExportRequest {
  name: string;
  mode: "sequence" | "clips";
  folder: string;
  output: OutputOptions;
  items: PlanItem[];
  files: Record<string, string>;
  /** Layers already sent to the engine, one by one. */
  layers?: string;
}

/** Draws the picture of one item at a local time; returns a base64 PNG or the PNG itself. */
export type LayerRenderer = (item: Item, local: number, layer?: Layer) => Promise<string | Blob>;

/** Receives each layer as it is drawn, so that a long tracked clip does not sit in memory. */
export type LayerSink = (file: string, png: string | Blob) => Promise<void>;

/**
 * Splits an item's duration into stretches where its graphics look the same;
 * one PNG per stretch (static graphics → a single layer, fades → a few frames).
 */
export function overlaySpans(
  graphics: Graphic[], length: number, fps: number, clock: (local: number) => number = (t) => t, always = "", all: Graphic[] = graphics,
  view?: GroundView | null, time: (local: number) => number = clock,
): { start: number; end: number; at: number }[] {
  if (!graphics.length && !always) return [];
  const spans: { start: number; end: number; at: number }[] = [];
  const frames = Math.ceil(length * fps);
  let currentKey: string | null = null;
  let startFrame = 0;
  for (let f = 0; f <= frames; f++) {
    const t = Math.min(length, (f + 0.5) / fps);
    const scene = sceneOf(all, clock(t), view, time(t));
    const key = f === frames ? "__end__" : always + graphics.map((g) => stateKey(g, t, scene)).filter(Boolean).join("|") || null;
    if (key !== currentKey) {
      if (currentKey) spans.push({ start: startFrame / fps, end: Math.min(length, f / fps), at: (startFrame + 0.5) / fps });
      currentKey = key;
      startFrame = f;
    }
  }
  return spans;
}

export async function buildRequest(
  items: Item[],
  options: { name: string; mode: "sequence" | "clips"; folder: string; output: OutputOptions },
  renderLayer: LayerRenderer,
  onProgress?: (done: number, total: number) => void,
  sink?: LayerSink,
  viewOf?: (item: Item) => GroundView | null,
  bannerOf?: (item: Item) => BannerInfo | null,
): Promise<ExportRequest> {
  const files: Record<string, string> = {};
  const planItems: PlanItem[] = [];
  const spansOf = (it: Item, layer: Layer) => {
    const graphics = drawnGraphics(it);
    const list = graphics.filter((g) => inLayer(g, layer));
    const banner = layer === "over" ? bannerOf?.(it) : null;
    const always = it.kind === "card" && layer === "over" ? `${it.label || "card"}|` : banner ? `${JSON.stringify({ ...banner, look: lookKey(banner.look) })}|` : "";
    return overlaySpans(list, itemLength(it), options.output.fps, (t) => trackClock(it, t), always, graphics, viewOf?.(it), (t) => videoTime(it, t));
  };
  const overs = items.map((it) => spansOf(it, "over"));
  const unders = items.map((it) => spansOf(it, "under"));
  const total = [...overs, ...unders].reduce((n, s) => n + s.length, 0);
  let done = 0;
  for (const [index, item] of items.entries()) {
    const layerFiles = async (spans: { start: number; end: number; at: number }[], layer: Layer, prefix: string) => {
      const out: PlanOverlay[] = [];
      for (const span of spans) {
        const file = `i${index}${prefix}_${out.length}.png`;
        const png = await renderLayer(item, span.at, layer);
        if (sink) await sink(file, png);
        else files[file] = png as string;
        out.push({ start: round(span.start), end: round(span.end), file });
        done += 1;
        onProgress?.(done, total);
      }
      return out;
    };
    const under = await layerFiles(unders[index], "under", "u");
    const overlays = await layerFiles(overs[index], "over", "");
    planItems.push({
      kind: item.kind,
      video_id: item.video_id,
      name: item.label,
      src_in: item.kind === "clip" ? item.src_in : 0,
      src_out: item.kind === "clip" ? item.src_out : 0,
      speed: item.kind === "clip" ? item.speed : 1,
      at: item.kind === "freeze" ? item.at : 0,
      duration: item.kind === "clip" ? 0 : item.duration,
      // A file per clip never carries transitions.
      transition: options.mode === "sequence" && index > 0 ? item.transition : "cut",
      transition_duration: item.transition_duration,
      overlays,
      under,
      lenses: item.kind === "card" ? [] : item.graphics.filter((g) => g.type === "lens").map((g) => lensFrames(g, itemLength(item), options.output.fps,
        (t) => sceneOf(item.graphics, trackClock(item, t), viewOf?.(item), videoTime(item, t)))),
    });
  }
  return { ...options, items: planItems, files };
}

const round = (t: number) => Math.round(t * 1000) / 1000;

/** A crest can be a long data URL, and this is compared for every frame. */
const lookKey = (look: StudioLook | undefined) => look && { ...look, logo: look.logo?.slice(-48) };

/** Browser renderer: draws on an offscreen canvas at the export size. */
export function canvasRenderer(
  width: number, height: number, viewOf?: (item: Item) => GroundView | null, bannerOf?: (item: Item) => BannerInfo | null, look?: StudioLook,
): LayerRenderer {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  return async (item, local, layer) => {
    if (item.kind === "card" && item.lineup && layer !== "under") await lineupAssets(item.lineup, look);
    else if (item.kind === "card" && item.title && layer !== "under") await titleAssets(item.title, look);
    ctx.clearRect(0, 0, width, height);
    // The background of a card is made by the engine.
    if (item.kind === "card" && layer !== "under") drawCard(ctx, item, width, height, false, look);
    drawAll(ctx, drawnGraphics(item), local, width, height, trackClock(item, local), layer, viewOf?.(item), videoTime(item, local));
    const banner = layer !== "under" ? bannerOf?.(item) : null;
    if (banner) {
      await bannerFonts(banner);
      drawBanner(ctx, banner, width, height);
    }
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Grafica non disegnata"))), "image/png"),
    );
  };
}
