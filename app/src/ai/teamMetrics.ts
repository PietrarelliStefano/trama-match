/**
 * Team shape over time, from the pre-analysis (positions in metres, `prepareAnalysis` already applied):
 * for each team and sample, measured on its outfield players only (goalkeepers out),
 * - line: height of the back line = mean distance from the own goal line of the 4 deepest players (as proposals.blockLine);
 * - length: from the deepest to the most advanced player (m, along the pitch);
 * - width: lateral spread, 10th to 90th percentile of y (m), so one winger hugging the touchline does not decide it;
 * - compact: mean distance of the players from the team's centroid (m; smaller = more compact);
 * - gap: distance between the lines, defence to midfield: mean depth of the middle players (all but the 4 deepest
 *   and the 2 most advanced) minus the back line (m).
 * Samples count only in play (wide or medium shot), with at least MIN_PLAYERS outfield players of that team placed on
 * the pitch: with fewer, the deepest or most advanced one is often the missing one and every measure is biased.
 * Phases come from the ball (`proposals.possessions`): in possession, out of possession; the rest (stoppages, no team
 * on the ball) only counts in "all".
 * Over time: a value per minute of video, the mean over a window of `windowS` centred on it; per half: the mean.
 * A point backed by less than `scarceS` of valid samples is "scarce" (shown, but marked), under `minS` it is not given.
 */
import type { AnalysisData, AnalysisInfo, TeamSide } from "../api/types";
import { attackDirection, PITCH_LENGTH, sideOf } from "./ai";
import { possessions } from "./proposals";
import type { PhaseRules } from "./rules";

export const METRICS = ["line", "length", "width", "compact", "gap"] as const;
export type Metric = (typeof METRICS)[number];
export const PHASES = ["in", "out", "all"] as const;
export type Phase = (typeof PHASES)[number];

export const METRIC_INFO: Record<Metric, { label: string; short: string; hint: string }> = {
  line: { label: "Altezza della linea", short: "Linea", hint: "Distanza dalla propria porta dei 4 giocatori di movimento più arretrati (m)" },
  length: { label: "Lunghezza", short: "Lungh.", hint: "Dal giocatore di movimento più arretrato al più avanzato (m)" },
  width: { label: "Ampiezza", short: "Ampiezza", hint: "Distanza laterale tra il 10° e il 90° percentile dei giocatori di movimento (m)" },
  compact: { label: "Compattezza", short: "Compatt.", hint: "Distanza media dei giocatori di movimento dal baricentro della squadra (m): più bassa = più corta e stretta" },
  gap: { label: "Distanza difesa–centrocampo", short: "Dif.–centr.", hint: "Dalla linea difensiva (4 più arretrati) alla media dei giocatori di mezzo, esclusi i 2 più avanzati (m)" },
};

export const PHASE_INFO: Record<Phase, { label: string; short: string }> = {
  in: { label: "Fase offensiva (in possesso)", short: "FP" },
  out: { label: "Fase difensiva (non possesso)", short: "FNP" },
  all: { label: "Tutto il gioco", short: "Tutto" },
};

/** Outfield players of a team needed in a sample (of 10). */
export const MIN_PLAYERS = 8;
/** Rolling window (s) of the values over time, and the step between points. */
export const WINDOW_S = 300;
export const STEP_S = 60;
/** Seconds of valid samples a point needs to be given, and to be trusted. */
export const MIN_S = 5;
export const SCARCE_S = 20;
/** A half's figure needs this many seconds of valid samples. */
export const HALF_MIN_S = 60;

const PLAY = new Set(["campo_largo", "campo_medio"]);
const NM = METRICS.length;

export interface MetricsOptions {
  /** Start of the 2nd half in a whole-match video (video.second_half): splits the halves. */
  secondHalf?: number | null;
  windowS?: number;
  stepS?: number;
  rules?: Partial<PhaseRules>;
}

/** A value with how many seconds of valid samples are behind it. */
export interface Point {
  t: number;
  value: number | null;
  seconds: number;
  scarce: boolean;
}

