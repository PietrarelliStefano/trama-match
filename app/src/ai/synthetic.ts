/**
 * A synthetic pre-analysis for tests and timings: a whole match (default 28k samples at 5 per second) with
 * possessions changing hands, players following the ball, shots, crosses, entries into the box, stoppages,
 * close-ups, replays and stretches where the ball is not seen. Deterministic for a given seed.
 */
import type { AnalysisData, AnalysisObject, AnalysisSample } from "../api/types";

/** Small seeded PRNG (mulberry32). */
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

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function syntheticMatch(samples = 28_000, seed = 7): AnalysisData {
  const r = rng(seed);
  const out: AnalysisSample[] = [];
  // Cluster 0 attacks right, cluster 1 left. Base shape (depth from own goal, y) of 10 outfield players.
  const shape: [number, number][] = [
    [20, 10], [18, 27], [18, 41], [20, 58], [38, 14], [36, 34], [38, 54], [55, 12], [58, 34], [55, 56],
  ];
  let ball: [number, number] = [52.5, 34];
  let side: 0 | 1 = 0;
  let kind: "play" | "stop" | "close" | "replay" | "shot" | "cross" = "play";
  let left = 0;
  let vel: [number, number] = [0, 0];
  let cut = true;
  let hidden = 0;
  for (let i = 0; i < samples; i++) {
    const t = Math.round(i * 200) / 1000;
    if (left <= 0) {
      cut = true;
      const roll = r();
      const dir = side === 0 ? 1 : -1;
      if (roll < 0.06) [kind, left] = ["stop", 5 + r() * 25];
      else if (roll < 0.09) [kind, left] = ["close", 2 + r() * 6];
      else if (roll < 0.11) [kind, left] = ["replay", 4 + r() * 8];
      else if (roll < 0.19) {
        // A shot from shooting range at the goal mouth.
        kind = "shot";
        left = 1.2;
        ball = [side === 0 ? 105 - 15 - r() * 15 : 15 + r() * 15, 34 + (r() - 0.5) * 20];
        const goal: [number, number] = [side === 0 ? 105 : 0, 34 + (r() - 0.5) * 10];
        const d = Math.hypot(goal[0] - ball[0], goal[1] - ball[1]);
        const speed = 18 + r() * 10;
        vel = [((goal[0] - ball[0]) / d) * speed, ((goal[1] - ball[1]) / d) * speed];
        cut = false;
      } else if (roll < 0.25) {
        // A cross from the wing into the box.
        kind = "cross";
        left = 1.2;
        const wing = r() < 0.5 ? 4 + r() * 6 : 58 + r() * 6;
        ball = [side === 0 ? 105 - 10 - r() * 15 : 10 + r() * 15, wing];
        vel = [dir * (2 + r() * 4), (34 - wing) * (0.9 + r() * 0.4)];
        cut = false;
      } else {
        kind = "play";
        left = 4 + r() * 35;
        if (r() < 0.55) side = side === 0 ? 1 : 0;
        cut = r() < 0.3;
      }
    }
    left -= 0.2;
    const dir = side === 0 ? 1 : -1;
    if (kind === "play") {
      // Dribbles and passes, drifting towards the goal the team attacks.
      if (r() < 0.15) vel = [dir * (r() * 8 - 1), (r() - 0.5) * 10];
      ball = [clamp(ball[0] + vel[0] * 0.2, 1, 104), clamp(ball[1] + vel[1] * 0.2, 1, 67)];
      if (hidden <= 0 && r() < 0.01) hidden = 1 + r() * 8;
    } else if (kind === "shot" || kind === "cross") {
      ball = [clamp(ball[0] + vel[0] * 0.2, 0, 105), clamp(ball[1] + vel[1] * 0.2, 0, 68)];
    }
    hidden -= 0.2;
    const shot: AnalysisSample["shot"] =
      kind === "close" ? "primo_piano" : kind === "replay" ? "replay" : r() < 0.2 ? "campo_medio" : "campo_largo";
    const objs: AnalysisObject[] = [];
    if (kind !== "replay" && kind !== "close") {
      const still = kind === "stop";
      for (const team of [0, 1] as const) {
        const own = team === 0 ? 1 : -1;
        // The team shifts towards the ball; the team on the ball pushes up.
        const push = team === side ? 10 : -5;
        for (let k = 0; k < shape.length; k++) {
          const [dep, y] = shape[k];
          const x0 = team === 0 ? dep + push : 105 - dep - push;
          const jitter = still ? 0.05 : 0.6;
          const x = clamp(x0 + (ball[0] - 52.5) * 0.45 + (r() - 0.5) * jitter + own * 0, 0, 105);
          const yy = clamp(y + (ball[1] - 34) * 0.3 + (r() - 0.5) * jitter, 0, 68);
          objs.push([team * 100 + k + 1, 0, team, 0.1, 0.1, 0.12, 0.2, r() < 0.04 ? null : [x + Math.sin(t + k) * (still ? 0.02 : 0.8), yy]]);
        }
        objs.push([team * 100 + 50, 1, team, 0.1, 0.1, 0.12, 0.2, [team === 0 ? 4 : 101, 34]]);
      }
      if (kind === "play") {
        // Someone of the team on the ball has it at his feet (sometimes the other team touches it).
        const holder = r() < 0.08 ? (side === 0 ? 1 : 0) : side;
        objs.push([holder * 100 + 30, 0, holder, 0.1, 0.1, 0.12, 0.2, [ball[0] + 0.4, ball[1] + 0.3]]);
      }
      objs.push([999, 0, -3, 0.1, 0.1, 0.12, 0.2, [ball[0] + 8, ball[1] - 6]]); // referee
    }
    const seen = kind !== "replay" && kind !== "close" && hidden <= 0 && !(kind === "stop" && r() < 0.5) && r() > 0.03;
    const bx = kind === "shot" && r() < 0.05 ? 0.99 : 0.2 + (ball[0] / 105) * 0.6;
    out.push({
      t,
      shot,
      cut,
      q: kind === "replay" ? 0 : 0.6 + r() * 0.4,
      ...(kind === "replay" || kind === "close" ? {} : { H: [1, 0, 0, 0, 1, 0, 0, 0, 1] }),
      objs,
      ball: seen ? [bx, 0.5, 0.8, [ball[0], ball[1]]] : null,
    });
    cut = false;
  }
  return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples: out };
}
