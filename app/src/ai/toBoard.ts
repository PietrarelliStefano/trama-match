/**
 * «Da partita a lavagna» (mind/docs/MATCH_TRAIN_COLLEGAMENTO.md R6, BOARDMIND_PROGETTAZIONE.md §11): an action of the
 * pre-analysis becomes a Trama Board document (`board/2`, format in `vendor/trama/board-2.schema.json`).
 * 3–8 key instants (the turns of the ball, or evenly spread), one phase each, tracks as entities with a stable id;
 * whoever is not seen at an instant stays where last seen. The analysed team is A and attacks to the right.
 * Only positions in metres: no frames, no names. Pure.
 */
import type { AnalysisData, AnalysisInfo, TeamSide } from "../api/types";
import { attackDirection, buildTopDown, PITCH_LENGTH, PITCH_WIDTH, sideOf, topDownAt } from "./ai";

/** Limits of the board format (`vendor/trama/board-limits.json`). */
export const BOARD_LIMITS = { maxEntities: 60, maxPhases: 40, maxTotalDuration: 300, outOfPitchMargin: 5 } as const;
export const MIN_KEYS = 3;
export const MAX_KEYS = 8;
/** Two key instants closer than this are one. */
const MIN_GAP_S = 1.2;
/** A turn of the ball: heading changed by more than this, at walking speed or more. */
const TURN_RAD = Math.PI / 4;
const MIN_BALL_MS = 2;
const PER_TEAM = 14;

export interface BoardColors {
  A: { primary: string; secondary: string; text: string };
  B: { primary: string; secondary: string; text: string };
}

export interface BoardFromAction {
  data: AnalysisData;
  map: AnalysisInfo["team_map"];
  /** The analysed team: team A of the board, attacking to the right. */
  team: TeamSide;
  start: number;
  end: number;
  title: string;
  names: { A: string; B: string };
  colors: BoardColors;
  /** Principles of the clip (names), as tags of the board. */
  tags?: string[];
  id: string;
  now: string;
}

type Board = Record<string, unknown>;

/** Colours of a team on the board from its shirt colour: a darker border, and the readable one of two inks. */
export function teamColors(primary: string, inks: { light: string; dark: string }): BoardColors["A"] {
  const hex = /^#[0-9a-f]{6}$/i.test(primary) ? primary : inks.dark;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const dark = (v: number) => Math.round(v * 0.55).toString(16).padStart(2, "0");
  const luminance = (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255;
  return { primary: hex, secondary: `#${dark(r!)}${dark(g!)}${dark(b!)}`, text: luminance > 0.55 ? inks.dark : inks.light };
}

/** The instants of an action worth a phase: start, end and the turns of the ball in between, 3 to 8. */
export function keyInstants(data: AnalysisData, start: number, end: number): number[] {
  const ball = data.samples
    .filter((s) => s.t >= start && s.t <= end && s.ball?.[3])
    .map((s) => ({ t: s.t, x: s.ball![3]![0], y: s.ball![3]![1] }));
  const turns: number[] = [];
  for (let i = 1; i < ball.length - 1; i++) {
    const a = ball[i - 1]!;
    const b = ball[i]!;
    const c = ball[i + 1]!;
    const h1 = Math.atan2(b.y - a.y, b.x - a.x);
    const h2 = Math.atan2(c.y - b.y, c.x - b.x);
    const speed = Math.hypot(c.x - a.x, c.y - a.y) / Math.max(1e-6, c.t - a.t);
    let d = Math.abs(h2 - h1);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d > TURN_RAD && speed > MIN_BALL_MS) turns.push(b.t);
  }
  const out = [start];
  for (const t of turns) if (t - out[out.length - 1]! >= MIN_GAP_S && end - t >= MIN_GAP_S) out.push(t);
  out.push(end);
  if (out.length > MAX_KEYS) {
    // Keep start and end, then the turns spread most evenly.
    const inner = out.slice(1, -1);
    const step = inner.length / (MAX_KEYS - 2);
    return [start, ...Array.from({ length: MAX_KEYS - 2 }, (_, i) => inner[Math.floor(i * step)]!), end];
  }
  if (out.length >= MIN_KEYS) return out;
  const n = Math.max(MIN_KEYS, Math.min(MAX_KEYS, Math.round((end - start) / 2.5) + 1));
  return Array.from({ length: n }, (_, i) => Math.round((start + ((end - start) * i) / (n - 1)) * 100) / 100);
}