export interface HalfFigures {
  label: string;
  from: number;
  to: number;
  /** side → phase → metric → mean (null without enough data), plus the seconds measured. */
  teams: Record<TeamSide, Record<Phase, { values: Record<Metric, number | null>; seconds: number }>>;
}

export interface TeamMetrics {
  /** Centre of each point over time (video seconds). */
  times: number[];
  /** side → phase → metric → points, aligned with `times`. */
  series: Record<TeamSide, Record<Phase, Record<Metric, Point[]>>>;
  halves: HalfFigures[];
  /** Share of the samples in play with the team measurable (≥ MIN_PLAYERS placed). */
  coverage: Record<TeamSide, number>;
  /** Sample spacing (s) used to turn counts into seconds. */
  dt: number;
}

/** p-th quantile (0..1) of a sorted array, linearly interpolated. */
export function quantile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (!n) return NaN;
  const pos = (n - 1) * p;
  const i = Math.floor(pos);
  const f = pos - i;
  return i + 1 < n ? sorted[i] + f * (sorted[i + 1] - sorted[i]) : sorted[i];
}

/** Sorts the first n items of a small array in place (insertion sort: a team is at most 11 players). */
function sortSmall(a: Float64Array | number[], n: number): void {
  for (let i = 1; i < n; i++) {
    const v = a[i];
    let j = i - 1;
    while (j >= 0 && a[j] > v) {
      a[j + 1] = a[j];
      j--;
    }
    a[j + 1] = v;
  }
}

/**
 * The five measures of one team in one sample, from the outfield players' depth (m from the own goal line) and
 * lateral position, the first `n` items of each (n = their length by default). Null with fewer than MIN_PLAYERS.
 * `out` is filled in METRICS order. The two arrays are sorted in place (each on its own).
 */
export function shapeOf(depths: Float64Array | number[], ys: Float64Array | number[], out: Float64Array = new Float64Array(NM), n = depths.length, min = MIN_PLAYERS): Float64Array | null {
  if (n < min || n < 7) return null;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    cx += depths[i];
    cy += ys[i];
  }
  cx /= n;
  cy /= n;
  let spread = 0;
  for (let i = 0; i < n; i++) spread += Math.hypot(depths[i] - cx, ys[i] - cy);
  sortSmall(depths, n);
  sortSmall(ys, n);
  const d = depths;
  const back = (d[0] + d[1] + d[2] + d[3]) / 4;
  let mid = 0;
  for (let i = 4; i < n - 2; i++) mid += d[i];
  mid /= n - 6;
  const q = (p: number) => {
    const pos = (n - 1) * p;
    const i = Math.floor(pos);
    return i + 1 < n ? ys[i] + (pos - i) * (ys[i + 1] - ys[i]) : ys[i];
  };
  out[0] = back;
  out[1] = d[n - 1] - d[0];
  out[2] = q(0.9) - q(0.1);
  out[3] = spread / n;
  out[4] = mid - back;
  return out;
}

/**
 * Documents without goalkeepers marked (some open tracking data): the goalkeeper of each team is the long track that
 * stays deepest on average. In a video pre-analysis the pipeline marks them, and tracks are too short for this.
 */
function inferKeepers(data: AnalysisData, map: AnalysisInfo["team_map"], dir: Record<TeamSide, "left" | "right">): Set<number> {
  const marked = { home: false, away: false };
  const sums = new Map<number, { side: TeamSide; sum: number; n: number }>();
  for (const s of data.samples) {
    for (const o of s.objs) {
      const side = sideOf(o, map);
      if (!side) continue;
      if (o[1] === 1) marked[side] = true;
      const pos = o[7];
      if (o[1] !== 0 || !pos) continue;
      const a = sums.get(o[0]) ?? { side, sum: 0, n: 0 };
      a.sum += dir[side] === "right" ? pos[0] : PITCH_LENGTH - pos[0];
      a.n++;
      sums.set(o[0], a);
    }
  }
  const out = new Set<number>();
  const minN = Math.max(300, data.samples.length * 0.05);
  for (const side of ["home", "away"] as const) {
    if (marked[side]) continue;
    let best: { id: number; mean: number } | null = null;
    for (const [id, a] of sums) {
      if (a.side !== side || a.n < minN) continue;
      const mean = a.sum / a.n;
      if (!best || mean < best.mean) best = { id, mean };
    }
    // Only a real keeper: on average well behind everyone (a centre-back stays above 15 m).
    if (best && best.mean < 15) out.add(best.id);
  }
  return out;
}

