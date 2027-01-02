/**
 * Edit sequences: an ordered list of clips (from tags) and freeze frames,
 * each carrying its own graphics. Pure functions, every edit returns a new doc.
 */
import type { TagEvent } from "../api/types";
import { newId } from "../analysis/tagging";
import { translate } from "./graphics";
import { lineupLabel, normalizeLineup, type LineupCard } from "./lineupCard";
import { normalizeNumbers, numbersLabel, type NumbersCard } from "./numbersCard";
import type { StudioLook, StudioTheme } from "./theme";
import { normalizeFormat, type Crop, type VideoFormat } from "./crop";

export interface Point {
  /** 0..1 across the 16:9 frame */
  x: number;
  y: number;
}

export type GraphicType =
  | "text" | "arrow" | "curve" | "line" | "disc" | "circle" | "rect" | "zone" | "spotlight" | "lens" | "freehand" | "timer";

/** A position of one point of a graphic; `t` as given by `trackClock`. */
export interface Keyframe {
  t: number;
  x: number;
  y: number;
  /** Placed by hand: the path goes exactly through it, it is not steadied away. */
  hand?: boolean;
}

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
  /** Short text in the middle of a shape, always horizontal. */
  label?: string;
  /** Text without its dark box. */
  noBox?: boolean;
  /** Radians, around the centre of the shape. */
  rotation?: number;
  /** Thick marker with a dark outline and no fill. */
  ring?: boolean;
  /** How thick the ring is, as a share of the marker's size. */
  band?: number;
  /** The line that closes the shape of a group's coloured area: it goes away with the area. */
  closes?: boolean;
  /** A small light running around the ring. */
  glow?: "white" | "match";
  /** Enters from white, opening vertically. */
  flash?: boolean;
  /** Vertical beam of light rising from the point (replaces ellipse and ring). */
  beam?: boolean;
  /** Spotlight: a cone of light coming down on the ellipse. */
  cone?: boolean;
  /** Lies on the pitch: players stay in front of it. */
  under?: boolean;
  /** Lens: how much it magnifies. Its points are the spot magnified, then where the lens is. */
  zoom?: number;
  /** Lens: half its size, as a share of the frame's width. */
  radius?: number;
  /** Lens: a rectangle instead of a circle. */
  square?: boolean;
  /** Spotlight: also darken the rest of the picture. */
  darken?: boolean;
  /**
   * Lies flat on the grass, in perspective, and stays put when the camera moves. The value is the
   * moment of the video the points refer to (they are where they were drawn, in that picture).
   */
  ground?: number;
  /** Positions over time, by point index. Shapes that move as a block only use "0" (their centre). */
  tracks?: Record<string, Keyframe[]>;
  /** Per point: the marker this point stays attached to. */
  anchors?: (string | null)[];
  /** Graphics made by one gesture (linked markers) move and change together. */
  group?: string;
  /** Polygon with no outline: the coloured area between linked markers. */
  fillOnly?: boolean;
}

interface ItemBase {
  id: string;
  video_id: string;
  label: string;
  transition: "cut" | "dissolve";
  transition_duration: number;
  graphics: Graphic[];
  /** Banner of this item; the title defaults to the label. */
  banner_title?: string;
  banner_text?: string;
  banner_hidden?: boolean;
  /** Vertical and square formats: the window cut from the 16:9 frame (cards have none). */
  crop?: Crop;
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

/** The opening card of a video study: team, phase, crest and who made it. */
export interface TitleCard {
  eyebrow: string;
  team: string;
  /** One line per row. */
  phase: string;
  text: string;
  credit_label: string;
  credits: string;
  /** Only on older cards: the crest now comes from the sequence's theme. */
  logo?: string;
}

/** A title on a plain background; the text is the item's label, unless it has a title layout. */
export interface CardItem extends ItemBase {
  kind: "card";
  duration: number;
  title?: TitleCard;
  /** The line-up card: the eleven on a pitch, bench and coach. */
  lineup?: LineupCard;
  /** The «Numeri» card: last results and averages against the opponents, as the report counts them. */
  numbers?: NumbersCard;
}

export type Item = ClipItem | FreezeItem | CardItem;

/** The band along the bottom of the clips, for the whole sequence. */
export interface BannerSettings {
  on: boolean;
  team: string;
}

export interface SequenceDoc {
  version: 1;
  items: Item[];
  banner?: BannerSettings;
  /** Crest and colours chosen for this sequence. */
  theme?: StudioTheme;
  /** Shape of the exported video; 16:9 when missing. */
  format?: VideoFormat;
}

/** What one item's banner says. */
export interface BannerInfo {
  number: number;
  total: number;
  title: string;
  text: string;
  team: string;
  look?: StudioLook;
}

export const emptyDoc = (): SequenceDoc => ({ version: 1, items: [] });

export const MIN_LENGTH = 0.2;
export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2];
export const FREEZE_PRESETS = [1, 1.5, 2, 2.5, 3, 3.5, 4, 5];
export const ANIM_PRESETS = [0.3, 0.5, 1, 1.5, 2, 3];
export const CARD_LENGTH = 2.5;
export const TITLE_LENGTH = 2;
export const LINEUP_LENGTH = 5;
export const NUMBERS_LENGTH = 6;