const clampTo = (v: number, size: number) =>
  Math.round(Math.min(size + BOARD_LIMITS.outOfPitchMargin, Math.max(-BOARD_LIMITS.outOfPitchMargin, v)) * 10) / 10;

/** The board of an action, or null when the pre-analysis sees too little of it. */
export function boardFromAction(input: BoardFromAction): Board | null {
  const { data, map, team } = input;
  if (input.end <= input.start) return null;
  const index = buildTopDown(data);
  const times = keyInstants(data, input.start, input.end);
  const mirror = attackDirection(data, map, team) === "left";
  const place = (x: number, y: number) => ({
    x: clampTo(mirror ? PITCH_LENGTH - x : x, PITCH_LENGTH),
    y: clampTo(mirror ? PITCH_WIDTH - y : y, PITCH_WIDTH),
  });

  // Who is seen at each instant, by side; goalkeepers by the half they stand in (as `sideOf`).
  const frames = times.map((t) => {
    const { items, ball } = topDownAt(index, t, 0);
    const seen = items.flatMap((it) => {
      const side = sideOf([it.id, it.kind, it.team, 0, 0, 0, 0, [it.x, it.y]], map);
      return side && !it.ghost ? [{ id: it.id, side, kind: it.kind, ...place(it.x, it.y) }] : [];
    });
    return { seen, ball: ball && !ball.ghost ? place(ball.x, ball.y) : null };
  });

  // The tracks seen most often, at most PER_TEAM a side (the format allows 60 entities).
  const counts = new Map<number, { side: TeamSide; kind: number; n: number }>();
  for (const f of frames)
    for (const s of f.seen) {
      const c = counts.get(s.id) ?? { side: s.side, kind: s.kind, n: 0 };
      c.n++;
      counts.set(s.id, c);
    }
  const pick = (side: TeamSide) =>
    [...counts.entries()].filter(([, c]) => c.side === side).sort((a, b) => b[1].n - a[1].n || a[0] - b[0]).slice(0, PER_TEAM);
  const other: TeamSide = team === "home" ? "away" : "home";
  const chosen = [...pick(team).map((x) => ({ x, t: "A" as const })), ...pick(other).map((x) => ({ x, t: "B" as const }))];
  if (chosen.filter((c) => c.t === "A").length + chosen.filter((c) => c.t === "B").length < 4) return null;

  const entities: Board[] = chosen.map(({ x: [id, c], t }) => ({
    id: `t${id}`,
    kind: c.kind === 1 ? "goalkeeper" : "player",
    team: t,
  }));
  const hasBall = frames.some((f) => f.ball);
  if (hasBall) entities.push({ id: "ball", kind: "ball" });

  // Positions phase by phase; whoever is not seen stays where last seen (§11.4).
  const last = new Map<string, { x: number; y: number }>();
  const phases = frames.map((f, i) => {
    for (const s of f.seen) if (counts.has(s.id)) last.set(`t${s.id}`, { x: s.x, y: s.y });
    if (f.ball) last.set("ball", f.ball);
    const positions: Record<string, { x: number; y: number }> = {};
    for (const e of entities) {
      const p = last.get(e.id as string);
      if (p) positions[e.id as string] = p;
    }
    const gap = i === 0 ? 0 : Math.min(4, Math.max(0.6, times[i]! - times[i - 1]!));
    return {
      id: `f${i + 1}`,
      duration: Math.round(gap * 100) / 100,
      hold: 0.6,
      positions,
      annotations: [],
      caption: i === 0 ? input.title : "",
    };
  });
  // An entity never placed cannot stay in the document.
  const placed = new Set(phases.flatMap((p) => Object.keys(p.positions)));
  const kept = entities.filter((e) => placed.has(e.id as string));

  return {
    schema: "board/2",
    id: input.id,
    title: input.title,
    pitch: { kind: "full", w: PITCH_LENGTH, h: PITCH_WIDTH, surface: "grass", marks: "standard", view: "top" },
    teams: [
      { id: "A", name: input.names.A, ...input.colors.A },
      { id: "B", name: input.names.B, ...input.colors.B },
    ],
    entities: kept,
    phases: phases.map((p) => (p.caption ? p : (({ caption: _c, ...rest }) => rest)(p))),
    settings: { playerSize: "m", showLabels: false, showTrails: true, aspect: "16:9" },
    meta: { createdAt: input.now, updatedAt: input.now, tags: input.tags ?? [], locale: "it" },
  };
}
