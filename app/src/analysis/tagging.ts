/**
 * Pure tagging operations: each returns the changes (ops) to apply, so the
 * store can save them in one batch and undo them as one step.
 */
import type { EventOps, LabelMap, TagEvent } from "../api/types";
import type { Codebook, EventCode, MomentCode, Team } from "./codebook";
import { other } from "./perspective";

/** Shorter moments are removed rather than kept as slivers. */
export const MIN_MOMENT = 0.2;

export interface TagContext {
  videoId: string;
  /** Items of the current video only. */
  events: TagEvent[];
  t: number;
  duration: number;
  team: Team;
}

export interface TagResult {
  ops: EventOps;
  select: string | null;
}

let idCounter = 0;
export function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  idCounter += 1;
  return `${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

const round = (t: number) => Math.round(t * 1000) / 1000;

function blank(videoId: string, kind: TagEvent["kind"], start: number, end: number): TagEvent {
  return {
    id: newId(), video_id: videoId, kind, moment: "", owner: "", attack_phase: "", defense_phase: "", code: "",
    at: null, start: round(start), end: round(end), labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
  };
}

export const isMoment = (ev: TagEvent) => ev.kind === "moment";

/** Only confirmed items count as tags; AI proposals wait in their queue until accepted. */
export const isConfirmed = (ev: TagEvent) => ev.status === "confirmed";

/** The moment still being recorded: zero length, the latest one started. */
export function openMoment(events: TagEvent[]): TagEvent | null {
  let open: TagEvent | null = null;
  for (const ev of events) {
    if (isMoment(ev) && ev.end === ev.start && (!open || ev.start > open.start)) open = ev;
  }
  return open;
}

function merge(into: EventOps, add: EventOps): EventOps {
  const upsert = new Map(into.upsert.map((e) => [e.id, e]));
  const deleted = new Set(into.delete);
  for (const e of add.upsert) {
    upsert.set(e.id, e);
    deleted.delete(e.id);
  }
  for (const id of add.delete) {
    upsert.delete(id);
    deleted.add(id);
  }
  return { upsert: [...upsert.values()], delete: [...deleted] };
}

/**
 * Moments never overlap: whatever `fixed` now covers is trimmed out of the
 * other moments (removed, shortened, or split if `fixed` falls inside).
 */
export function clearOverlaps(events: TagEvent[], fixed: TagEvent): EventOps {
  const ops: EventOps = { upsert: [], delete: [] };
  if (fixed.end <= fixed.start) return ops;
  for (const ev of events) {
    if (!isMoment(ev) || ev.id === fixed.id || ev.video_id !== fixed.video_id) continue;
    const evEnd = ev.end === ev.start ? ev.start : ev.end;
    if (evEnd <= fixed.start || ev.start >= fixed.end) {
      // An open moment starting inside the new range is swallowed.
      if (!(ev.end === ev.start && ev.start > fixed.start && ev.start < fixed.end)) continue;
    }
    const keepBefore = ev.start < fixed.start - MIN_MOMENT;
    const keepAfter = evEnd > fixed.end + MIN_MOMENT;
    if (keepBefore && keepAfter) {
      ops.upsert.push({ ...ev, end: fixed.start });
      ops.upsert.push({ ...ev, id: newId(), start: fixed.end, labels: { ...ev.labels } });
    } else if (keepBefore) {
      ops.upsert.push({ ...ev, end: fixed.start });
    } else if (keepAfter) {
      ops.upsert.push({ ...ev, start: fixed.end });
    } else {
      ops.delete.push(ev.id);
    }
  }
  return ops;
}

/** Close the open moment at `t`, dropping it if nothing is left. */
function closeMoment(ctx: TagContext, open: TagEvent, t: number): EventOps {
  const end = round(Math.max(t, open.start));
  if (end - open.start < MIN_MOMENT) return { upsert: [], delete: [open.id] };
  const closed = { ...open, end };
  return merge({ upsert: [closed], delete: [] }, clearOverlaps(ctx.events, closed));
}

/** Fill the neutral fields for a moment button pressed while analysing `team`. */
function momentFields(code: MomentCode, team: Team, shift: boolean): Pick<TagEvent, "moment" | "owner" | "attack_phase" | "defense_phase"> {
  if (code.moment === "gioco_fermo") return { moment: "gioco_fermo", owner: "", attack_phase: "", defense_phase: "" };
  if (code.side === "defense") {
    return { moment: code.moment, owner: other(team), attack_phase: "", defense_phase: code.id };
  }
  const owner = code.shiftOpp && shift ? other(team) : team;
  return { moment: code.moment, owner, attack_phase: code.id, defense_phase: "" };
}

/**
 * A one-touch moment: a clip around the key press. The moment being recorded
 * ends where the clip starts, and nothing stays open afterwards.
 */
function oneTouch(
  ctx: TagContext, t: number, code: MomentCode, fields: Pick<TagEvent, "moment" | "owner" | "attack_phase" | "defense_phase">,
  open: TagEvent | null,
): TagResult {
  const start = round(Math.max(0, t - (code.lead ?? 0)));
  const end = round(Math.max(start + MIN_MOMENT, Math.min(ctx.duration || Infinity, t + (code.lag ?? 0))));
  let ops: EventOps = open ? closeMoment(ctx, open, start) : { upsert: [], delete: [] };
  const clip: TagEvent = { ...blank(ctx.videoId, "moment", start, end), ...fields };
  ops = merge(ops, { upsert: [clip], delete: [] });
  ops = merge(ops, clearOverlaps(applyOps(ctx.events, ops), clip));
  return { ops, select: clip.id };
}

/**
 * A moment button: closes the moment being recorded and opens a new one.
 * Pressing the same button again just closes it.
 */
export function pressMoment(ctx: TagContext, code: MomentCode, shift = false): TagResult {
  const t = round(Math.min(Math.max(ctx.t, 0), ctx.duration || ctx.t));
  const fields = momentFields(code, ctx.team, shift);
  const open = openMoment(ctx.events);
  if (code.oneTouch) return oneTouch(ctx, t, code, fields, open);
  let ops: EventOps = { upsert: [], delete: [] };
  if (open) {
    ops = closeMoment(ctx, open, t);
    const same =
      open.moment === fields.moment && open.owner === fields.owner &&
      open.attack_phase === fields.attack_phase && open.defense_phase === fields.defense_phase;
    if (same && t >= open.start) {
      const kept = ops.upsert.find((e) => e.id === open.id);
      return { ops, select: kept ? open.id : null };
    }
  }
  // Recording over an already tagged stretch is fine: when this moment is
  // closed, it replaces exactly the part it covers.
  const created: TagEvent = { ...blank(ctx.videoId, "moment", t, t), ...fields };
  ops = merge(ops, { upsert: [created], delete: [] });
  return { ops, select: created.id };
}

/** Instant event (or marker) around the current time, using the code's lead/lag. */
export function pressEvent(ctx: TagContext, code: EventCode, shift = false): TagResult {
  const t = round(Math.max(0, ctx.t));
  const max = ctx.duration || t + code.lag;
  const ev: TagEvent = {
    ...blank(ctx.videoId, code.kind, Math.max(0, t - code.lead), Math.min(max, t + code.lag)),
    code: code.id,
    owner: code.kind === "marker" ? "" : shift ? other(ctx.team) : ctx.team,
    at: t,
  };
  return { ops: { upsert: [ev], delete: [] }, select: ev.id };
}

/** Toggle a descriptor value; exclusive groups hold one value. */
export function toggleLabel(ev: TagEvent, groupId: string, valueId: string, exclusive: boolean): TagEvent {
  const labels: LabelMap = { ...ev.labels };
  const current = labels[groupId];
  if (exclusive) {
    if (current === valueId) delete labels[groupId];
    else labels[groupId] = valueId;
  } else {
    const list = Array.isArray(current) ? [...current] : current ? [current] : [];
    const i = list.indexOf(valueId);
    if (i >= 0) list.splice(i, 1);
    else list.push(valueId);
    if (list.length) labels[groupId] = list;
    else delete labels[groupId];
  }
  return { ...ev, labels };
}

export function hasLabel(ev: TagEvent, groupId: string, valueId: string): boolean {
  const current = ev.labels[groupId];
  return Array.isArray(current) ? current.includes(valueId) : current === valueId;
}

/** Move one edge of an item; moments push their neighbours out of the way. */
export function resize(ctx: TagContext, ev: TagEvent, edge: "start" | "end", t: number): EventOps {
  const value = round(Math.min(Math.max(0, t), ctx.duration || t));
  const next =
    edge === "start"
      ? { ...ev, start: Math.min(value, round(ev.end - MIN_MOMENT)) }
      : { ...ev, end: Math.max(value, round(ev.start + MIN_MOMENT)) };
  const ops: EventOps = { upsert: [next], delete: [] };
  return isMoment(ev) ? merge(ops, clearOverlaps(ctx.events, next)) : ops;
}

export function applyOps(events: TagEvent[], ops: EventOps): TagEvent[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const id of ops.delete) byId.delete(id);
  for (const e of ops.upsert) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The ops that undo `ops` given the state before it was applied. */
export function invertOps(before: TagEvent[], ops: EventOps): EventOps {
  const prev = new Map(before.map((e) => [e.id, e]));
  const inverse: EventOps = { upsert: [], delete: [] };
  for (const e of ops.upsert) {
    const old = prev.get(e.id);
    if (old) inverse.upsert.push(old);
    else inverse.delete.push(e.id);
  }
  for (const id of ops.delete) {
    const old = prev.get(id);
    if (old) inverse.upsert.push(old);
  }
  return inverse;
}

export function keyForCode(book: Codebook, key: string, shift: boolean): { code: MomentCode | EventCode; shift: boolean } | null {
  if (!key) return null;
  for (const c of book.moments) {
    if (c.disabled || c.key !== key) continue;
    if (!shift || c.shiftOpp) return { code: c, shift };
  }
  for (const c of book.events) {
    if (c.disabled || c.key !== key) continue;
    if (c.kind === "marker" && shift) continue;
    return { code: c, shift };
  }
  return null;
}
