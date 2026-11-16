/**
 * The reference for the proposal rules on the open Metrica matches (scripts/eval/metrica_matches.py): what really
 * happened, from the event data, and when a proposal counts as right. Shared by metrica_rules.ts (the tables) and
 * score_fit.ts (the scores). See metrica_rules.ts for what each type's reference is.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../../app/src/api/types";
import { MATCH_S } from "../../app/src/ai/quality";
import { nullRuns } from "./degrade";

export interface RawEvent { t: number; end: number; team: TeamSide; type: string; sub: string; x: number | null; y: number | null; end_x: number | null; end_y: number | null }
export interface Real { t: number; side: TeamSide; what: string }
export interface Truth { real: Real[]; neutral: Real[] }
export const TYPES = ["tiro", "cross", "ingresso_area", "gioco_diretto", "transizione"] as const;
export type Type = (typeof TYPES)[number];

const MID_Y = 34;
const BOX_HALF = 20.16;
const BOX_DEPTH = 16.5;

export function loadMatch(dir: string, n: number) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"]; events: RawEvent[] };
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  markKeepers(raw, dump.second_half);
  return { dump, raw };
}

/** The CSV matches say nothing about roles: the keeper is the player who stays deepest (as the video pipeline finds him). */
function markKeepers(d: AnalysisData, second: number): void {
  if (d.samples.some((s) => s.objs.some((o) => o[1] === 1))) return;
  const sum = new Map<number, { team: number; x: number; n: number }>();
  for (const s of d.samples) {
    if (s.t >= second) break;
    for (const o of s.objs) {
      if (!o[7]) continue;
      const a = sum.get(o[0]) ?? { team: o[2], x: 0, n: 0 };
      a.x += o[7][0];
      a.n++;
      sum.set(o[0], a);
    }
  }
  const keepers = new Set<number>();
  for (const team of [0, 1]) {
    const list = [...sum].filter(([, a]) => a.team === team && a.n > 1000).map(([id, a]) => ({ id, x: a.x / a.n }));
    const mean = list.reduce((s, a) => s + a.x, 0) / list.length;
    // The deepest of his team: the furthest from the middle on his team's side.
    const side = mean < 52.5 ? 1 : -1;
    list.sort((a, b) => side * (a.x - b.x));
    if (list[0]) keepers.add(list[0].id);
  }
  for (const s of d.samples) for (const o of s.objs) if (keepers.has(o[0])) o[1] = 1;
}

