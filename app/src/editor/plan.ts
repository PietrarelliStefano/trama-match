/** Turns a sequence into the render plan the engine executes. */
import { stateKey, drawAll } from "./graphics";
import { itemLength, type Graphic, type Item } from "./model";

export interface OutputOptions {
  width: number;
  height: number;
  fps: number;
  codec: "h264" | "hevc";
  quality: "alta" | "media";
  audio: boolean;
}

export interface PlanOverlay {
  start: number;
  end: number;
  file: string;
}

export interface PlanItem {
  kind: "clip" | "freeze";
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
}

export interface ExportRequest {
  name: string;
  mode: "sequence" | "clips";
  folder: string;
  output: OutputOptions;
  items: PlanItem[];
  files: Record<string, string>;
}

/** Draws the graphics of one item at a local time; returns base64 PNG. */
export type LayerRenderer = (graphics: Graphic[], local: number) => Promise<string>;

/**
 * Splits an item's duration into stretches where its graphics look the same;
 * one PNG per stretch (static graphics → a single layer, fades → a few frames).
 */
export function overlaySpans(graphics: Graphic[], length: number, fps: number): { start: number; end: number; at: number }[] {
  if (!graphics.length) return [];
  const spans: { start: number; end: number; at: number }[] = [];
  const frames = Math.ceil(length * fps);
  let currentKey: string | null = null;
  let startFrame = 0;
  for (let f = 0; f <= frames; f++) {
    const t = Math.min(length, (f + 0.5) / fps);
    const key = f === frames ? "__end__" : graphics.map((g) => stateKey(g, t)).filter(Boolean).join("|") || null;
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
): Promise<ExportRequest> {
  const files: Record<string, string> = {};
  const planItems: PlanItem[] = [];
  const spansPerItem = items.map((it) => overlaySpans(it.graphics, itemLength(it), options.output.fps));
  const total = spansPerItem.reduce((n, s) => n + s.length, 0);
  let done = 0;
  for (const [index, item] of items.entries()) {
    const overlays: PlanOverlay[] = [];
    for (const span of spansPerItem[index]) {
      const file = `i${index}_${overlays.length}.png`;
      files[file] = await renderLayer(item.graphics, span.at);
      overlays.push({ start: round(span.start), end: round(span.end), file });
      done += 1;
      onProgress?.(done, total);
    }
    planItems.push({
      kind: item.kind,
      video_id: item.video_id,
      name: item.label,
      src_in: item.kind === "clip" ? item.src_in : 0,
      src_out: item.kind === "clip" ? item.src_out : 0,
      speed: item.kind === "clip" ? item.speed : 1,
      at: item.kind === "freeze" ? item.at : 0,
      duration: item.kind === "freeze" ? item.duration : 0,
      // A file per clip never carries transitions.
      transition: options.mode === "sequence" && index > 0 ? item.transition : "cut",
      transition_duration: item.transition_duration,
      overlays,
    });
  }
  return { ...options, items: planItems, files };
}

const round = (t: number) => Math.round(t * 1000) / 1000;

/** Browser renderer: draws on an offscreen canvas at the export size. */
export function canvasRenderer(width: number, height: number): LayerRenderer {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  return async (graphics, local) => {
    ctx.clearRect(0, 0, width, height);
    drawAll(ctx, graphics, local, width, height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Grafica non disegnata"))), "image/png"),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  };
}