export function itemLength(item: Item): number {
  return item.kind === "clip" ? Math.max(0.04, (item.src_out - item.src_in) / item.speed) : item.duration;
}

/** The graphics as drawn: a card has no players, so nothing on it goes under them. */
export function drawnGraphics(item: Item): Graphic[] {
  return item.kind === "card" && item.graphics.some((g) => g.under) ? item.graphics.map((g) => (g.under ? { ...g, under: undefined } : g)) : item.graphics;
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
      // Only the part of the previous item not already in its own dissolve: never three items at once
      // (the preview has two <video>s). render.py applies the same clamp.
      overlapIn = Math.max(0, Math.min(item.transition_duration, prev.end - prev.start - prev.overlapIn - 0.04, length - 0.04));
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
  if (item.kind === "card") return 0;
  return item.src_in + Math.max(0, t - p.start) * item.speed;
}

/** The moment of the video shown at this local time of an item. */
export function videoTime(item: Item, local: number): number {
  return item.kind === "clip" ? item.src_in + Math.max(0, local) * item.speed : item.kind === "freeze" ? item.at : 0;
}

/**
 * The time tracks are written in. On a clip it is video time, so a tracked
 * graphic stays on its player when the clip is trimmed, split or slowed down.
 */
export function trackClock(item: Item, local: number): number {
  return item.kind === "clip" ? item.src_in + Math.max(0, local) * item.speed : local;
}

/** Item-local time of a clock value (inverse of `trackClock`). */
export function localOfClock(item: Item, clock: number): number {
  return item.kind === "clip" ? (clock - item.src_in) / item.speed : clock;
}

/** A whole video from outside the tagging; trimmed and edited like any other clip. */
export function clipFromVideo(video: { id: string; duration: number; file_name: string }): ClipItem {
  return {
    id: newId(), kind: "clip", video_id: video.id, label: video.file_name.replace(/\.[^.]+$/, ""), src_in: 0, src_out: video.duration, speed: 1,
    transition: "cut", transition_duration: 0.5, graphics: [],
  };
}

export function newCard(label = "Titolo"): CardItem {
  return { id: newId(), kind: "card", video_id: "", label, duration: CARD_LENGTH, transition: "cut", transition_duration: 0.5, graphics: [] };
}

/** "2026-10-16" → "2026/27": a season starts in July. */
export function seasonOf(date: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(date);
  if (!m) return "";
  const first = Number(m[1]) - (Number(m[2]) < 7 ? 1 : 0);
  return `${first}/${String((first + 1) % 100).padStart(2, "0")}`;
}

/** The name a title card has in the timeline. */
export const titleLabel = (t: TitleCard) => [t.team, t.phase.replace(/\s*\n\s*/g, " ")].filter(Boolean).join(" · ") || "Titolo";

export function newTitleCard(from: { team: string; competition: string; matchDate: string; credits: string }): CardItem {
  const heading = [from.competition, seasonOf(from.matchDate)].filter(Boolean).join(" ");
  const title: TitleCard = {
    eyebrow: ["TEAM STUDIO", heading.toUpperCase()].filter(Boolean).join(" · "),
    team: from.team, phase: "", text: "", credit_label: "MATCH ANALYSIS", credits: from.credits,
  };
  return { ...newCard(titleLabel(title)), duration: TITLE_LENGTH, title };
}

/** A card showing a line-up; it is named after what it says. */
export function newLineupCard(lineup: LineupCard): CardItem {
  return { ...newCard(lineupLabel(lineup)), duration: LINEUP_LENGTH, lineup };
}

