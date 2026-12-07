/** Values computed from the tags instead of tagged by hand. */
import type { MatchEvent, Part, TagEvent, Video, TeamSide } from "../api/types";
import type { Team } from "./codebook";
import { isMoment } from "./tagging";

const EPS = 0.05;
const PHASE_RANK: Record<string, number> = {
  rinvio: 0,
  costruzione_bassa: 1,
  sviluppo_medio: 2,
  gioco_diretto: 2,
  sviluppo_alto: 3,
};
/** A development without medio / alto (imported «Sviluppo») could be either: ranks from 2 to 3. */
const PHASE_RANK_MAX: Record<string, number> = { sviluppo: 3 };
/** A «Fase di possesso» without a sub-phase ranks by the zone of the ball (label zona_palla). */
const ZONE_RANK: Record<string, number> = { bassa: 1, media: 2, alta: 3 };
const zoneRank = (ev: TagEvent): number | undefined => {
  const z = ev.labels?.zona_palla;
  return ev.attack_phase === "fase_possesso" && typeof z === "string" ? ZONE_RANK[z] : undefined;
};
const rankLow = (ev: TagEvent): number | undefined => (ev.attack_phase === "sviluppo" ? 2 : PHASE_RANK[ev.attack_phase] ?? zoneRank(ev));
const rankHigh = (ev: TagEvent): number | undefined => PHASE_RANK_MAX[ev.attack_phase] ?? rankLow(ev);

const closedMoments = (events: TagEvent[]) =>
  events.filter((e) => isMoment(e) && e.end > e.start).sort((a, b) => a.start - b.start);

/** Possession number per moment: it changes only when the other team gets the ball. */
export function possessionNumbers(events: TagEvent[]): Map<string, number> {
  const out = new Map<string, number>();
  let n = 0;
  let owner = "";
  for (const ev of closedMoments(events)) {
    if (ev.moment === "gioco_fermo" || !ev.owner) continue;
    if (ev.owner !== owner) {
      n += 1;
      owner = ev.owner;
    }
    out.set(ev.id, n);
  }
  return out;
}

/**
 * What autoOutcome looks up, prepared once per list of events (lists are immutable snapshots of the store, so the
 * list itself is the cache key): the closed moments by start, and the instant events of each team by time.
 */
interface OutcomeIndex {
  moments: TagEvent[];
  instants: Map<string, TagEvent[]>;
}
const outcomeIndexes = new WeakMap<TagEvent[], OutcomeIndex>();

function outcomeIndex(events: TagEvent[]): OutcomeIndex {
  let index = outcomeIndexes.get(events);
  if (index) return index;
  const instants = new Map<string, TagEvent[]>();
  for (const e of events) {
    if (e.kind !== "event" || e.at == null) continue;
    const list = instants.get(e.owner);
    if (list) list.push(e);
    else instants.set(e.owner, [e]);
  }
  for (const list of instants.values()) list.sort((a, b) => a.at! - b.at!);
  index = { moments: closedMoments(events), instants };
  outcomeIndexes.set(events, index);
  return index;
}

