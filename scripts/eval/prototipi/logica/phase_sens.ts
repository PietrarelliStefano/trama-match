/** Sensitivity of the phase labels to a calibration shift and to degraded tracking; robust variants. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "/home/user/matchmind/app/src/api/types";
import { attackDirection, prepareAnalysis } from "/home/user/matchmind/app/src/ai/ai";
import { degrade, VIDEO_LIKE } from "/home/user/matchmind/scripts/eval/degrade";
import * as P from "./proposals_proto";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
const opt: Record<string, string> = {};
for (const kv of args.slice(1)) { const [k, v] = kv.split("="); opt[k] = v; }
const matches = (opt.partite ?? "2,3").split(",").map(Number);
const SHIFT = Number(opt.shift ?? 3);
const HYST = Number(opt.hyst ?? 2);
const MARGIN = Number(opt.margin ?? 3);
const LOW = 28, HIGH = 45, PRESS = 3, ZONE = 40;
const other = (s: TeamSide): TeamSide => (s === "home" ? "away" : "home");

function shifted(raw: AnalysisData, dx: number): AnalysisData {
  return { ...raw, samples: raw.samples.map((s) => ({ ...s, objs: s.objs.map((o) => [o[0], o[1], o[2], o[3], o[4], o[5], o[6], o[7] ? [o[7][0] + dx, o[7][1]] : null] as any), ball: s.ball ? [s.ball[0], s.ball[1], s.ball[2], s.ball[3] ? [s.ball[3][0] + dx, s.ball[3][1]] : null] as any : null })) };
}
function keepers(raw: AnalysisData, second: number): void {
  if (raw.samples.some((s) => s.objs.some((o) => o[1] === 1))) return;
  const sum = new Map<number, { team: number; x: number; n: number }>();
  for (const s of raw.samples) { if (s.t >= second) break; for (const o of s.objs) { if (!o[7]) continue; const a = sum.get(o[0]) ?? { team: o[2], x: 0, n: 0 }; a.x += o[7][0]; a.n++; sum.set(o[0], a); } }
  const ks = new Set<number>();
  for (const team of [0, 1]) { const list = [...sum].filter(([, a]) => a.team === team && a.n > 1000).map(([id, a]) => ({ id, x: a.x / a.n })); const mean = list.reduce((s, a) => s + a.x, 0) / list.length; const side = mean < 52.5 ? 1 : -1; list.sort((a, b) => side * (a.x - b.x)); if (list[0]) ks.add(list[0].id); }
  for (const s of raw.samples) for (const o of s.objs) if (ks.has(o[0])) o[1] = 1;
}

interface Run { owner: TeamSide; start: number; end: number; att: string; def: string; line: number | null; high: number; rel: number | null }
type Variant = "abs" | "hyst" | "quant" | "pressRel";
function runsOf(data: AnalysisData, map: AnalysisInfo["team_map"]): Run[] {
  const ctx = { data, map, videoId: "v", names: { home: "H", away: "A" } };
  const dirs = { home: attackDirection(data, map, "home"), away: attackDirection(data, map, "away") };
  const all = P.propose(ctx).filter((e: TagEvent) => e.moment === "possesso" && e.attack_phase !== "gioco_diretto").sort((a: TagEvent, b: TagEvent) => a.start - b.start);
  return all.map((e: TagEvent) => {
    const them = other(e.owner);
    const line = P.blockLine(ctx, them, e.start, e.end, dirs[them]);
    const high = P.playersHigh(ctx, them, e.start, e.end, dirs[e.owner], ZONE);
    // relative press: defenders beyond (closer to the attackers' goal than) the attackers' own back line + 12 m
    const own = P.blockLine(ctx, e.owner, e.start, e.end, dirs[e.owner]);
    const rel = own !== null ? P.playersHigh(ctx, them, e.start, e.end, dirs[e.owner], own + 12) : null;
    return { owner: e.owner, start: e.start, end: e.end, att: e.attack_phase, def: e.defense_phase, line, high, rel };
  });
}
function relabel(runs: Run[], v: Variant, q?: Record<TeamSide, [number, number]>): string[] {
  const prev: Partial<Record<TeamSide, number>> = {}; // height class of the defending team: 0 low, 1 mid, 2 high
  return runs.map((r) => {
    if (r.line === null) return r.def;
    const them = other(r.owner);
    let lo = LOW, hi = HIGH;
    if (v === "quant" && q) [lo, hi] = q[them];
    let cls = r.line >= hi ? 2 : r.line >= lo ? 1 : 0;
    if (v === "hyst") {
      const p = prev[them];
      if (p !== undefined && p !== cls) {
        const edge = Math.max(p, cls) === 2 ? hi : lo;
        if (Math.abs(p - cls) === 1 && Math.abs(r.line - edge) < HYST) cls = p;
      }
      prev[them] = cls;
    }
    const pressing = v === "pressRel" ? (r.rel ?? r.high) >= PRESS : r.high >= PRESS;
    return cls === 2 ? (pressing ? "pressing_alto" : "blocco_medio") : cls === 1 ? "blocco_medio" : "blocco_basso";
  });
}
function quantiles(runs: Run[]): Record<TeamSide, [number, number]> {
  const out = {} as Record<TeamSide, [number, number]>;
  for (const side of ["home", "away"] as const) {
    const v: number[] = [];
    for (const r of runs) if (other(r.owner) === side && r.line !== null) for (let k = 0; k < Math.round(r.end - r.start); k++) v.push(r.line);
    v.sort((a, b) => a - b);
    out[side] = v.length ? [v[Math.floor(v.length * 0.25)], v[Math.floor(v.length * 0.75)]] : [LOW, HIGH];
  }
  return out;
}
const perSecond = (runs: Run[], labels: string[], n: number) => {
  const out: ({ owner: TeamSide; att: string; def: string; line: number | null } | null)[] = new Array(n).fill(null);
  runs.forEach((r, i) => { for (let s = Math.ceil(r.start); s < r.end && s < n; s++) out[s] = { owner: r.owner, att: r.att, def: labels[i], line: r.line }; });
  return out;
};

const acc: Record<string, { both: number; def: number; att: number; base: number; owner: number; near: number; nearFlip: number; farFlip: number; far: number; conf: Record<string, number> }> = {};
const dist: Record<string, Record<string, number>> = {};
for (const n of matches) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  keepers(raw, dump.second_half);
  const N = Math.ceil(raw.samples[raw.samples.length - 1].t) + 2;
  const prep = (d: AnalysisData) => prepareAnalysis(structuredClone(d), dump.second_half);
  const base = runsOf(prep(raw), dump.team_map);
  const perturbed: [string, AnalysisData][] = [
    [`calibrazione +${SHIFT} m`, shifted(raw, SHIFT)], [`calibrazione −${SHIFT} m`, shifted(raw, -SHIFT)],
    ...[1, 2, 3].map((s): [string, AnalysisData] => ["come da video", degrade(raw, s * 101 + n, { ...VIDEO_LIKE })]),
    ...[1, 2].map((s): [string, AnalysisData] => [`come da video + calibrazione ${s === 1 ? "+" : "−"}${SHIFT} m`, shifted(degrade(raw, s * 101 + n, { ...VIDEO_LIKE }), s === 1 ? SHIFT : -SHIFT)]),
  ];
  for (const v of ["abs", "hyst", "quant", "pressRel"] as Variant[]) {
    const bl = relabel(base, v, quantiles(base));
    const A = perSecond(base, bl, N);
    for (const l of bl) (dist[v] ??= {})[l] = ((dist[v] ??= {})[l] ?? 0) + 1;
    for (const [name, d] of perturbed) {
      const runs = runsOf(prep(d), dump.team_map);
      const B = perSecond(runs, relabel(runs, v, quantiles(runs)), N);
      const r = (acc[`${name} · ${v}`] ??= { both: 0, def: 0, att: 0, base: 0, owner: 0, near: 0, nearFlip: 0, farFlip: 0, far: 0, conf: {} });
      for (let s = 0; s < N; s++) {
        const a = A[s], b = B[s];
        if (!a) continue;
        r.base++;
        if (!b) continue;
        if (a.owner !== b.owner) { r.owner++; continue; }
        r.both++;
        if (a.att !== b.att) r.att++;
        const isNear = a.line !== null && (Math.abs(a.line - LOW) < MARGIN || Math.abs(a.line - HIGH) < MARGIN);
        if (isNear) r.near++; else r.far++;
        if (a.def !== b.def) {
          r.def++;
          if (isNear) r.nearFlip++; else r.farFlip++;
          const key = [a.def, b.def].sort().join(" ↔ ");
          r.conf[key] = (r.conf[key] ?? 0) + 1;
        }
      }
    }
  }
}
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "–");
console.log(`Partite ${matches.join("+")} · secondi di proposte «possesso» sui dati puliti confrontati con gli stessi secondi dopo la perturbazione (stessa squadra in possesso)`);
for (const [k, r] of Object.entries(acc)) {
  console.log(`${k.padEnd(52)} blocco cambiato ${pct(r.def, r.both).padStart(6)} · zona palla cambiata ${pct(r.att, r.both).padStart(6)} · senza proposta ${pct(r.base - r.both - r.owner, r.base).padStart(6)} · altra squadra ${pct(r.owner, r.base).padStart(5)} · entro ${MARGIN} m da una soglia: ${pct(r.near, r.both)} dei secondi, cambia ${pct(r.nearFlip, r.near)}; lontano: cambia ${pct(r.farFlip, r.far)} · ${Object.entries(r.conf).map(([c, v]) => `${c} ${pct(v, r.def)}`).join(", ")}`);
}
for (const [v, d] of Object.entries(dist)) console.log(`distribuzione (pulito) ${v}: ${Object.entries(d).map(([k, x]) => `${k} ${x}`).join(" · ")}`);
process.exit(0);