function sampleStep(data: AnalysisData): number {
  const gaps: number[] = [];
  const s = data.samples;
  for (let i = 1; i < s.length && gaps.length < 2000; i += Math.max(1, Math.floor(s.length / 2000))) {
    const g = s[i].t - s[i - 1].t;
    if (g > 0 && g < 2) gaps.push(g);
  }
  if (!gaps.length) return 1 / (data.fps || 5);
  gaps.sort((a, b) => a - b);
  return gaps[gaps.length >> 1];
}

/** Per sample: the measures of each team (NaN when not measurable) and its phase (1 in, -1 out, 0 neither). */
export interface PerSample {
  t: Float64Array;
  values: Record<TeamSide, Float64Array>;
  phase: Record<TeamSide, Int8Array>;
  play: Uint8Array;
}

export function perSample(data: AnalysisData, map: AnalysisInfo["team_map"], rules?: Partial<PhaseRules>): PerSample {
  const samples = data.samples;
  const n = samples.length;
  const dir = { home: attackDirection(data, map, "home"), away: attackDirection(data, map, "away") };
  const keepers = inferKeepers(data, map, dir);
  const t = new Float64Array(n);
  const values = { home: new Float64Array(n * NM).fill(NaN), away: new Float64Array(n * NM).fill(NaN) };
  const phase = { home: new Int8Array(n), away: new Int8Array(n) };
  const play = new Uint8Array(n);
  // Up to 32 placed players per team and sample (wrong detections included): more are ignored.
  const buf = { home: { d: new Float64Array(32), y: new Float64Array(32), n: 0 }, away: { d: new Float64Array(32), y: new Float64Array(32), n: 0 } };
  const out = new Float64Array(NM);
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    t[i] = s.t;
    if (!PLAY.has(s.shot)) continue;
    play[i] = 1;
    buf.home.n = buf.away.n = 0;
    for (const o of s.objs) {
      const pos = o[7];
      if (!pos || o[1] !== 0 || keepers.has(o[0])) continue;
      const side = sideOf(o, map);
      if (!side) continue;
      const b = buf[side];
      if (b.n === 32) continue;
      b.d[b.n] = dir[side] === "right" ? pos[0] : PITCH_LENGTH - pos[0];
      b.y[b.n++] = pos[1];
    }
    for (const side of ["home", "away"] as const) {
      if (!shapeOf(buf[side].d, buf[side].y, out, buf[side].n)) continue;
      values[side].set(out, i * NM);
    }
  }
  // Possession by the ball: proposals.possessions (stoppages, then touches).
  const list = possessions({ data, map, videoId: "", names: { home: "", away: "" }, rules });
  let k = 0;
  for (let i = 0; i < n; i++) {
    while (k < list.length && list[k].end < t[i]) k++;
    const p = list[k];
    if (!p || t[i] < p.start) continue;
    phase[p.side][i] = 1;
    phase[p.side === "home" ? "away" : "home"][i] = -1;
  }
  return { t, values, phase, play };
}

const phaseOk = (ph: Phase, code: number) => ph === "all" || (ph === "in" ? code === 1 : code === -1);

export function teamMetrics(data: AnalysisData, map: AnalysisInfo["team_map"], opts: MetricsOptions = {}): TeamMetrics {
  const per = perSample(data, map, opts.rules);
  return summarise(per, sampleStep(data), opts);
}

