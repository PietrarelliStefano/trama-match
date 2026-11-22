/**
 * What the inspector of a graphic shows, as plain data: which controls make sense for this graphic on this
 * kind of item, in which of the three groups (Segui · Aspetto · Tempi), which groups are open, and the small
 * edits of the bar that floats near the drawing. Pure: `EditorInspector.tsx` and `GraphicBar.tsx` only draw it.
 */
import { canFlash, canGoUnder, canLabel, canRing, canRotate, darkens, RING_BAND, sizeOf, SPOT_BAND } from "./graphics";
import { ANIM_PRESETS, type Graphic, type Item, type Point } from "./model";

export type GroupId = "follow" | "look" | "time";
export const GROUP_TITLES: Record<GroupId, string> = { follow: "Segui", look: "Aspetto", time: "Tempi" };

export type ControlId =
  // Always above the groups: what the graphic says.
  | "text" | "noBox" | "label"
  // Aspetto
  | "color" | "size" | "band" | "ringBand" | "width" | "fill" | "labelSize" | "dashed" | "straighten" | "under" | "ground"
  | "cone" | "darken" | "ring" | "glow" | "beam" | "flash" | "rotation" | "zoom" | "radius" | "square" | "lensReset" | "sizeWH" | "resize"
  // Tempi
  | "start" | "duration" | "here" | "whole" | "fadePresets" | "fadeEach"
  // Segui
  | "attached" | "auto" | "manual" | "clearTrack";

export interface InspectorContext {
  /** The item the graphic is on. */
  kind: Item["kind"];
  /** The pre-analysis knows where the players are in this stretch of video. */
  playersKnown: boolean;
}

/** A line or an area that follows the markers it is tied to: nothing to track by itself. */
export const isAttached = (g: Graphic) => !!g.fillOnly || (g.type === "line" && !!g.anchors?.length && g.anchors.every(Boolean));

/** Entry and exit are different, or not one of the presets: the two fields are shown. */
export const hasOwnFades = (g: Graphic) => g.fadeIn !== g.fadeOut || (g.fadeIn !== 0 && !ANIM_PRESETS.includes(g.fadeIn));

/** The controls of each group for this graphic; a group with none is not shown. `head` stays above the groups. */
export function controlsFor(g: Graphic, ctx: InspectorContext): Record<GroupId | "head", ControlId[]> {
  const head: ControlId[] = [];
  const look: ControlId[] = ["color"];
  const textual = g.type === "text" || g.type === "timer";
  const onVideo = ctx.kind !== "card";
  if (g.type === "text") head.push("text", "noBox");
  if (canLabel(g)) head.push("label");

  if (textual) look.push("size");
  else if (g.type === "spotlight") look.push("band");
  else if (g.ring && !g.beam) look.push("ringBand");
  else if (!g.fillOnly && !g.beam) look.push("width");
  const fillable = (g.type === "circle" || g.type === "disc" || g.type === "rect" || g.type === "zone" || g.type === "spotlight") && !(g.ring && g.type === "circle");
  if (fillable && (g.type !== "spotlight" || darkens(g))) look.push("fill");
  if (g.label && canLabel(g)) look.push("labelSize");
  if (g.type === "line" || g.type === "arrow" || g.type === "curve" || g.type === "freehand") look.push("dashed");
  if (g.type === "curve") look.push("straighten");
  // A card has no players and no pitch: nothing to go under, nothing to lie on.
  if (canGoUnder(g.type) && onVideo) look.push("under", "ground");
  if (g.type === "spotlight") look.push("cone", "darken");
  if (!g.fillOnly) {
    if (canRing(g)) look.push("ring");
    if (g.ring && !g.beam) look.push("glow");
    if (g.type === "circle") look.push("beam");
    if (canFlash(g)) look.push("flash");
    // A beam of light has no ellipse to turn.
    if (canRotate(g) && !g.beam) look.push("rotation");
  }
  if (g.type === "lens") look.push("zoom", "radius", "square", "lensReset");
  if (sizeOf(g)) look.push("sizeWH", "resize");
  else if (g.type === "disc" || (g.type === "zone" && !g.fillOnly && !g.anchors?.some(Boolean))) look.push("resize");

  const time: ControlId[] = ["start", "duration", "here", "whole", "fadePresets"];
  if (hasOwnFades(g)) time.push("fadeEach");

  let follow: ControlId[] = [];
  if (isAttached(g)) follow = ["attached"];
  else if (onVideo) {
    // On a freeze frame nothing moves by itself: positions are only given by hand.
    follow = ctx.kind === "clip" ? ["auto", "manual"] : ["manual"];
    if (g.tracks && Object.values(g.tracks).some((list) => list.length)) follow.push("clearTrack");
  }
  return { head, follow, look, time };
}