export function truthOf(dump: ReturnType<typeof loadMatch>["dump"], clean: AnalysisData): { truth: Record<Type, Truth>; dead: [number, number][] } {
  const second = dump.second_half;
  const homeRight = dump.team_map.home_attacks !== "left";
  // Events as the aligned analysis shows them: the 2nd half turned round.
  const events = dump.events.map((e) => {
    const turn = e.t >= second;
    const fx = (x: number | null) => (x === null ? null : turn ? 105 - x : x);
    const fy = (y: number | null) => (y === null ? null : turn ? 68 - y : y);
    return { ...e, x: fx(e.x), y: fy(e.y), end_x: fx(e.end_x), end_y: fy(e.end_y) };
  });
  const depth = (side: TeamSide, x: number) => ((side === "home") === homeRight ? x : 105 - x);
  const truth = Object.fromEntries(TYPES.map((t) => [t, { real: [], neutral: [] }])) as Record<Type, Truth>;
  const setPieces = events.filter((e) => e.type === "SET PIECE").map((e) => e.t);
  for (const e of events) {
    // Recoveries: a transition proposed where the team really won the ball (not at a restart) is right. Most real
    // recoveries are not proposed by design (lost again at once, same action): only the precision says something.
    if (e.type === "RECOVERY") truth.transizione.real.push({ t: e.t, side: e.team, what: `RECOVERY ${e.sub}` });
    if (e.type === "SHOT") {
      const d = e.x !== null ? 105 - depth(e.team, e.x) : NaN;
      truth.tiro.real.push({ t: e.t, side: e.team, what: `${e.sub || "tiro"} da ${Math.round(d)} m${d > BOX_DEPTH || Math.abs((e.y ?? MID_Y) - MID_Y) > BOX_HALF ? " (fuori area)" : ""}` });
    }
    if (!["PASS", "BALL LOST", "BALL OUT"].includes(e.type) || e.x === null || e.y === null) continue;
    const from = depth(e.team, e.x);
    const to = e.end_x !== null ? depth(e.team, e.end_x) : null;
    const intoBox = to !== null && e.end_y !== null && 105 - to <= BOX_DEPTH && Math.abs(e.end_y - MID_Y) <= BOX_HALF;
    const wide = 105 - from <= 30 && Math.abs(e.y - MID_Y) > BOX_HALF;
    if (e.sub.includes("CROSS")) truth.cross.real.push({ t: e.t, side: e.team, what: `${e.type} ${e.sub}` });
    else if (wide && intoBox) truth.cross.neutral.push({ t: e.t, side: e.team, what: `${e.type} ${e.sub} dalla fascia in area` });
    if (to === null) continue;
    const dead = e.sub.includes("GOAL KICK") || setPieces.some((t) => e.t - t >= -0.2 && e.t - t <= 1.5);
    const what = `${e.type} ${e.sub} da ${Math.round(from)} a ${Math.round(to)} m in ${(e.end - e.t).toFixed(1)} s`;
    if (from <= 45 && to - from >= 30 && to >= 60 && !dead) truth.gioco_diretto.real.push({ t: e.t, side: e.team, what });
    else if (to - from >= 22 && to >= 52) truth.gioco_diretto.neutral.push({ t: e.t, side: e.team, what: `${what}${dead ? " (palla inattiva)" : ""}` });
  }
  // Entries into the box on the clean path, for the team of the last event.
  let k = 0;
  let last: TeamSide | null = null;
  let prev: { t: number; x: number; y: number } | null = null;
  const S = clean.samples;
  for (let i = 0; i < S.length; i++) {
    const b = S[i].ball?.[3];
    while (k < events.length && events[k].t <= S[i].t) {
      if (["PASS", "CARRY", "RECOVERY", "SHOT", "SET PIECE"].includes(events[k].type)) last = events[k].team;
      k++;
    }
    if (!b) {
      prev = null;
      continue;
    }
    const cur = { t: S[i].t, x: b[0], y: b[1] };
    if (prev && last && cur.t - prev.t < 0.5) {
      const inside = (p: { x: number; y: number }) => 105 - depth(last!, p.x) <= BOX_DEPTH && Math.abs(p.y - MID_Y) <= BOX_HALF;
      const next = S[i + 2]?.ball?.[3];
      if (!inside(prev) && inside(cur) && next && inside({ x: next[0], y: next[1] })) {
        const list = truth.ingresso_area.real;
        if (!list.length || cur.t - list[list.length - 1].t >= 4 || list[list.length - 1].side !== last) list.push({ t: cur.t, side: last, what: "palla in area" });
      }
    }
    prev = cur;
  }
  const dead = nullRuns(S).map(([i, j]): [number, number] => [S[i].t, S[j - 1].t]).filter(([a, b]) => b - a >= 1);
  return { truth, dead };
}

export function when(type: Type, e: TagEvent): number {
  return e.kind === "event" ? e.at ?? e.start : e.start;
}

export function matchesReal(type: Type, e: TagEvent, r: Real): boolean {
  if (e.owner !== r.side) return false;
  // A transition's clip starts a few seconds before the recovery (3 by default, fewer after a stoppage).
  if (type === "transizione") return r.t >= e.start - MATCH_S && r.t <= e.start + 2 * MATCH_S;
  // A moment holds the long ball anywhere inside it; an event is an instant.
  if (e.kind === "moment") return r.t >= e.start - MATCH_S && r.t <= e.end;
  return Math.abs(when(type, e) - r.t) <= MATCH_S;
}

export const pick = (type: Type, all: TagEvent[]) => all.filter((e) => (type === "gioco_diretto" ? e.attack_phase === "gioco_diretto" : type === "transizione" ? e.moment === "transizione" : e.code === type));

