/**
 * Edit sequences: an ordered list of clips (from tags) and freeze frames,
 * each carrying its own graphics. Pure functions, every edit returns a new doc.
 */
import type { TagEvent } from "../api/types";
import { newId } from "../analysis/tagging";

export interface Point {
  /** 0..1 across the 16:9 frame */
  x: number;
  y: number;
}

export type GraphicType =
  | "text" | "arrow" | "curve" | "line" | "circle" | "rect" | "zone" | "spotlight" | "freehand" | "timer";

export interface Graphic {
  id: string;
  type: GraphicType;
  /** Seconds from the start of the item (in output time). */
  start: number;
  duration: number;
  fadeIn: number;
  fadeOut: number;
  color: string;
  /** Stroke width in pixels at 1080p. */
  width: number;
  points: Point[];
  text?: string;
  /** Font size in pixels at 1080p. */
  size?: number;
  /** Fill opacity 0..1 for shapes. */
  fill?: number;
  dashed?: boolean;
}

interface ItemBase {
  id: string;
  video_id: string;
  label: string;
  transition: "cut" | "dissolve";
  transition_duration: number;
  graphics: Graphic[];
}

export interface ClipItem extends ItemBase {
  kind: "clip";
  src_in: number;
  src_out: number;
  speed: number;
  /** The tag the clip came from, with its bounds when it was added. */
  event_id?: string;
  event_start?: number;
  event_end?: number;
}

export interface FreezeItem extends ItemBase {
  kind: "freeze";
  at: number;
  duration: number;
}

export type Item = ClipItem | FreezeItem;

export interface SequenceDoc {
  version: 1;
  items: Item[];
}

export const emptyDoc = (): SequenceDoc => ({ version: 1, items: [] });

export const MIN_LENGTH = 0.2;
export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2];

export function itemLength(item: Item): number {
  return item.kind === "freeze" ? item.duration : Math.max(0.04, (item.src_out - item.src_in) / item.speed);
}

export interface Placed {
  item: Item;
  index: number;
  start: number;
  end: number;
  /** Seconds overlapping the previous item (dissolve). */
  overlapIn: number;
}

/** Where each item sits in the sequence; dissolves overlap the previous item. */
export function layout(doc: SequenceDoc): Placed[] {
  const out: Placed[] = [];
  let cursor = 0;
  doc.items.forEach((item, index) => {
    const length = itemLength(item);
    let overlapIn = 0;
    if (index > 0 && item.transition === "dissolve" && item.transition_duration > 0) {
      const prev = out[index - 1];
      overlapIn = Math.max(0, Math.min(item.transition_duration, prev.end - prev.start - 0.04, length - 0.04));
    }
    const start = cursor - overlapIn;
    out.push({ item, index, start, end: start + length, overlapIn });
    cursor = start + length;
  });
  return out;
}

export function totalLength(placed: Placed[]): number {
  return placed.length ? placed[placed.length - 1].end : 0;
}

export function activeAt(placed: Placed[], t: number): Placed[] {
  return placed.filter((p) => t >= p.start && t < p.end);
}

/** The item edits apply to at time t: the latest one starting there. */
export function itemAt(placed: Placed[], t: number): Placed | null {
  const active = activeAt(placed, t);
  return active[active.length - 1] ?? null;
}

/** Source time shown at sequence time t for a placed item. */
export function sourceTime(p: Placed, t: number): number {
  const item = p.item;
  if (item.kind === "freeze") return item.at;
  return item.src_in + Math.max(0, t - p.start) * item.speed;
}

export function clipFromEvent(ev: TagEvent, label: string): ClipItem {
  return {
    id: newId(), kind: "clip", video_id: ev.video_id, label, src_in: ev.start, src_out: ev.end, speed: 1,
    event_id: ev.id, event_start: ev.start, event_end: ev.end, transition: "cut", transition_duration: 0.5, graphics: [],
  };
}

/** The tag was moved or resized after the clip was added. */
export function isStale(item: Item, events: Map<string, TagEvent>): boolean {
  if (item.kind !== "clip" || !item.event_id) return false;
  const ev = events.get(item.event_id);
  if (!ev) return false;
  return Math.abs(ev.start - (item.event_start ?? ev.start)) > 0.01 || Math.abs(ev.end - (item.event_end ?? ev.end)) > 0.01;
}

const withItems = (doc: SequenceDoc, items: Item[]): SequenceDoc => ({ ...doc, items });

export function addItems(doc: SequenceDoc, items: Item[], at = doc.items.length): SequenceDoc {
  const list = [...doc.items];
  list.splice(at, 0, ...items);
  return withItems(doc, list);
}

export function moveItem(doc: SequenceDoc, from: number, to: number): SequenceDoc {
  if (from === to || from < 0 || from >= doc.items.length) return doc;
  const list = [...doc.items];
  const [moved] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(to, list.length)), 0, moved);
  return withItems(doc, list);
}

export function updateItem(doc: SequenceDoc, id: string, patch: Partial<ClipItem> | Partial<FreezeItem>): SequenceDoc {
  return withItems(doc, doc.items.map((it) => (it.id === id ? ({ ...it, ...patch } as Item) : it)));
}