/** Rolling means and per-half means from the per-sample measures (prefix sums: O(samples + points)). */
export function summarise(per: PerSample, dt: number, opts: MetricsOptions = {}): TeamMetrics {
  const windowS = opts.windowS ?? WINDOW_S;
  const stepS = opts.stepS ?? STEP_S;
  const n = per.t.length;
  const first = n ? per.t[0] : 0;
  const last = n ? per.t[n - 1] : 0;
  const times: number[] = [];
  for (let c = Math.floor(first / stepS) * stepS + stepS / 2; c <= last + stepS / 2; c += stepS) times.push(c);

  // Prefix sums per side, phase and metric: sum and count.
  const series = {} as TeamMetrics["series"];
  const coverage = { home: 0, away: 0 };
  let inPlay = 0;
  for (let i = 0; i < n; i++) inPlay += per.play[i];
  const lower = (x: number) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (per.t[m] < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const halfBounds = halves(first, last, opts.secondHalf ?? null);
  const halfOut: HalfFigures[] = halfBounds.map(([label, from, to]) => ({ label, from, to, teams: {} as HalfFigures["teams"] }));

  for (const side of ["home", "away"] as const) {
    const v = per.values[side];
    let measured = 0;
    for (let i = 0; i < n; i++) if (!Number.isNaN(v[i * NM])) measured++;
    coverage[side] = inPlay ? measured / inPlay : 0;
    series[side] = {} as Record<Phase, Record<Metric, Point[]>>;
    for (const h of halfOut) h.teams[side] = {} as HalfFigures["teams"][TeamSide];
    for (const ph of PHASES) {
      const sum = new Float64Array((n + 1) * NM);
      const cnt = new Uint32Array(n + 1);
      for (let i = 0; i < n; i++) {
        const ok = !Number.isNaN(v[i * NM]) && phaseOk(ph, per.phase[side][i]);
        cnt[i + 1] = cnt[i] + (ok ? 1 : 0);
        for (let m = 0; m < NM; m++) sum[(i + 1) * NM + m] = sum[i * NM + m] + (ok ? v[i * NM + m] : 0);
      }
      const mean = (a: number, b: number, m: number) => (sum[b * NM + m] - sum[a * NM + m]) / (cnt[b] - cnt[a]);
      const byMetric = {} as Record<Metric, Point[]>;
      METRICS.forEach((metric) => (byMetric[metric] = []));
      for (const c of times) {
        // The window never crosses half time: the shape after the break is another story.
        const half = halfBounds.find(([, from, to]) => c >= from && c < to) ?? halfBounds[halfBounds.length - 1];
        const a = lower(Math.max(c - windowS / 2, half ? half[1] : -Infinity));
        const b = lower(Math.min(c + windowS / 2, half ? half[2] : Infinity));
        const seconds = (cnt[b] - cnt[a]) * dt;
        METRICS.forEach((metric, m) => {
          byMetric[metric].push({ t: c, value: seconds >= MIN_S ? round1(mean(a, b, m)) : null, seconds: round1(seconds), scarce: seconds < SCARCE_S });
        });
      }
      series[side][ph] = byMetric;
      for (const h of halfOut) {
        const a = lower(h.from);
        const b = lower(h.to);
        const seconds = (cnt[b] - cnt[a]) * dt;
        const values = {} as Record<Metric, number | null>;
        METRICS.forEach((metric, m) => (values[metric] = seconds >= HALF_MIN_S ? round1(mean(a, b, m)) : null));
        h.teams[side][ph] = { values, seconds: Math.round(seconds) };
      }
    }
  }
  return { times, series, halves: halfOut, coverage, dt };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

function halves(first: number, last: number, second: number | null): [string, number, number][] {
  if (second == null || second <= first || second > last) return [["Partita", first, last + 1e-6]];
  return [["1° tempo", first, second], ["2° tempo", second, last + 1e-6]];
}

/**
 * One team's means over several videos or matches (per-half figures), weighted by the seconds measured:
 * what the report shows per match.
 */
export function meanOf(halvesList: HalfFigures[], side: TeamSide): Record<Phase, { values: Record<Metric, number | null>; seconds: number }> {
  const out = {} as Record<Phase, { values: Record<Metric, number | null>; seconds: number }>;
  for (const ph of PHASES) {
    const values = {} as Record<Metric, number | null>;
    let seconds = 0;
    for (const h of halvesList) seconds += h.teams[side]?.[ph]?.values.line != null ? h.teams[side][ph].seconds : 0;
    for (const metric of METRICS) {
      let s = 0;
      let w = 0;
      for (const h of halvesList) {
        const f = h.teams[side]?.[ph];
        const v = f?.values[metric];
        if (v == null) continue;
        s += v * f.seconds;
        w += f.seconds;
      }
      values[metric] = w ? round1(s / w) : null;
    }
    out[ph] = { values, seconds };
  }
  return out;
}

/** Means of one team in one phase over a stretch of the match, with what is behind them. */
export interface PhaseAverage {
  /** Mean of each measure (m), null without a single valid sample. */
  values: Record<Metric, number | null>;
  /** Valid samples (≥ MIN_PLAYERS outfield players placed, in play, in this phase) and their seconds. */
  samples: number;
  seconds: number;
  /** Enough to be trusted: at least HALF_MIN_S seconds measured. */
  reliable: boolean;
}

export interface PhaseAverages {
  /** "1° tempo" / "2° tempo" with a secondHalf, else one "Partita". */
  halves: { label: string; from: number; to: number; phases: Record<Phase, PhaseAverage> }[];
  match: Record<Phase, PhaseAverage>;
  /** Share of the samples in play (inside the intervals) where the team could be measured. */
  coverage: number;
}

/**
 * Pure: per-phase averages of one team's shape (line height, length, width, compactness, defence–midfield distance),
 * per half and for the whole match, from a prepared analysis (`ai.prepareAnalysis`) and its team_map. `intervals`
 * (video seconds, [from, to]) limits the samples counted, e.g. to tagged moments; none = the whole video.
 * Phases from the ball as in Analisi (`possessions`, with the club's `rules` for stoppages).
 */
export function phaseAverages(
  data: AnalysisData,
  map: AnalysisInfo["team_map"],
  side: TeamSide,
  opts: { secondHalf?: number | null; intervals?: [number, number][]; rules?: Partial<PhaseRules> } = {},
): PhaseAverages {
  const per = perSample(data, map, opts.rules);
  const dt = sampleStep(data);
  const n = per.t.length;
  const ranges = opts.intervals ? [...opts.intervals].sort((a, b) => a[0] - b[0]) : null;
  const inside = (t: number) => !ranges || ranges.some(([a, b]) => t >= a && t <= b);
  const first = n ? per.t[0] : 0;
  const last = n ? per.t[n - 1] : 0;
  const bounds = halves(first, last, opts.secondHalf ?? null);
  const v = per.values[side];
  const acc = (from: number, to: number): Record<Phase, PhaseAverage> => {
    const out = {} as Record<Phase, PhaseAverage>;
    for (const ph of PHASES) {
      const sums = new Float64Array(NM);
      let count = 0;
      for (let i = 0; i < n; i++) {
        const t = per.t[i];
        if (t < from || t >= to || Number.isNaN(v[i * NM]) || !phaseOk(ph, per.phase[side][i]) || !inside(t)) continue;
        count++;
        for (let m = 0; m < NM; m++) sums[m] += v[i * NM + m];
      }
      const values = {} as Record<Metric, number | null>;
      METRICS.forEach((metric, m) => (values[metric] = count ? round1(sums[m] / count) : null));
      const seconds = Math.round(count * dt);
      out[ph] = { values, samples: count, seconds, reliable: seconds >= HALF_MIN_S };
    }
    return out;
  };
  let play = 0;
  let measured = 0;
  for (let i = 0; i < n; i++) {
    if (!per.play[i] || !inside(per.t[i])) continue;
    play++;
    if (!Number.isNaN(v[i * NM])) measured++;
  }
  return {
    halves: bounds.map(([label, from, to]) => ({ label, from, to, phases: acc(from, to) })),
    match: acc(first, last + 1e-6),
    coverage: play ? measured / play : 0,
  };
}
