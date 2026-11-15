/**
 * The team report's computations (app/src/report) on open data: the Metrica sample matches (tracking + events).
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica          (three matches: <dir>/metricaN/)
 *   cd app && npx vite-node ../scripts/eval/report.ts -- <dir> [cross] [forme] [moduli] [memoria-insieme | memoria-una] [v]
 *   (memory: node --expose-gc $(npm root)/.bin/vite-node … so that the heap is read after a collection)
 *
 * - cross: where zones.crossOf says a cross arrives against the end of the event (median error, same cell of the
 *   map, arrivals at the crosser's own spot), on the clean tracking and on the tracking made to look like a video;
 * - forme: formations.slotStability on the first half (the same eleven): for every place of the mean shape the
 *   share of samples held by its most frequent real player (purity), before and after naming only the stable ones;
 * - moduli: the formation read per match, team and phase, clean and with jitter / video-like data (does it change?);
 * - memoria-insieme / memoria-una (one per run, with NODE_OPTIONS=--expose-gc): heap with all the matches loaded
 *   together against one at a time (compute.matchPart → mergeParts), as the report worker does.
 * Without a part: cross, forme, moduli.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TeamSide } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { computeReport, matchPart, mergeParts, type LoadedMatch } from "../../app/src/report/compute";
import { anonymousSheet, matchShapes, slotStability } from "../../app/src/report/formations";
import { BOX_GRID, crossOf, frame, grid, video } from "../../app/src/report/zones";
import { degrade, VIDEO_LIKE, type Degrade } from "./degrade";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/report.ts -- <cartella di metrica_matches.py> [cross] [forme] [moduli] [memoria-insieme | memoria-una] [v]");
  process.exit(1);
}
const parts = args.slice(1).filter((a) => a !== "v");
const want = (p: string) => !parts.length || parts.includes(p);
const verbose = args.includes("v");
const mem = () => Math.round(process.memoryUsage().heapUsed / 1e6);
const gc = () => (globalThis as { gc?: () => void }).gc?.();

interface Ev { t: number; end: number; team: TeamSide; type: string; sub: string; x: number | null; y: number | null; end_x: number | null; end_y: number | null }
interface Dump { second_half: number; team_map: AnalysisInfo["team_map"]; events: Ev[] }

function read(n: number): { dump: Dump; raw: AnalysisData } {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8")) as Dump;
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  return { dump, raw };
}

/** Metrica has no keeper mark: the deepest player of each team in the first half is marked (as the pre-analysis does). */
function markKeepers(raw: AnalysisData, second: number): void {
  if (raw.samples.some((s) => s.objs.some((o) => o[1] === 1))) return;
  const sum = new Map<number, { team: number; x: number; n: number }>();
  for (const s of raw.samples) {
    if (s.t >= second) break;
    for (const o of s.objs) {
      if (!o[7]) continue;
      const a = sum.get(o[0]) ?? { team: o[2], x: 0, n: 0 };
      a.x += o[7][0];
      a.n++;
      sum.set(o[0], a);
    }
  }
  const ks = new Set<number>();
  for (const team of [0, 1]) {
    const list = [...sum].filter(([, a]) => a.team === team && a.n > 1000).map(([id, a]) => ({ id, x: a.x / a.n }));
    const mean = list.reduce((s, a) => s + a.x, 0) / list.length;
    list.sort((a, b) => (mean < 52.5 ? 1 : -1) * (a.x - b.x));
    if (list[0]) ks.add(list[0].id);
  }
  for (const s of raw.samples) for (const o of s.objs) if (ks.has(o[0])) o[1] = 1;
}

const MATCHES = [1, 2, 3];
/** Positions off by about a metre, nothing else. */
const JITTER: Degrade = { ...VIDEO_LIKE, airLost: 0, fastLost: 0, airSample: 0, dropStart: 0, falseBall: 0, unseen: 0, driftM: 0, jitterM: 1, ballJitterM: 0, jump: 0, newTrack: 0, deadBall: false };
const cell = (p: { x: number; y: number }, g: { xs: number[]; ys: number[] }) => {
  const G = grid([p], g);
  for (let r = 0; r < G.counts.length; r++) for (let c = 0; c < G.counts[r].length; c++) if (G.counts[r][c]) return `${r}:${c}`;
  return "fuori";
};
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");
const med = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : NaN);

