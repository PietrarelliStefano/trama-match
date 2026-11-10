/**
 * Makes clean tracking (Metrica, 5 samples a second after external/convert.py) look like the pre-analysis of a
 * video, to measure the proposal rules with the data the analyst really has (scripts/eval/metrica_rules.ts).
 *
 * What a video pre-analysis does to the truth (docs/STATO.md: ball seen in 76% of the samples, tracks 2.6 s long):
 * - the ball is never seen beyond the lines, is lost when it flies (hard kicks: crosses, shots, long balls), and
 *   drops out in stretches anyway; now and then the "ball" is something else (a spare ball by the touchline);
 * - when play is stopped the ball is on the pitch, still, where play restarts (free kick, corner, goal kick), or in
 *   a player's hands (throw-in: not seen). Metrica gives no ball at all while play is stopped, so one is made up;
 * - a player in ten is not seen, positions are off by about a metre, sometimes by many (a wrong box), and a
 *   track keeps its id only for a few seconds. The metre is mostly the calibration's: the same for everything in
 *   the picture and slow to change (`driftM`); what changes from one sample to the next is small (`jitterM`),
 *   or every step of a dribble would look like a kick.
 * `deadBall: false` leaves play stopped without a ball at all (as Metrica gives it): the other extreme, to see
 * how much a result depends on the made-up ball.
 *
 * Deterministic for a seed. Nothing here knows the events: only the tracking.
 */
import type { AnalysisData, AnalysisObject, AnalysisSample } from "../../app/src/api/types";

export interface Degrade {
  /** Whole flights lost: share of the kicks faster than `airMs` (and of those faster than `fastMs`). */
  airLost: number;
  fastLost: number;
  airMs: number;
  fastMs: number;
  /** Samples of a flight lost one by one, when the flight as a whole is seen. */
  airSample: number;
  /** A stretch without the ball starts at a sample with this chance, and lasts 2–11 samples. */
  dropStart: number;
  /** A wrong "ball" somewhere else, per sample. */
  falseBall: number;
  /** Players not seen (half one sample at a time, half for a second or two). */
  unseen: number;
  /** Position error: a drift shared by ball and players (about ± this, m), a jitter of each (± m), and the chance of a wrong box 3–10 m away. */
  driftM: number;
  jitterM: number;
  ballJitterM: number;
  jump: number;
  /** Make up the ball while play is stopped (see above). */
  deadBall: boolean;
  /** A track gets a new id at each sample with this chance (median life 2.6 s at 0.05). */
  newTrack: number;
}

/** Chosen so that the unchanged rules give on Metrica roughly what they gave on the real video (see metrica_rules.ts). */
export const VIDEO_LIKE: Degrade = {
  airLost: 0.45, fastLost: 0.6, airMs: 14, fastMs: 22, airSample: 0.3, dropStart: 0.02, falseBall: 0.004,
  unseen: 0.1, driftM: 1, jitterM: 1, ballJitterM: 0.3, jump: 0.003, newTrack: 0.05, deadBall: true,
};

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type P = [number, number];
const onPitch = (p: P, margin = 0) => p[0] >= margin && p[0] <= 105 - margin && p[1] >= margin && p[1] <= 68 - margin;

/** Runs [from, to) of samples without the ball. */
export function nullRuns(samples: AnalysisSample[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].ball?.[3]) continue;
    let j = i;
    while (j < samples.length && !samples[j].ball?.[3] && (j === i || samples[j].t - samples[j - 1].t < 1)) j++;
    out.push([i, j]);
    i = j - 1;
  }
  return out;
}