/** A card with the team's last results and averages; it is named after the team. */
export function newNumbersCard(numbers: NumbersCard): CardItem {
  return { ...newCard(numbersLabel(numbers)), duration: NUMBERS_LENGTH, numbers };
}

/** Changes the line-up of a card, and its name in the timeline with it. */
export function setLineup(doc: SequenceDoc, id: string, lineup: LineupCard): SequenceDoc {
  const item = doc.items.find((it) => it.id === id);
  if (!item || item.kind !== "card" || !item.lineup || item.lineup === lineup) return doc;
  return updateItem(doc, id, { lineup, label: lineupLabel(lineup) });
}

export function clipFromEvent(ev: TagEvent, label: string): ClipItem {
  return {
    id: newId(), kind: "clip", video_id: ev.video_id, label, src_in: ev.start, src_out: ev.end, speed: 1,
    event_id: ev.id, event_start: ev.start, event_end: ev.end, transition: "cut", transition_duration: 0.5, graphics: [],
    ...(ev.note ? { banner_text: ev.note } : {}),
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

export function updateItem(doc: SequenceDoc, id: string, patch: Partial<ClipItem> | Partial<FreezeItem> | Partial<CardItem>): SequenceDoc {
  return withItems(doc, doc.items.map((it) => (it.id === id ? ({ ...it, ...patch } as Item) : it)));
}

/** Shape of the exported video. Windows already placed stay: back to 16:9 they are simply not used. */
export function setFormat(doc: SequenceDoc, format: VideoFormat): SequenceDoc {
  const { format: _old, ...rest } = doc;
  void _old;
  return format === "16:9" ? rest : { ...rest, format };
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
  if (item.kind !== "clip") {
    if (edge === "start") return doc;
    return setDuration(doc, id, round(item.duration + delta));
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

/** New length of a freeze or card; graphics that lasted to its end still do. */
export function setDuration(doc: SequenceDoc, id: string, duration: number): SequenceDoc {
  const item = doc.items.find((it) => it.id === id);
  if (!item || item.kind === "clip") return doc;
  const length = Math.max(MIN_LENGTH, duration);
  const graphics = item.graphics.map((g) =>
    g.start + g.duration >= item.duration - 0.01 || g.start + g.duration > length
      ? { ...g, duration: Math.max(0.1, length - g.start) }
      : g,
  );
  return updateItem(doc, id, { duration: length, graphics });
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
  if (!p || p.item.kind === "card") return { doc, freeze: null };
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

/** How far into a new freeze frame the playhead goes: what is drawn there still has room to fade in before it. */
export const FREEZE_LEAD = 1;

/**
 * Where the playhead goes after an item was inserted, so that the viewer shows it and what is drawn next
 * lands on it: just inside a card, and into a freeze frame by up to `FREEZE_LEAD` (never past its first third).
 */
export function playheadFor(placed: Placed[], itemId: string): number | null {
  const p = placed.find((x) => x.item.id === itemId);
  if (!p) return null;
  const length = p.end - p.start;
  // Past the dissolve, where only this item is on screen.
  const inside = p.item.kind === "freeze" ? Math.min(FREEZE_LEAD, length / 3) : 0.001;
  return p.start + Math.min(Math.max(inside, p.overlapIn + 0.001), Math.max(0, length - 0.01));
}

/**
 * The index a new card is inserted at. A title opens the montage, unless an item is selected (then it opens
 * that one); the other cards go before the clip under the playhead (after it, if it is a card), or at the end.
 */
export function cardIndex(doc: SequenceDoc, kind: "title" | "card" | "lineup" | "numbers", t: number, selectedItemId: string | null = null): number {
  if (kind === "title") {
    const selected = selectedItemId ? doc.items.findIndex((it) => it.id === selectedItemId) : -1;
    return Math.max(0, selected);
  }
  const under = itemAt(layout(doc), t);
  if (!under) return doc.items.length;
  // After a card (the title just made, with the playhead on it), before a clip or a freeze frame.
  return under.item.kind === "card" ? under.index + 1 : under.index;
}

export function addGraphics(doc: SequenceDoc, itemId: string, list: Graphic[]): SequenceDoc {
  return withItems(doc, doc.items.map((it) => (it.id === itemId ? { ...it, graphics: [...it.graphics, ...list] } : it)));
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

export function groupOf(item: Item, g: Graphic): Graphic[] {
  return g.group ? item.graphics.filter((o) => o.group === g.group) : [g];
}

/** Remove a graphic with its whole group. */
export function removeWithGroup(doc: SequenceDoc, graphicId: string): SequenceDoc {
  const found = findGraphic(doc, graphicId);
  if (!found) return doc;
  const gone = new Set(groupOf(found.item, found.graphic).map((g) => g.id));
  return withItems(doc, doc.items.map((it) => (it === found.item
    ? {
        ...it,
        graphics: it.graphics
          .filter((g) => !gone.has(g.id))
          .map((g) => (g.anchors?.some((a) => a && gone.has(a)) ? { ...g, anchors: g.anchors.map((a) => (a && gone.has(a) ? null : a)) } : g)),
      }
    : it)));
}

/** Fields a change of one graphic passes on to its group. */
const GROUP_FIELDS: (keyof Graphic)[] = ["color", "dashed", "under"];
const SAME_TYPE_FIELDS: (keyof Graphic)[] = ["width", "fill", "ring", "band", "glow", "flash", "beam", "fadeIn", "fadeOut"];

/**
 * Change a graphic; its group follows: colour for all, style for the same
 * kind, and times by the same shift, so lines still enter after their markers.
 */
export function patchGraphic(doc: SequenceDoc, graphicId: string, patch: Partial<Graphic>): SequenceDoc {
  const found = findGraphic(doc, graphicId);
  if (!found) return doc;
  const { graphic: g, item } = found;
  if (!g.group) return updateGraphic(doc, graphicId, patch);
  const length = itemLength(item);
  const shift = patch.start !== undefined ? patch.start - g.start : 0;
  const endShift = (patch.start ?? g.start) + (patch.duration ?? g.duration) - (g.start + g.duration);
  const graphics = item.graphics.map((o) => {
    if (o.id === g.id) return { ...o, ...patch };
    if (o.group !== g.group) return o;
    const next: Graphic = { ...o };
    const assign = (keys: (keyof Graphic)[]) => {
      for (const k of keys) if (k in patch) (next as unknown as Record<string, unknown>)[k] = patch[k];
    };
    assign(GROUP_FIELDS);
    if (o.type === g.type) assign(SAME_TYPE_FIELDS);
    if (shift || endShift) {
      next.start = Math.max(0, Math.min(length - 0.1, o.start + shift));
      next.duration = Math.max(0.1, Math.min(length - next.start, o.start + o.duration + endShift - next.start));
    }
    return next;
  });
  return withItems(doc, doc.items.map((it) => (it === item ? { ...it, graphics } : it)));
}

/** Move a graphic; its group goes with it, while a lone line lets go of its markers. */
export function moveGraphic(doc: SequenceDoc, graphicId: string, dx: number, dy: number, rebase: (g: Graphic) => Graphic = (g) => g): SequenceDoc {
  const found = findGraphic(doc, graphicId);
  if (!found) return doc;
  const { graphic: g, item } = found;
  const graphics = item.graphics.map((o) => {
    if (o.id === g.id && !g.group) return { ...translate(rebase(o), dx, dy), anchors: undefined };
    return g.group && o.group === g.group ? translate(rebase(o), dx, dy) : o;
  });
  return withItems(doc, doc.items.map((it) => (it === item ? { ...it, graphics } : it)));
}

/** Add a line between two markers of a group. */
export function connectMarkers(doc: SequenceDoc, aId: string, bId: string, closes = false): SequenceDoc {
  const a = findGraphic(doc, aId);
  const b = findGraphic(doc, bId);
  if (!a || !b || a.item !== b.item || aId === bId) return doc;
  const line = a.item.graphics.find((g) => g.type === "line" && g.group === a.graphic.group);
  const copy: Graphic = {
    id: newId(), type: "line", start: line?.start ?? a.graphic.start, duration: line?.duration ?? a.graphic.duration,
    fadeIn: line?.fadeIn ?? 0.4, fadeOut: line?.fadeOut ?? 0.4, color: a.graphic.color, width: line?.width ?? 8,
    points: [a.graphic.points[0], b.graphic.points[0]], anchors: [aId, bId], group: a.graphic.group, under: a.graphic.under, ground: a.graphic.ground, ...(closes ? { closes } : {}),
  };
  // Under the markers, like the other lines of the group.
  const graphics = [copy, ...a.item.graphics];
  return withItems(doc, doc.items.map((it) => (it === a.item ? { ...it, graphics } : it)));
}

/** The coloured area between the markers of a group, on or off, with the line that closes its shape. */
export function setGroupFill(doc: SequenceDoc, group: string, on: boolean): SequenceDoc {
  let closing: [string, string] | null = null;
  const next = withItems(doc, doc.items.map((it) => {
    const markers = it.graphics.filter((g) => g.group === group && g.type === "circle");
    if (!markers.length) return it;
    const rest = it.graphics.filter((g) => !(g.group === group && (g.fillOnly || g.closes)));
    if (!on) return { ...it, graphics: rest };
    const area: Graphic = {
      id: newId(), type: "zone", start: markers[0].start, duration: markers[0].duration, fadeIn: markers[0].fadeIn, fadeOut: markers[0].fadeOut,
      color: markers[0].color, width: 0, fill: 0.28, points: markers.map((m) => m.points[0]), anchors: markers.map((m) => m.id), group, fillOnly: true, under: markers[0].under, ground: markers[0].ground,
    };
    const [first, last] = [markers[0].id, markers[markers.length - 1].id];
    const joined = rest.some((g) => g.type === "line" && g.group === group && g.anchors?.includes(first) && g.anchors.includes(last));
    if (markers.length > 2 && !joined) closing = [last, first];
    return { ...it, graphics: [area, ...rest] };
  }));
  return closing ? connectMarkers(next, closing[0], closing[1], true) : next;
}

/** Several graphics changed as one step. */
export function updateGraphics(doc: SequenceDoc, changes: [string, Partial<Graphic>][]): SequenceDoc {
  return changes.reduce((d, [id, patch]) => updateGraphic(d, id, patch), doc);
}

/** Write or replace the position of one point at this time. */
export function setKeyframe(g: Graphic, index: number, t: number, p: Point): Graphic {
  const key = String(index);
  const kept = (g.tracks?.[key] ?? []).filter((k) => Math.abs(k.t - t) >= 0.02);
  const list = [...kept, { t: round(t), x: p.x, y: p.y, hand: true }].sort((a, b) => a.t - b.t);
  return { ...g, tracks: { ...g.tracks, [key]: list } };
}

/** Automatic tracks replace what was there in their time span, and keep the rest. */
export function mergeTrack(g: Graphic, index: number, track: Keyframe[]): Graphic {
  if (!track.length) return g;
  const key = String(index);
  const [t0, t1] = [track[0].t, track[track.length - 1].t];
  const kept = (g.tracks?.[key] ?? []).filter((k) => k.t < t0 || k.t > t1);
  return { ...g, tracks: { ...g.tracks, [key]: [...kept, ...track].sort((a, b) => a.t - b.t) } };
}

export function keyframeCount(g: Graphic): number {
  return Object.values(g.tracks ?? {}).reduce((n, list) => n + list.length, 0);
}

/** Straight arrow ⇄ curved arrow, keeping what is attached to its two ends. */
export function bendArrow(g: Graphic, control: Point): Graphic {
  const tracks = g.tracks?.["1"] ? { ...g.tracks, "2": g.tracks["1"] } : g.tracks;
  if (tracks) delete tracks["1"];
  return { ...g, type: "curve", points: [g.points[0], control, g.points[g.points.length - 1]], tracks, anchors: g.anchors ? [g.anchors[0], null, g.anchors[g.anchors.length - 1]] : undefined };
}

export function straightenArrow(g: Graphic): Graphic {
  const tracks = g.tracks?.["2"] ? { ...g.tracks, "1": g.tracks["2"] } : g.tracks;
  if (tracks) delete tracks["2"];
  return { ...g, type: "arrow", points: [g.points[0], g.points[g.points.length - 1]], tracks, anchors: g.anchors ? [g.anchors[0], g.anchors[g.anchors.length - 1]] : undefined };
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
    ...(doc?.banner ? { banner: doc.banner } : {}),
    ...(doc?.theme ? { theme: doc.theme } : {}),
    ...(normalizeFormat(doc?.format) ? { format: normalizeFormat(doc?.format) } : {}),
    items: items.map((it) => {
      const base: Partial<Item> = it;
      const lineup = (base as Partial<CardItem>).lineup;
      const numbers = (base as Partial<CardItem>).numbers;
      return {
        ...base,
        ...(base.kind === "card" && lineup ? { lineup: normalizeLineup(lineup) } : {}),
        ...(base.kind === "card" && numbers ? { numbers: normalizeNumbers(numbers) } : {}),
        transition: base.transition ?? "cut",
        transition_duration: base.transition_duration ?? 0.5,
        graphics: base.graphics ?? [],
        label: base.label ?? "",
      } as Item;
    }),
  };
}

const FREEZE_PREFIX = "Fermo immagine · ";

/** Whether an item goes on with the action of the one before it: cuts and freeze frames keep their number. */
function sameAction(prev: ClipItem | FreezeItem, it: ClipItem | FreezeItem, lastClip: ClipItem | null): boolean {
  if (prev.video_id !== it.video_id) return false;
  const holds = (clip: ClipItem, at: number) => at >= clip.src_in - 0.05 && at <= clip.src_out + 0.05;
  if (prev.kind === "clip" && it.kind === "clip") {
    if (prev.event_id || it.event_id) return prev.event_id === it.event_id;
    return Math.abs(it.src_in - prev.src_out) <= 0.05;
  }
  if (prev.kind === "clip" && it.kind === "freeze") return holds(prev, it.at);
  if (prev.kind === "freeze" && it.kind === "clip") {
    if (lastClip && holds(lastClip, prev.at) && lastClip.event_id !== it.event_id) return false;
    return holds(it, prev.at);
  }
  return prev.kind === "freeze" && it.kind === "freeze" && prev.at === it.at;
}

/** The banner of each item, by id: empty when the banner is off. Cards have none and do not count. */
export function bannerInfos(doc: SequenceDoc, look?: StudioLook): Map<string, BannerInfo> {
  const out = new Map<string, BannerInfo>();
  if (!doc.banner?.on) return out;
  const team = doc.banner.team;
  const rows: { id: string; number: number; title: string; text: string }[] = [];
  let prev: ClipItem | FreezeItem | null = null;
  let lastClip: ClipItem | null = null;
  let number = 0;
  let title = "";
  let text = "";
  for (const it of doc.items) {
    if (it.kind === "card" || it.banner_hidden) continue;
    const goesOn: boolean = !!prev && sameAction(prev, it, lastClip);
    if (!goesOn) {
      number += 1;
      text = "";
    }
    // A freeze frame says what its clip says, unless it was given its own words.
    if (it.kind === "clip") title = it.label;
    else if (!goesOn) title = it.label.replace(FREEZE_PREFIX, "");
    title = it.banner_title || title;
    text = it.banner_text || (it.kind === "clip" ? "" : text);
    rows.push({ id: it.id, number, title, text });
    prev = it;
    if (it.kind === "clip") lastClip = it;
  }
  for (const { id, ...row } of rows) out.set(id, { ...row, total: number, team, ...(look ? { look } : {}) });
  return out;
}

/**
 * Changes crest and colours of the sequence. Title cards follow: they lose the crest of their
 * own when the crest changes, and those showing the old team's name take the new one.
 * A line-up card keeps its players (they are a snapshot): it is read again from the roster by hand.
 */
export function applyTheme(doc: SequenceDoc, patch: StudioTheme, teamName: (side: "home" | "away") => string, current: "home" | "away"): SequenceDoc {
  const theme = { ...doc.theme, ...patch };
  const crestChanged = "logo" in patch || "noLogo" in patch || "side" in patch;
  const [before, after] = [teamName(current), teamName(theme.side ?? current)];
  const items = !crestChanged ? doc.items : doc.items.map((it) => {
    if (it.kind !== "card" || !it.title) return it;
    const { logo: _dropped, ...title } = it.title;
    if (title.team === before) title.team = after;
    return { ...it, title, label: titleLabel(title) };
  });
  const banner = doc.banner && theme.side ? { ...doc.banner, team: after } : doc.banner;
  return { ...doc, items, theme, ...(banner ? { banner } : {}) };
}

/** Turns the banner on or off; on, it fills in the notes of tags added before the banner existed. */
export function setBanner(doc: SequenceDoc, on: boolean, team: string, notes: (eventId: string) => string = () => ""): SequenceDoc {
  const items = !on ? doc.items : doc.items.map((it) => {
    if (it.kind !== "clip" || it.banner_text || !it.event_id) return it;
    const note = notes(it.event_id);
    return note ? { ...it, banner_text: note } : it;
  });
  return { ...doc, items, banner: { on, team: doc.banner?.team || team } };
}

export function sequenceLengthOf(items: Item[]): number {
  return totalLength(layout({ version: 1, items }));
}
