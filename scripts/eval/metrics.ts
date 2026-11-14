/**
 * Team shape over time (app/src/ai/teamMetrics.ts) on the three open Metrica matches: per-half values on the clean
 * tracking and on the same tracking made to look like a video pre-analysis (scripts/eval/degrade.ts), and the error
 * the degradation brings, so we know how far to trust the figures on a video.
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && npx vite-node ../scripts/eval/metrics.ts -- /tmp/metrica [partite=1,2,3] [semi=3] [d.<nome>=valore ...]
 *
 * - semi: how many degradations (different seeds) are compared with the clean values (default 3);
 * - d.<nome>=valore: a setting of the degradation (degrade.ts), e.g. d.driftM=3 for a calibration off by ~3 m,
 *   d.unseen=0.2 for one player in five not seen;
 * - inquadratura=<m>: also leave out, in the degraded runs, every player more than <m>/2 metres from the centre of
 *   the picture along the pitch (the camera follows the ball, smoothed over ~2 s), as a broadcast wide shot does
 *   (about 50–60 m of pitch in view); default none. degrade.ts does not do this: it sees the whole pitch;
 * - spostamento=<m>: a calibration off by <m> metres along the pitch for the whole match (everything moved towards
 *   the right goal): a systematic error, unlike d.driftM which wanders and averages out.
 * Printed: per match and half, for each team and phase, clean value / degraded value; then the error per metric:
 * mean absolute difference of the per-half values and of the per-minute points (3-minute window), the share of
 * per-minute points marked "dati scarsi", and the time to compute one match.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TeamSide } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { METRIC_INFO, METRICS, PHASES, teamMetrics, type Metric, type Phase, type TeamMetrics } from "../../app/src/ai/teamMetrics";
import { degrade, VIDEO_LIKE } from "./degrade";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/metrics.ts -- <cartella di metrica_matches.py> [partite=1,2,3] [semi=3] [d.nome=valore ...]");
  process.exit(1);
}
const opt: Record<string, string> = {};
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  if (k.startsWith("d.")) (VIDEO_LIKE as unknown as Record<string, number | boolean>)[k.slice(2)] = v === "true" ? true : v === "false" ? false : Number(v);
  else opt[k] = v;
}
const matches = (opt.partite ?? "1,2,3").split(",").map(Number);
const seeds = Number(opt.semi ?? 3);
const view = opt.inquadratura ? Number(opt.inquadratura) : 0;
const shift = opt.spostamento ? Number(opt.spostamento) : 0;

/** Only what a camera following the ball shows (players within view/2 m of the picture's centre along the pitch). */
function cropToView(d: AnalysisData, width: number): AnalysisData {
  let centre = 52.5;
  let last = -Infinity;
  for (const s of d.samples) {
    const ball = s.ball?.[3];
    const dt = Math.min(1, Math.max(0, s.t - last));
    last = s.t;
    if (ball) centre += (ball[0] - centre) * Math.min(1, dt / 2);
    const lo = Math.min(Math.max(centre - width / 2, 0), 105 - width);
    s.objs = s.objs.filter((o) => !o[7] || (o[7][0] >= lo && o[7][0] <= lo + width));
  }
  return d;
}

/** The whole match moved by `m` metres along the pitch (a calibration wrong by that much, in the raw video frame). */
function shifted(d: AnalysisData, m: number): AnalysisData {
  for (const s of d.samples) {
    for (const o of s.objs) if (o[7]) o[7] = [o[7][0] + m, o[7][1]];
    if (s.ball?.[3]) s.ball[3] = [s.ball[3][0] + m, s.ball[3][1]];
  }
  return d;
}

function load(n: number) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"] };
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  markKeepers(raw, dump.second_half);
  return { dump, raw };
}

/**
 * The CSV matches say nothing about roles: the keeper is the player who stays deepest (as metrica_rules.ts). Marked
 * before degrading, as the video pipeline marks them: degrade.ts cuts the tracks, after which no keeper can be inferred.
 */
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
    const side = mean < 52.5 ? 1 : -1;
    list.sort((a, b) => side * (a.x - b.x));
    if (list[0]) keepers.add(list[0].id);
  }
  for (const s of d.samples) for (const o of s.objs) if (keepers.has(o[0])) o[1] = 1;
}

const f1 = (v: number | null | undefined) => (v == null ? "  –  " : v.toFixed(1).padStart(5));
const SIDES: TeamSide[] = ["home", "away"];
const SHOWN: Phase[] = ["in", "out"];