export function degrade(clean: AnalysisData, seed: number, D: Degrade = VIDEO_LIKE): AnalysisData {
  const r = rng(seed);
  const src = clean.samples;
  const ball: (P | null)[] = src.map((s) => (s.ball?.[3] ? [s.ball[3][0], s.ball[3][1]] : null));

  // 1. A ball while play is stopped: where play restarts, or not seen (out, in the hands).
  for (const [i, j] of nullRuns(src)) {
    if (!D.deadBall || src[j - 1].t - src[i].t < 1) continue;
    const before = i > 0 && src[i].t - src[i - 1].t < 1 ? ball[i - 1] : null;
    const after = j < src.length && src[j].t - src[j - 1].t < 1 ? ball[j] : null;
    const restart: P | null = after ? [Math.min(104.7, Math.max(0.3, after[0])), Math.min(67.7, Math.max(0.3, after[1]))] : null;
    const a = src[i].t;
    const b = src[j - 1].t;
    const foul = !before || onPitch(before, 3);
    const throwIn = !!restart && (restart[1] < 1.5 || restart[1] > 66.5);
    const share = 0.3 + 0.6 * r();
    const change = foul ? a + share * (b - a) : a + Math.max(2, share * (b - a));
    const lateThrow = r() < 0.5;
    for (let k = i; k < j; k++) {
      const t = src[k].t;
      if (foul && before && t < change) ball[k] = before;
      else if (t < change + (foul ? 1 : 0)) ball[k] = null;
      else if (throwIn) ball[k] = lateThrow && b - t <= 1 ? restart : null;
      else ball[k] = restart;
    }
  }

  // 2. Flights: the speed of the true ball from one sample to the next; a hard kick is lost until the ball slows down.
  const speed = ball.map((p, i) => {
    const q = i > 0 ? ball[i - 1] : null;
    const dt = i > 0 ? src[i].t - src[i - 1].t : 0;
    return p && q && dt > 0 && dt < 0.5 ? Math.hypot(p[0] - q[0], p[1] - q[1]) / dt : 0;
  });
  const hidden = new Array<boolean>(src.length).fill(false);
  for (let i = 1; i < src.length; i++) {
    if (speed[i] < D.airMs || speed[i - 1] >= D.airMs * 0.7) continue;
    let j = i;
    let peak = 0;
    while (j < src.length && speed[j] >= D.airMs * 0.7) peak = Math.max(peak, speed[j++]);
    const lost = r() < (peak >= D.fastMs ? D.fastLost : D.airLost);
    for (let k = i; k < Math.min(src.length, j + 1); k++) hidden[k] = lost || r() < D.airSample;
    i = j;
  }
  let drop = 0;
  const ids = new Map<number, number>();
  let nextId = 100_000;
  const occluded = new Map<number, number>();
  let driftX = 0;
  let driftY = 0;
  const samples = src.map((s, i): AnalysisSample => {
    // The calibration's error wanders: a random walk pulled back to zero, about ±driftM wide.
    driftX = 0.97 * driftX + (r() - 0.5) * 0.6 * D.driftM;
    driftY = 0.97 * driftY + (r() - 0.5) * 0.6 * D.driftM;
    // 3. The ball as the video sees it.
    if (drop <= 0 && r() < D.dropStart) drop = 2 + Math.floor(r() * 10);
    let b = ball[i];
    if (b && !onPitch(b)) b = null;
    if (drop-- > 0 || hidden[i]) b = null;
    if (b) b = [b[0] + driftX + (r() - 0.5) * 2 * D.ballJitterM, b[1] + driftY + (r() - 0.5) * 2 * D.ballJitterM];
    if (r() < D.falseBall) b = r() < 0.5 ? [r() * 105, r() < 0.5 ? 0.5 + r() : 66.5 + r()] : [r() * 105, r() * 68];
    // 4. The players.
    const objs: AnalysisObject[] = [];
    for (const o of s.objs) {
      const left = occluded.get(o[0]) ?? 0;
      if (left > 0) {
        occluded.set(o[0], left - 1);
        continue;
      }
      if (r() < D.unseen / 2) continue;
      if (r() < D.unseen / 2 / 7) {
        occluded.set(o[0], 4 + Math.floor(r() * 6));
        continue;
      }
      if (!ids.has(o[0]) || r() < D.newTrack) ids.set(o[0], nextId++);
      let pos = o[7];
      if (pos) {
        pos = [pos[0] + driftX + (r() - 0.5) * 2 * D.jitterM, pos[1] + driftY + (r() - 0.5) * 2 * D.jitterM];
        if (r() < D.jump) {
          const far = 3 + r() * 7;
          const angle = r() * Math.PI * 2;
          pos = [pos[0] + Math.cos(angle) * far, pos[1] + Math.sin(angle) * far];
        }
      }
      objs.push([ids.get(o[0])!, o[1], o[2], o[3], o[4], o[5], o[6], pos]);
    }
    return { ...s, q: 0.8 + r() * 0.2, objs, ball: b ? [0.5, 0.5, 0.8, b] : null };
  });
  return { ...clean, samples };
}
