/** Turns a sequence into the render plan the engine executes. */
import { bannerFonts, drawAll, drawBanner, drawCard, inLayer, lensAt, lineupAssets, numbersAssets, sceneOf, stateKey, titleAssets, type CutWindow, type Layer, type Scene } from "./graphics";
import type { GroundView } from "./ground";
import type { StudioLook } from "./theme";
import { drawnGraphics, itemLength, trackClock, videoTime, type BannerInfo, type Graphic, type Item } from "./model";
import { cropFrames, isVertical, outputSize, windowFor, type VideoFormat } from "./crop";

/** The window of a clip or freeze at a moment of it, in a vertical or square montage (cards have none). */
export const itemWindow = (item: Item, local: number, format: VideoFormat | undefined): CutWindow | undefined =>
  item.kind === "card" ? undefined : windowFor(item.crop, videoTime(item, local), format);

export interface OutputOptions {
  width: number;
  height: number;
  fps: number;
  codec: "h264" | "hevc";
  quality: "alta" | "media" | "leggera";
  audio: boolean;
  /** Vertical and square formats: the size of the video after the window is cut (0 = no cut). */
  crop_width?: number;
  crop_height?: number;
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
  /** Vertical and square formats: centre of the window (0..1 across the 16:9 frame) at each frame, or one value. */
  crop?: number[];
  /** Layers drawn at the size of the cut video, laid over it after the cut (the banner). */
  post?: PlanOverlay[];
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

/** A whole montage, one file per item, or one freeze frame as a picture (F10a). */
export type ExportMode = "sequence" | "clips" | "still";

export interface ExportRequest {
  name: string;
  mode: ExportMode;
  folder: string;
  output: OutputOptions;
  items: PlanItem[];
  files: Record<string, string>;
  /** Layers already sent to the engine, one by one. */
  layers?: string;
}

/** What a layer holds: graphics under or over the players, or (cut formats) what goes on the cut video. */
export type PlanLayer = Layer | "post";

/** Draws the picture of one item at a local time; returns a base64 PNG or the PNG itself. */
export type LayerRenderer = (item: Item, local: number, layer?: PlanLayer) => Promise<string | Blob>;

/** Receives each layer as it is drawn, so that a long tracked clip does not sit in memory. */
export type LayerSink = (file: string, png: string | Blob) => Promise<void>;

/**
 * Splits an item's duration into stretches where its graphics look the same;
 * one PNG per stretch (static graphics → a single layer, fades → a few frames).
 */
export function overlaySpans(
  graphics: Graphic[], length: number, fps: number, clock: (local: number) => number = (t) => t, always = "", all: Graphic[] = graphics,
  view?: GroundView | null, time: (local: number) => number = clock, window?: (local: number) => CutWindow | undefined,
): { start: number; end: number; at: number }[] {
  if (!graphics.length && !always) return [];
  const spans: { start: number; end: number; at: number }[] = [];
  const frames = Math.ceil(length * fps);
  let currentKey: string | null = null;
  let startFrame = 0;
  for (let f = 0; f <= frames; f++) {
    const t = Math.min(length, (f + 0.5) / fps);
    const scene = sceneOf(all, clock(t), view, time(t), window?.(t));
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
  options: { name: string; mode: ExportMode; folder: string; output: OutputOptions; format?: VideoFormat; stillAt?: number },
  renderLayer: LayerRenderer,
  onProgress?: (done: number, total: number) => void,
  sink?: LayerSink,
  viewOf?: (item: Item) => GroundView | null,
  bannerOf?: (item: Item) => BannerInfo | null,
): Promise<ExportRequest> {
  const { format, stillAt, ...rest } = options;
  // A picture (F10a): one frame, with the graphics as they are at `stillAt` of the freeze (where the playhead is).
  const still = options.mode === "still" && stillAt !== undefined ? stillAt : null;
  const frame = 1 / options.output.fps;
  const pick = (spans: { start: number; end: number; at: number }[]) =>
    still === null ? spans : spans.filter((s) => s.start <= still + 1e-6 && still < s.end - 1e-6).slice(0, 1).map(() => ({ start: 0, end: frame, at: still }));
  const cut = isVertical(format);
  const output: OutputOptions = cut
    ? { ...options.output, crop_width: outputSize(format, options.output.height).width, crop_height: outputSize(format, options.output.height).height }
    : options.output;
  const files: Record<string, string> = {};
  const planItems: PlanItem[] = [];
  const bannerKey = (it: Item) => {
    const banner = bannerOf?.(it);
    return banner ? `${JSON.stringify({ ...banner, look: lookKey(banner.look) })}|` : "";
  };
  const spansOf = (it: Item, layer: PlanLayer) => {
    const length = itemLength(it);
    // The banner of a cut video is drawn on the cut video, at its size: alone in its layer.
    if (layer === "post") return pick(cut && it.kind !== "card" && bannerKey(it) ? overlaySpans([], length, output.fps, undefined, bannerKey(it)) : []);
    const graphics = drawnGraphics(it);
    const list = graphics.filter((g) => inLayer(g, layer));
    const always = it.kind === "card" && layer === "over" ? `${it.label || "card"}|` : layer === "over" && !cut ? bannerKey(it) : "";
    return pick(overlaySpans(list, length, output.fps, (t) => trackClock(it, t), always, graphics, viewOf?.(it), (t) => videoTime(it, t), (t) => itemWindow(it, t, format)));
  };
  const overs = items.map((it) => spansOf(it, "over"));
  const unders = items.map((it) => spansOf(it, "under"));
  const posts = items.map((it) => spansOf(it, "post"));
  const total = [...overs, ...unders, ...posts].reduce((n, s) => n + s.length, 0);
  let done = 0;
  for (const [index, item] of items.entries()) {
    const layerFiles = async (spans: { start: number; end: number; at: number }[], layer: PlanLayer, prefix: string) => {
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
    const post = await layerFiles(posts[index], "post", "p");
    planItems.push({
      kind: item.kind,
      video_id: item.video_id,
      name: item.label,
      src_in: item.kind === "clip" ? item.src_in : 0,
      src_out: item.kind === "clip" ? item.src_out : 0,
      speed: item.kind === "clip" ? item.speed : 1,
      at: item.kind === "freeze" ? item.at : 0,
      duration: item.kind === "clip" ? 0 : still !== null ? frame : item.duration,
      // A file per clip never carries transitions.
      transition: options.mode === "sequence" && index > 0 ? item.transition : "cut",
      transition_duration: item.transition_duration,
      overlays,
      under,
      lenses: item.kind === "card" ? [] : item.graphics.filter((g) => g.type === "lens").map((g) => {
        const sceneAt = (t: number) => sceneOf(item.graphics, trackClock(item, t), viewOf?.(item), videoTime(item, t), itemWindow(item, t, format));
        if (still === null) return lensFrames(g, itemLength(item), output.fps, sceneAt);
        const n = Math.min(Math.max(0, Math.floor(still * output.fps)), Math.ceil(itemLength(item) * output.fps) - 1);
        const lens = lensFrames(g, itemLength(item), output.fps, sceneAt);
        return { ...lens, frames: lens.frames.filter((row) => row[0] === n).map((row) => [0, ...row.slice(1)]) };
      }).filter((lens) => lens.frames.length || still === null),
      ...(cut && item.kind !== "card" ? { crop: cropFrames(item.crop, still !== null ? frame : itemLength(item), output.fps, format, (t) => videoTime(item, still ?? t)), post } : {}),
    });
  }
  return { ...rest, output, items: planItems, files };
}

const round = (t: number) => Math.round(t * 1000) / 1000;

/** A crest can be a long data URL, and this is compared for every frame. */
const lookKey = (look: StudioLook | undefined) => look && { ...look, logo: look.logo?.slice(-48) };

/**
 * Browser renderer: draws on an offscreen canvas at the export size. With a vertical or square format,
 * cards and the banner are drawn at the size of the cut video (they are laid out for it).
 */
export function canvasRenderer(
  width: number, height: number, viewOf?: (item: Item) => GroundView | null, bannerOf?: (item: Item) => BannerInfo | null, look?: StudioLook,
  format?: VideoFormat,
): LayerRenderer {
  const make = (w: number, h: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    return canvas;
  };
  const full = make(width, height);
  const cut = isVertical(format) ? make(outputSize(format, height).width, outputSize(format, height).height) : full;
  return async (item, local, layer) => {
    if (item.kind === "card" && item.numbers && layer !== "under") await numbersAssets(item.numbers, look);
    else if (item.kind === "card" && item.lineup && layer !== "under") await lineupAssets(item.lineup, look);
    else if (item.kind === "card" && item.title && layer !== "under") await titleAssets(item.title, look);
    const canvas = item.kind === "card" || layer === "post" ? cut : full;
    const [w, h] = [canvas.width, canvas.height];
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, w, h);
    // The background of a card is made by the engine.
    if (item.kind === "card" && layer !== "under") drawCard(ctx, item, w, h, false, look);
    if (layer !== "post") drawAll(ctx, drawnGraphics(item), local, w, h, trackClock(item, local), layer, viewOf?.(item), videoTime(item, local), itemWindow(item, local, format));
    // The banner goes with the graphics over the players, or alone on the cut video.
    const banner = layer === "post" || (layer !== "under" && canvas === full) ? bannerOf?.(item) : null;
    if (banner && item.kind !== "card") {
      await bannerFonts(banner);
      drawBanner(ctx, banner, w, h);
    }
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Grafica non disegnata"))), "image/png"),
    );
  };
}