interface Err { half: number[]; minute: number[]; scarce: number; points: number }
const errors: Record<Metric, Err> = Object.fromEntries(METRICS.map((m) => [m, { half: [], minute: [], scarce: 0, points: 0 }])) as Record<Metric, Err>;
const times: number[] = [];
const coverage: number[] = [];

for (const n of matches) {
  const { dump, raw } = load(n);
  const started = performance.now();
  const clean = teamMetrics(prepareAnalysis(structuredClone(raw), dump.second_half), dump.team_map, { secondHalf: dump.second_half });
  times.push(performance.now() - started);
  const noisy: TeamMetrics[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    let noisyRaw = degrade(raw, seed * 101 + n, VIDEO_LIKE);
    if (view) noisyRaw = cropToView(noisyRaw, view);
    if (shift) noisyRaw = shifted(noisyRaw, shift);
    const d = prepareAnalysis(noisyRaw, dump.second_half);
    const t0 = performance.now();
    noisy.push(teamMetrics(d, dump.team_map, { secondHalf: dump.second_half }));
    times.push(performance.now() - t0);
  }
  console.log(`\nPartita ${n} (pulito / video, media di ${seeds} semi) · copertura pulito casa ${Math.round(clean.coverage.home * 100)}% ospiti ${Math.round(clean.coverage.away * 100)}%, video casa ${Math.round(noisy[0].coverage.home * 100)}% ospiti ${Math.round(noisy[0].coverage.away * 100)}%`);
  coverage.push(...noisy.flatMap((x) => [x.coverage.home, x.coverage.away]));
  console.log(`${"".padEnd(30)}${SIDES.flatMap((s) => SHOWN.map((p) => `${s === "home" ? "casa" : "ospiti"} ${p === "in" ? "FP" : "FNP"}`.padEnd(15))).join("")}`);
  clean.halves.forEach((h, hi) => {
    console.log(`  ${h.label}`);
    for (const metric of METRICS) {
      const cells = SIDES.flatMap((side) =>
        SHOWN.map((ph) => {
          const c = h.teams[side][ph].values[metric];
          const vals = noisy.map((x) => x.halves[hi].teams[side][ph].values[metric]).filter((v): v is number => v != null);
          const v = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
          if (c != null) for (const x of vals) errors[metric].half.push(Math.abs(x - c));
          return `${f1(c)} /${f1(v)}   `;
        }),
      );
      console.log(`    ${METRIC_INFO[metric].label.padEnd(28)}${cells.join("")}`);
    }
  });
  // Per-minute points: clean vs each degraded run.
  for (const x of noisy) {
    for (const side of SIDES) {
      for (const ph of PHASES) {
        for (const metric of METRICS) {
          const a = clean.series[side][ph][metric];
          const b = x.series[side][ph][metric];
          for (let i = 0; i < a.length; i++) {
            if (a[i].value == null || a[i].scarce) continue;
            errors[metric].points++;
            if (b[i].value == null || b[i].scarce) {
              errors[metric].scarce++;
              continue;
            }
            errors[metric].minute.push(Math.abs(b[i].value! - a[i].value!));
          }
        }
      }
    }
  }
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
const p90 = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(0.9 * (s.length - 1))] : NaN;
};
console.log(`\nErrore introdotto dal tracking «come da video» (${Object.entries(VIDEO_LIKE).map(([k, v]) => `${k}=${v}`).join(" ")}${view ? ` inquadratura=${view} m` : ""}${shift ? ` spostamento=${shift} m` : ""})`);
console.log(`${"".padEnd(30)}per tempo: media  90°pct   per minuto: media  90°pct   minuti persi (scarsi)`);
for (const metric of METRICS) {
  const e = errors[metric];
  console.log(
    `  ${METRIC_INFO[metric].label.padEnd(28)}${mean(e.half).toFixed(2).padStart(15)}${p90(e.half).toFixed(2).padStart(8)}${mean(e.minute).toFixed(2).padStart(19)}${p90(e.minute).toFixed(2).padStart(8)}${`${Math.round((100 * e.scarce) / Math.max(1, e.points))}%`.padStart(16)}`,
  );
}
console.log(`Copertura media sul video (campioni in gioco con ≥ 8 giocatori di movimento): ${Math.round(mean(coverage) * 100)}%`);
console.log(`Tempo per partita: mediana ${Math.round([...times].sort((a, b) => a - b)[times.length >> 1])} ms, massimo ${Math.round(Math.max(...times))} ms`);