function prepared(raw: AnalysisData, dump: Dump, mode: string, seed: number): AnalysisData {
  return mode === "pulito" ? prepareAnalysis(structuredClone(raw), dump.second_half) : prepareAnalysis(degrade(raw, seed, { ...VIDEO_LIKE }), dump.second_half);
}

// ---------------------------------------------------------------------------
if (want("cross")) {
  for (const mode of ["pulito", "video"]) {
    const err: number[] = [];
    let same = 0, n = 0, atStart = 0, none = 0, all = 0;
    for (const m of MATCHES) {
      const { dump, raw } = read(m);
      const data = prepared(raw, dump, mode, 101 + m);
      const v = video({ videoId: `metrica${m}`, data, map: dump.team_map });
      const turn = (e: Ev, x: number | null, w: number) => (x === null ? null : e.t >= dump.second_half ? w - x : x);
      for (const e of dump.events.filter((x) => x.sub.includes("CROSS") && x.x !== null && x.end_x !== null && ["PASS", "BALL LOST", "BALL OUT"].includes(x.type))) {
        const truth = frame({ x: turn(e, e.end_x, 105)!, y: turn(e, e.end_y, 68)! }, v.dir[e.team]);
        all++;
        const c = crossOf(v, e.t, e.team);
        if (!c?.to) {
          none++;
          continue;
        }
        n++;
        const d = Math.hypot(c.to.x - truth.x, c.to.y - truth.y);
        err.push(d);
        if (cell(c.to, BOX_GRID) === cell(truth, BOX_GRID)) same++;
        if (Math.hypot(c.to.x - c.from.x, c.to.y - c.from.y) < 6) atStart++;
        if (verbose && d > 8) console.log(`   partita ${m} ${e.t.toFixed(1)} s ${e.team} ${e.type}/${e.sub}: letto ${c.to.x.toFixed(0)},${c.to.y.toFixed(0)} vero ${truth.x.toFixed(0)},${truth.y.toFixed(0)} (${d.toFixed(0)} m)`);
      }
    }
    err.sort((a, b) => a - b);
    console.log(`[${mode}] arrivo dei cross (${all} cross veri, ${none} senza arrivo letto): errore mediano ${med(err).toFixed(1)} m, 75° pct ${err[Math.floor(err.length * 0.75)]?.toFixed(1)} m · stessa cella ${pct(same, n)} · «arrivo» a meno di 6 m dalla partenza ${pct(atStart, n)}`);
  }
}

// ---------------------------------------------------------------------------
if (want("forme")) {
  console.log(`\nPosti delle posizioni medie, 1° tempo (stessi undici): purezza = quota dei campioni in cui il posto è del giocatore vero che lo occupa più spesso (solo sui dati puliti: le identità sono note)`);
  const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
  for (const mode of ["pulito", "video"]) {
    const allPur: number[] = [];
    const namedPur: number[] = [];
    let slots = 0, named = 0;
    for (const m of MATCHES) {
      const { dump, raw } = read(m);
      markKeepers(raw, dump.second_half);
      const data = prepared(raw, dump, mode, 101 + m);
      for (const side of ["home", "away"] as TeamSide[]) {
        for (const phase of [1, -1] as const) {
          const st = slotStability({ videoId: "v", data, map: dump.team_map }, side, phase, [0, dump.second_half]);
          if (!st) continue;
          slots += st.length;
          if (process.env.DUMP) st.forEach((x, j) => console.log(`D ${mode} ${m}${side}${phase}:${j} ${x.purity.toFixed(3)} ${x.stability.toFixed(3)}`));
          for (const s of st) {
            allPur.push(s.purity);
            if (s.stable) {
              named++;
              namedPur.push(s.purity);
            }
          }
          if (verbose) console.log(`   [${mode}] partita ${m} ${side} ${phase === 1 ? "FP " : "FNP"}: ${st.map((s) => `${Math.round(s.purity * 100)}/${Math.round(s.stability * 100)}${s.stable ? "*" : ""}`).join(" ")}  (purezza/stabilità, * = col nome)`);
        }
      }
    }
    if (mode === "pulito") {
      console.log(`   [pulito] prima (tutti i ${slots} posti col nome): purezza media ${(100 * mean(allPur)).toFixed(0)}%, minima ${(100 * Math.min(...allPur)).toFixed(0)}%`);
      console.log(`   [pulito] dopo (nome su ${named} posti di ${slots}): purezza media ${(100 * mean(namedPur)).toFixed(0)}%, minima ${namedPur.length ? (100 * Math.min(...namedPur)).toFixed(0) : "–"}%`);
    } else console.log(`   [video] tracce spezzate (identità non note, purezza non misurabile): nome su ${named} posti di ${slots}`);
  }
}