export function removeItem(doc: SequenceDoc, id: string): SequenceDoc {
  return withItems(doc, doc.items.filter((it) => it.id !== id));
}

/**
 * Trim an edge by `delta` seconds of sequence time (positive = later).
 * Clips stay inside their video; graphics keep their time from the item start.
 */
export function trimItem(doc: SequenceDoc, id: string, edge: "start" | "end", delta: number, videoDuration: number): SequenceDoc {
  const item = doc.items.find((it) => it.id === id);
  if (!item) return doc;
  if (item.kind === "freeze") {
    if (edge === "start") return doc;
    return updateItem(doc, id, { duration: Math.max(MIN_LENGTH, round(item.duration + delta)) });
  }
  const d = delta * item.speed;
  if (edge === "start") {
    const src_in = round(Math.min(Math.max(0, item.src_in + d), item.src_out - MIN_LENGTH));
    return updateItem(doc, id, { src_in });
  }
  const max = videoDuration > 0 ? videoDuration : Infinity;
  const src_out = round(Math.max(Math.min(max, item.src_out + d), item.src_in + MIN_LENGTH));
  return updateItem(doc, id, { src_out });
}

const round = (t: number) => Math.round(t * 1000) / 1000;

/** Cut the clip under the playhead in two. */
export function splitAt(doc: SequenceDoc, t: number): { doc: SequenceDoc; second: string | null } {
  const p = itemAt(layout(doc), t);
  if (!p || p.item.kind !== "clip") return { doc, second: null };
  const local = t - p.start;
  if (local < MIN_LENGTH || p.end - t < MIN_LENGTH) return { doc, second: null };
  const item = p.item;
  const cut = round(item.src_in + local * item.speed);
  const first: ClipItem = { ...item, src_out: cut, graphics: item.graphics.filter((g) => g.start < local) };
  const second: ClipItem = {
    ...item,
    id: newId(),
    src_in: cut,
    transition: "cut",
    graphics: item.graphics.filter((g) => g.start >= local).map((g) => ({ ...g, start: round(g.start - local) })),
  };
  const items = [...doc.items];
  items.splice(p.index, 1, first, second);
  return { doc: withItems(doc, items), second: second.id };
}

/** Insert a freeze frame at the playhead (splitting the clip there). */
export function insertFreeze(doc: SequenceDoc, t: number, duration = 3): { doc: SequenceDoc; freeze: string | null } {
  const placed = layout(doc);
  const p = itemAt(placed, t);
  if (!p) return { doc, freeze: null };
  const freeze: FreezeItem = {
    id: newId(), kind: "freeze", video_id: p.item.video_id, at: round(sourceTime(p, t)), duration,
    label: `Fermo immagine · ${p.item.label}`, transition: "cut", transition_duration: 0.5, graphics: [],
  };
  if (p.item.kind === "freeze") return { doc: addItems(doc, [freeze], p.index + 1), freeze: freeze.id };
  const local = t - p.start;
  if (local < MIN_LENGTH) return { doc: addItems(doc, [freeze], p.index), freeze: freeze.id };
  if (p.end - t < MIN_LENGTH) return { doc: addItems(doc, [freeze], p.index + 1), freeze: freeze.id };
  const split = splitAt(doc, t);
  const index = split.doc.items.findIndex((it) => it.id === split.second);
  return { doc: addItems(split.doc, [freeze], index), freeze: freeze.id };
}

export function addGraphic(doc: SequenceDoc, itemId: string, g: Graphic): SequenceDoc {
  return withItems(doc, doc.items.map((it) => (it.id === itemId ? { ...it, graphics: [...it.graphics, g] } : it)));
}

export function updateGraphic(doc: SequenceDoc, graphicId: string, patch: Partial<Graphic>): SequenceDoc {
  return withItems(
    doc,
    doc.items.map((it) =>
      it.graphics.some((g) => g.id === graphicId)
        ? { ...it, graphics: it.graphics.map((g) => (g.id === graphicId ? { ...g, ...patch } : g)) }
        : it,
    ),
  );
}

export function removeGraphic(doc: SequenceDoc, graphicId: string): SequenceDoc {
  return withItems(doc, doc.items.map((it) => ({ ...it, graphics: it.graphics.filter((g) => g.id !== graphicId) })));
}

export function findGraphic(doc: SequenceDoc, graphicId: string): { item: Item; graphic: Graphic } | null {
  for (const item of doc.items) {
    const graphic = item.graphics.find((g) => g.id === graphicId);
    if (graphic) return { item, graphic };
  }
  return null;
}

/** Make an older or partial document safe to use. */
export function normalizeDoc(raw: unknown): SequenceDoc {
  const doc = raw as Partial<SequenceDoc> | null;
  const items = Array.isArray(doc?.items) ? doc!.items : [];
  return {
    version: 1,
    items: items.map((it) => {
      const base: Partial<Item> = it;
      return {
        ...base,
        transition: base.transition ?? "cut",
        transition_duration: base.transition_duration ?? 0.5,
        graphics: base.graphics ?? [],
        label: base.label ?? "",
      } as Item;
    }),
  };
}

export function sequenceLengthOf(items: Item[]): number {
  return totalLength(layout({ version: 1, items }));
}