/** On a clip «Segui» comes first (it is what is done right after drawing); on a still it is the last thing. */
export function groupOrder(kind: Item["kind"]): GroupId[] {
  return kind === "clip" ? ["follow", "look", "time"] : ["look", "time", "follow"];
}

// -- which groups are open -----------------------------------------------------------------------------------

export type OpenGroups = Record<GroupId, boolean>;
/** «Tempi» starts closed: its header already says when the graphic is on screen. */
export const DEFAULT_OPEN: OpenGroups = { follow: true, look: true, time: false };
export const OPEN_KEY = "trama-match.editor.inspector";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export function loadOpen(storage: Storage | null | undefined): OpenGroups {
  try {
    const saved = JSON.parse(storage?.getItem(OPEN_KEY) ?? "null") as Partial<OpenGroups> | null;
    if (!saved || typeof saved !== "object") return { ...DEFAULT_OPEN };
    const pick = (id: GroupId) => (typeof saved[id] === "boolean" ? (saved[id] as boolean) : DEFAULT_OPEN[id]);
    return { follow: pick("follow"), look: pick("look"), time: pick("time") };
  } catch {
    return { ...DEFAULT_OPEN };
  }
}

export function saveOpen(storage: Storage | null | undefined, open: OpenGroups): void {
  try {
    storage?.setItem(OPEN_KEY, JSON.stringify(open));
  } catch {
    // Private window: the groups are simply as at the start next time.
  }
}

const seconds = (t: number) => (Math.round(t * 10) / 10).toFixed(1).replace(".", ",");

/** What a group's header says beside its name, so that a closed group still tells the essential. */
export function groupSummary(id: GroupId, g: Graphic, length: number, keys: number): string {
  if (id === "time") {
    const whole = g.start <= 0.001 && g.start + g.duration >= length - 0.001;
    return whole ? "tutta la durata" : `da ${seconds(g.start)} s · dura ${seconds(g.duration)} s`;
  }
  if (id === "follow") return isAttached(g) ? "collegata ai pallini" : keys > 0 ? `${keys} posizioni` : "ferma";
  return "";
}

// -- the bar near the drawing --------------------------------------------------------------------------------

/** Thicker or thinner, whatever «thickness» is for this graphic: letters, ring, edge of the spotlight, stroke. */
export function thicknessStep(g: Graphic, dir: 1 | -1): Partial<Graphic> | null {
  const stepped = (value: number, step: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, value + dir * step)) * 100) / 100;
  if (g.type === "text" || g.type === "timer") return { size: stepped(g.size ?? 44, 6, 24, 110) };
  if (g.type === "spotlight") return { band: stepped(g.band ?? SPOT_BAND, 0.04, 0, 0.6) };
  if (g.ring && !g.beam) return { band: stepped(g.band ?? RING_BAND, 0.06, 0.1, 0.7) };
  if (g.fillOnly || g.beam) return null;
  return { width: stepped(g.width, 2, 2, 30) };
}

/** «Tutta la clip» and «Fino a qui», given where the playhead is in the item (null: outside it). */
export function durationEdit(g: Graphic, what: "whole" | "untilHere", length: number, local: number | null): Partial<Graphic> | null {
  if (what === "whole") return g.start <= 0 && g.duration >= length ? null : { start: 0, duration: length };
  if (local == null) return null;
  const t = Math.max(0, Math.min(length, local));
  return t - g.start < 0.1 ? null : { duration: Math.round((t - g.start) * 1000) / 1000 };
}

/** The graphics the «Segui» prompt is offered for right after drawing: the ones put on a player. */
export const offersFollow = (g: Graphic) => (g.type === "disc" || g.type === "spotlight") && !g.group;

// -- arrow keys ----------------------------------------------------------------------------------------------

/** One press moves a drawing by this share of the frame's width (about 4 px at 1080p); ⇧ five times as much. */
export const NUDGE = 0.002;
export const NUDGE_BIG = 0.01;

/** A graphic that can be pushed with the arrows: not one that is where its markers are. */
export const canNudge = (g: Graphic) => !isAttached(g);

export type ArrowAction = { kind: "nudge"; dx: number; dy: number } | { kind: "seek"; seconds: number } | null;

/**
 * What an arrow key does in the Editor. The rule: with a graphic selected and the last click on the picture
 * (its bar is showing), the arrows move the graphic; after a click on the timeline or Esc they move the playhead
 * again. ↑ ↓ never move the playhead.
 */
export function arrowAction(code: string, shift: boolean, onGraphic: boolean): ArrowAction {
  const dir: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
  const d = dir[code];
  if (!d) return null;
  if (onGraphic) {
    const step = shift ? NUDGE_BIG : NUDGE;
    // The same distance on screen in both directions: the frame is 16:9 and coordinates are shares of each side.
    return { kind: "nudge", dx: d.x * step, dy: d.y * step * (16 / 9) };
  }
  return d.x ? { kind: "seek", seconds: d.x * (shift ? 5 : 1) } : null;
}
