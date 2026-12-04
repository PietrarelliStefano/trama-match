/**
 * How good the AI proposals turned out, judged by the analyst's own decisions:
 * accepted as proposed, accepted with other times, accepted as something
 * else, rejected — and what the analyst tagged where the AI proposed nothing.
 */
import type { AiOriginal, TagEvent, TeamSide } from "../api/types";
import type { Codebook } from "../analysis/codebook";
import { readEvent } from "../analysis/perspective";

/** Start and end within this many seconds of the proposal: accepted as it was. */
export const SAME_TIME_S = 2;

export type Verdict = "giusta" | "tempi" | "corretta" | "scartata" | "attesa";

export interface QualityRow {
  /** Proposal type in the analysed team's words ("Contropiede", "Tiro subito"…). */
  name: string;
  color: string;
  giusta: number;
  tempi: number;
  corretta: number;
  scartata: number;
  attesa: number;
  /** Tagged by the analyst, of this type, where the AI proposed nothing. */
  mancata: number;
}

export interface Quality {
  rows: QualityRow[];
  total: QualityRow;
}

const sameType = (a: Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code">, b: typeof a) =>
  a.kind === b.kind && a.moment === b.moment && a.owner === b.owner && a.attack_phase === b.attack_phase &&
  a.defense_phase === b.defense_phase && a.code === b.code;

const original = (e: TagEvent): AiOriginal =>
  e.ai_original ?? { kind: e.kind, moment: e.moment, owner: e.owner, attack_phase: e.attack_phase, defense_phase: e.defense_phase, code: e.code, start: e.start, end: e.end };

export function verdict(e: TagEvent): Verdict {
  if (e.status === "proposed") return "attesa";
  if (e.status === "rejected") return "scartata";
  const o = original(e);
  if (!sameType(e, o)) return "corretta";
  return Math.abs(e.start - o.start) <= SAME_TIME_S && Math.abs(e.end - o.end) <= SAME_TIME_S ? "giusta" : "tempi";
}

/** Share of the decided proposals that were right (with or without other times); null when none was decided. */
export function precision(r: Pick<QualityRow, "giusta" | "tempi" | "corretta" | "scartata">): number | null {
  const decided = r.giusta + r.tempi + r.corretta + r.scartata;
  return decided ? (r.giusta + r.tempi) / decided : null;
}

const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** Quality per proposal type, over the videos where the AI made proposals (tags by hand or imported are the reference). */
export function quality(events: TagEvent[], team: TeamSide, book: Codebook): Quality {
  const ai = events.filter((e) => e.origin === "ai");
  const videos = new Set(ai.map((e) => e.video_id));
  const rows = new Map<string, QualityRow>();
  const row = (e: Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code">) => {
    const typed = { ...(e as TagEvent), id: "", video_id: "", start: 0, end: 0, at: null, labels: {}, players: [], note: "", origin: "ai", status: "confirmed" } as TagEvent;
    const reading = readEvent(typed, team, book);
    let r = rows.get(reading.name);
    if (!r) rows.set(reading.name, (r = { name: reading.name, color: reading.color, giusta: 0, tempi: 0, corretta: 0, scartata: 0, attesa: 0, mancata: 0 }));
    return r;
  };
  for (const e of ai) row(original(e))[verdict(e)]++;
  // What the analyst tagged by hand, of a type the AI proposes, with no proposal over it.
  const proposedTypes = new Set(ai.map((e) => row(original(e)).name));
  for (const m of events) {
    if (m.origin === "ai" || m.status !== "confirmed" || !videos.has(m.video_id) || m.end <= m.start) continue;
    const r = row(m);
    if (!proposedTypes.has(r.name)) {
      rows.delete(r.name);
      continue;
    }
    const covered = ai.some((a) => a.video_id === m.video_id && overlap(a, m) > 0.5 * (m.end - m.start));
    if (!covered) r.mancata++;
  }
  const list = [...rows.values()].sort((a, b) => total(b) - total(a));
  const sum: QualityRow = { name: "Totale", color: "", giusta: 0, tempi: 0, corretta: 0, scartata: 0, attesa: 0, mancata: 0 };
  for (const r of list) for (const k of ["giusta", "tempi", "corretta", "scartata", "attesa", "mancata"] as const) sum[k] += r[k];
  return { rows: list, total: sum };
}

const total = (r: QualityRow) => r.giusta + r.tempi + r.corretta + r.scartata + r.attesa + r.mancata;

/** Within this many seconds, by the same team, an AI event and an imported one are the same. */
export const MATCH_S = 3;

export interface BenchmarkRow {
  code: string;
  name: string;
  /** In the imported data. */
  real: number;
  /** Proposed by the AI on the same tracking. */
  found: number;
  /** AI proposals that match a real event. */
  right: number;
  /** Real events the AI found. */
  caught: number;
}

/**
 * One-to-one matching of proposals and real events: each real event counts for one proposal only and the other way
 * round, the closest pairs first. `distance` gives the seconds between the two, or null when they cannot be the same
 * (other team, other video, too far). Counting every proposal near a real event (and every real event near a
 * proposal) flattered both figures: two proposals around one shot were both "right".
 */
export function matchPairs<A, B>(mine: readonly A[], real: readonly B[], distance: (a: A, b: B) => number | null): [number, number][] {
  const pairs: { i: number; j: number; d: number }[] = [];
  mine.forEach((a, i) => real.forEach((b, j) => {
    const d = distance(a, b);
    if (d !== null) pairs.push({ i, j, d });
  }));
  pairs.sort((x, y) => x.d - y.d || x.i - y.i || x.j - y.j);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const out: [number, number][] = [];
  for (const { i, j } of pairs) {
    if (usedA.has(i) || usedB.has(j)) continue;
    usedA.add(i);
    usedB.add(j);
    out.push([i, j]);
  }
  return out;
}

/**
 * The AI's events against an outside provider's, on the same match: how many
 * of its proposals are real (precision) and how many real ones it finds (recall).
 * Matched one to one (matchPairs), so `right` and `caught` are the same number.
 */
export function benchmark(found: TagEvent[], imported: TagEvent[], codes: string[], book: Codebook): BenchmarkRow[] {
  const at = (e: TagEvent) => e.at ?? e.start;
  const gap = (a: TagEvent, b: TagEvent) =>
    a.owner === b.owner && a.video_id === b.video_id && Math.abs(at(a) - at(b)) <= MATCH_S ? Math.abs(at(a) - at(b)) : null;
  return codes
    .map((code) => {
      const real = imported.filter((e) => e.kind === "event" && e.code === code);
      const mine = found.filter((e) => e.code === code);
      const name = book.byId.get(code)?.name ?? code;
      const pairs = matchPairs(mine, real, gap).length;
      return { code, name, real: real.length, found: mine.length, right: pairs, caught: pairs };
    })
    .filter((r) => r.real > 0);
}

/** ESPN gives a shot's time to within ~15 s: an AI shot this close (s) by the same team is the same. */
export const ESPN_MATCH_S = 25;
const ESPN_SHOTS = new Set(["tiro_porta", "tiro_fuori", "tiro_respinto", "gol"]);

/** The AI's shots against ESPN's commentary of the same match (on this video), one to one. */
export function benchmarkEspn(found: TagEvent[], espn: { kind: string; side: string; t: number }[], videoId: string): BenchmarkRow | null {
  const real = espn.filter((e) => ESPN_SHOTS.has(e.kind) && e.side);
  if (!real.length) return null;
  const mine = found.filter((e) => e.code === "tiro" && e.video_id === videoId);
  const pairs = matchPairs(mine, real, (m, r) => {
    const d = Math.abs((m.at ?? m.start) - r.t);
    return m.owner === r.side && d <= ESPN_MATCH_S ? d : null;
  }).length;
  return { code: "tiro_espn", name: "Tiri (cronaca ESPN, ±25 s)", real: real.length, found: mine.length, right: pairs, caught: pairs };
}

// -- the analyst's decisions in detail (scripts/eval/decisions.ts) ------------------------------------------------

/** Of the proposals the analyst confirmed or would find, the share the AI got: accepted / (accepted + not proposed). */
export function coverage(r: Pick<QualityRow, "giusta" | "tempi" | "mancata">): number | null {
  const all = r.giusta + r.tempi + r.mancata;
  return all ? (r.giusta + r.tempi) / all : null;
}

const typeName = (e: Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code">, team: TeamSide, book: Codebook) =>
  readEvent({ ...(e as TagEvent), id: "", video_id: "", start: 0, end: 0, at: null, labels: {}, players: [], note: "", origin: "ai", status: "confirmed" } as TagEvent, team, book).name;

export interface ChangedTo {
  from: string;
  to: string;
  n: number;
}

/** What the analyst turned the proposals into when the type was wrong ("Blocco medio → Blocco basso: 6"), most first. */
export function changedTo(events: TagEvent[], team: TeamSide, book: Codebook): ChangedTo[] {
  const counts = new Map<string, ChangedTo>();
  for (const e of events) {
    if (e.origin !== "ai" || verdict(e) !== "corretta") continue;
    const from = typeName(original(e), team, book);
    const to = typeName(e, team, book);
    const key = `${from}\u0000${to}`;
    const c = counts.get(key) ?? { from, to, n: 0 };
    c.n++;
    counts.set(key, c);
  }
  return [...counts.values()].sort((a, b) => b.n - a.n || a.from.localeCompare(b.from));
}

export interface TimeShift {
  name: string;
  /** Accepted proposals of this type (same type, any times). */
  n: number;
  /** Median of (analyst − AI) in seconds: > 0 = the analyst moved it later, so the AI was early. */
  start: number;
  end: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** How far the analyst moved start and end of the proposals kept as their type, per type. */
export function timeShifts(events: TagEvent[], team: TeamSide, book: Codebook): TimeShift[] {
  const by = new Map<string, { start: number[]; end: number[] }>();
  for (const e of events) {
    if (e.origin !== "ai") continue;
    const v = verdict(e);
    if (v !== "giusta" && v !== "tempi") continue;
    const o = original(e);
    const name = typeName(o, team, book);
    const d = by.get(name) ?? { start: [], end: [] };
    d.start.push(e.start - o.start);
    d.end.push(e.end - o.end);
    by.set(name, d);
  }
  return [...by.entries()]
    .map(([name, d]) => ({ name, n: d.start.length, start: median(d.start), end: median(d.end) }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

export interface Reviewed {
  video_id: string;
  /** Proposals decided (accepted in any way or rejected) and still waiting. */
  decided: number;
  waiting: number;
  /** Minutes of video from the first to the last decided proposal: how much of the match has been gone through. */
  minutes: number;
}

/** Per video, how much the analyst has already reviewed: enough for the figures to mean something (15–20 minutes). */
export function reviewedMinutes(events: TagEvent[]): Reviewed[] {
  const by = new Map<string, { decided: number; waiting: number; from: number; to: number }>();
  for (const e of events) {
    if (e.origin !== "ai") continue;
    const r = by.get(e.video_id) ?? { decided: 0, waiting: 0, from: Infinity, to: -Infinity };
    if (e.status === "proposed") r.waiting++;
    else {
      r.decided++;
      const o = original(e);
      r.from = Math.min(r.from, o.start, e.start);
      r.to = Math.max(r.to, o.end, e.end);
    }
    by.set(e.video_id, r);
  }
  return [...by.entries()].map(([video_id, r]) => ({
    video_id,
    decided: r.decided,
    waiting: r.waiting,
    minutes: r.decided ? Math.max(0, r.to - r.from) / 60 : 0,
  }));
}