/** First index of `list` (sorted by key) whose key is >= v. */
function lowerBound(list: TagEvent[], v: number, key: (e: TagEvent) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(list[mid]) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function nextMoment(moments: TagEvent[], ev: TagEvent): TagEvent | null {
  for (let i = lowerBound(moments, ev.end - EPS, (m) => m.start); i < moments.length; i++) {
    const m = moments[i];
    if (m.id === ev.id || m.moment === "gioco_fermo") continue;
    return m;
  }
  return null;
}

function hasEventInside(index: OutcomeIndex, ev: TagEvent, codes: string[]): boolean {
  const list = index.instants.get(ev.owner) ?? [];
  for (let i = lowerBound(list, ev.start - EPS, (e) => e.at!); i < list.length && list[i].at! <= ev.end + EPS; i++) {
    if (codes.includes(list[i].code)) return true;
  }
  return false;
}

/**
 * Outcome of a possession or transition, from what happens inside it and what
 * comes next. A value tagged by hand always wins over this.
 */
export function autoOutcome(events: TagEvent[], ev: TagEvent): string | null {
  if (ev.moment !== "possesso" && ev.moment !== "transizione") return null;
  if (!ev.owner || ev.end <= ev.start) return null;
  const index = outcomeIndex(events);
  if (hasEventInside(index, ev, ["tiro", "gol"])) return "tiro";
  if (hasEventInside(index, ev, ["ingresso_area"])) return "ingresso_area";
  const next = nextMoment(index.moments, ev);
  if (!next) return null;
  const lost = next.owner && next.owner !== ev.owner;
  if (ev.moment === "transizione") {
    if (lost) return "persa_subito";
    if (next.moment === "palla_inattiva") return "pi_conquistata";
    if (next.moment === "possesso") return "consolidato";
    return null;
  }
  if (lost) return "palla_persa";
  if (next.moment === "palla_inattiva") return "pi_conquistata";
  if (next.moment === "possesso" && ev.attack_phase && next.attack_phase) {
    // Only when it surely went back (a development without medio / alto could be either of its two ranks).
    const a = rankLow(ev);
    const b = rankHigh(next);
    if (a !== undefined && b !== undefined && b < a) return "ricomincia";
  }
  return null;
}

/** The group holding the outcome for this item, if any. */
export function outcomeGroup(ev: TagEvent): string | null {
  if (ev.moment === "possesso") return "esito";
  if (ev.moment === "transizione") return "esito_tr";
  if (ev.moment === "palla_inattiva") return ev.attack_phase === "rigore" ? "rigore_esito" : "esito_pi";
  return null;
}

const PART_BASE: Partial<Record<Part, number>> = { "1T": 0, "2T": 45, "1TS": 90, "2TS": 105 };
const PART_LENGTH: Partial<Record<Part, number>> = { "1T": 45, "2T": 45, "1TS": 15, "2TS": 15 };

/** Minute of play as broadcasters show it ("12'", "45+2'"), from the kickoff mark. */
export function matchMinute(video: Pick<Video, "part" | "kickoff_offset"> & { second_half?: number | null }, t: number): string | null {
  // A whole match in one video counts as the first half until the second half mark.
  if (video.part === "ALTRO" && video.kickoff_offset != null) {
    const second = video.second_half != null && t >= video.second_half;
    return matchMinute({ part: second ? "2T" : "1T", kickoff_offset: second ? video.second_half! : video.kickoff_offset }, t);
  }
  const base = PART_BASE[video.part];
  const length = PART_LENGTH[video.part];
  if (base === undefined || length === undefined || video.kickoff_offset == null) return null;
  const elapsed = t - video.kickoff_offset;
  if (elapsed < 0) return null;
  const minute = Math.floor(elapsed / 60) + 1;
  return minute > length ? `${base + length}+${minute - length}'` : `${base + minute}'`;
}

export const PERIOD_PARTS: Record<number, Part> = { 1: "1T", 2: "2T", 3: "1TS", 4: "2TS" };

/** Video and video time of a period's kickoff, from the marks of the Gara page (null when not set). */
export function periodStart(videos: Pick<Video, "id" | "part" | "kickoff_offset" | "second_half">[], period: number): { videoId: string; t: number } | null {
  const own = videos.find((v) => v.part === PERIOD_PARTS[period] && v.kickoff_offset != null);
  if (own) return { videoId: own.id, t: own.kickoff_offset! };
  const whole = videos.filter((v) => v.part === "ALTRO");
  if (whole.length === 1 && (period === 1 || period === 2)) {
    const mark = period === 1 ? whole[0].kickoff_offset : whole[0].second_half;
    if (mark != null) return { videoId: whole[0].id, t: mark };
  }
  return null;
}

/** A match event placed on a video: where it happened, by the kickoff marks. */
export interface PlacedMatchEvent extends MatchEvent {
  id: string;
  videoId: string;
  t: number;
}

export function placeMatchEvents(events: MatchEvent[], videos: Pick<Video, "id" | "part" | "kickoff_offset" | "second_half">[]): PlacedMatchEvent[] {
  const out: PlacedMatchEvent[] = [];
  events.forEach((e, i) => {
    const start = periodStart(videos, e.period);
    if (start) out.push({ ...e, id: `espn-${i}`, videoId: start.videoId, t: start.t + e.seconds });
  });
  return out;
}

const TIMELINE_KINDS: MatchEvent["kind"][] = ["gol", "giallo", "rosso", "cambio"];

/** The match events shown on the timeline: goals, cards and substitutions of the analysed team only. */
export function teamMatchEvents<T extends MatchEvent>(events: T[], team: TeamSide): T[] {
  return events.filter((e) => TIMELINE_KINDS.includes(e.kind) && e.side === team);
}

/** Where tagging resumes on a video: after its last tag, else at kickoff, else at the start. */
export function startTime(video: Pick<Video, "id" | "kickoff_offset">, events: TagEvent[]): number {
  const ends = events.filter((e) => e.video_id === video.id).map((e) => e.end);
  if (ends.length) return Math.max(...ends);
  return video.kickoff_offset ?? 0;
}

export interface Situation {
  home: number;
  away: number;
  /** Players sent off. */
  redHome: number;
  redAway: number;
}

/**
 * Score and red cards before time `t` of `video`, counting earlier parts of the
 * match too. Videos are ordered by their position in the project.
 */
export function situationAt(events: TagEvent[], videos: Video[], videoId: string, t: number): Situation {
  const order = new Map(videos.map((v, i) => [v.id, i]));
  const current = order.get(videoId) ?? 0;
  const out: Situation = { home: 0, away: 0, redHome: 0, redAway: 0 };
  for (const e of events) {
    if (e.kind !== "event" || !e.owner) continue;
    const idx = order.get(e.video_id);
    if (idx === undefined) continue;
    const at = e.at ?? e.start;
    if (idx > current || (idx === current && at > t)) continue;
    if (e.code === "gol") out[e.owner] += 1;
    if (e.code === "cartellino" && e.labels.cartellino_colore === "rosso") {
      if (e.owner === "home") out.redHome += 1;
      else out.redAway += 1;
    }
  }
  return out;
}

/** "In vantaggio", "In parità"… for the analysed team. */
export function scoreState(s: Situation, team: Team): string {
  const ours = s[team];
  const theirs = team === "home" ? s.away : s.home;
  return ours > theirs ? "In vantaggio" : ours < theirs ? "In svantaggio" : "In parità";
}

export function numbersState(s: Situation, team: Team): string {
  const ourReds = team === "home" ? s.redHome : s.redAway;
  const theirReds = team === "home" ? s.redAway : s.redHome;
  if (ourReds === theirReds) return "Parità numerica";
  const diff = Math.abs(ourReds - theirReds);
  return ourReds < theirReds ? `Superiorità numerica (+${diff})` : `Inferiorità numerica (−${diff})`;
}