// ---------------------------------------------------------------------------
if (want("moduli")) {
  console.log("\nModulo letto (foglio anonimo) FP / FNP: pulito · con ±1 m di rumore (3 semi) · come da video (3 semi)");
  let stable = 0, total = 0;
  for (const m of MATCHES) {
    const { dump, raw } = read(m);
    for (const marked of [true, false]) {
      const base = structuredClone(raw);
      if (marked) markKeepers(base, dump.second_half);
      const shapes = (data: AnalysisData, side: TeamSide) => {
        const sh = matchShapes(anonymousSheet(side), [{ videoId: "v", data, map: dump.team_map }], [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: dump.second_half }]);
        const st = sh.stretches[0];
        return `${st.fp?.formation ?? "–"} / ${st.fnp?.formation ?? "–"}`;
      };
      for (const side of ["home", "away"] as TeamSide[]) {
        const clean = shapes(prepareAnalysis(structuredClone(base), dump.second_half), side);
        const jitter = [1, 2, 3].map((seed) => shapes(prepareAnalysis(degrade(base, seed, JITTER), dump.second_half), side));
        const vid = [1, 2, 3].map((seed) => shapes(prepareAnalysis(degrade(base, seed * 101 + m, { ...VIDEO_LIKE }), dump.second_half), side));
        for (const x of [...jitter, ...vid]) {
          total++;
          if (x === clean) stable++;
        }
        console.log(`   partita ${m} ${side.padEnd(4)} ${marked ? "portiere segnato" : "portiere ignoto "}: ${clean} · ${jitter.join(" | ")} · ${vid.join(" | ")}`);
      }
    }
  }
  console.log(`   uguale al pulito in ${stable} letture su ${total}`);
}

// ---------------------------------------------------------------------------
// Each way in its own process (memoria-insieme, memoria-una): what one leaves behind would count for the other.
if (parts.includes("memoria-insieme") || parts.includes("memoria-una")) {
  const load = (n: number): LoadedMatch => {
    const { dump, raw } = read(n);
    return { id: `m${n}`, side: "home", events: [], analyses: [{ videoId: "v", data: prepareAnalysis(raw, dump.second_half), map: dump.team_map, secondHalf: dump.second_half }], videos: [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: dump.second_half }], sheet: null };
  };
  gc();
  const m0 = mem();
  const t0 = Date.now();
  if (parts.includes("memoria-insieme")) {
    const all = MATCHES.map(load);
    gc();
    const held = mem() - m0;
    const out = computeReport(all);
    const after = mem() - m0;
    gc();
    console.log(`\nmemoria, tutte insieme: ${held} MB con le ${all.length} analisi pronte, ${after} MB a calcolo finito, ${mem() - m0} MB dopo la pulizia con le analisi ancora in mano (${Date.now() - t0} ms) · cross ${out.zones.team.crosses.items.length}`);
  } else {
    let peak = 0;
    const done = [];
    for (const n of MATCHES) {
      let m: LoadedMatch | null = load(n);
      gc();
      peak = Math.max(peak, mem() - m0);
      done.push(matchPart(m));
      m = null;
      gc();
      console.log(`   dopo la partita ${n}: ${mem() - m0} MB tenuti (solo i risultati)`);
    }
    const out = mergeParts(done);
    console.log(`memoria, una alla volta: al massimo ${peak} MB con un'analisi pronta, ${mem() - m0} MB alla fine (${Date.now() - t0} ms) · cross ${out.zones.team.crosses.items.length}`);
  }
}
process.exit(0);
