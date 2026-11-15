/**
 * Team possession (proposals.possessions) against Metrica's events: who has the ball over time, at each pass, and
 * at each change of possession; with the tracking as it is and made to look like a video (degrade.ts).
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && npx vite-node ../scripts/eval/poss_eval.ts -- /tmp/metrica [partite=1,2,3] [modo=pulito,video] [semi=3] [v=1] [diag=1] [regola=valore ...]
 *
 * - v=1: where the time is wrong, by cause (within 3 s of a real change, after an aerial duel, ball not seen…);
 * - diag=1: the recoveries missed and the false ones, by cause;
 * - regola=valore: rules by the names of app/src/ai/rules.ts (the stoppages decide where a possession may run).
 * The truth: the team of Metrica's last on-ball event, undefined while the ball is loose (after a lost ball, a
 * ball out, a shot) or not in play. A recovery is right within ±3 s of a RECOVERY of the same team, one to one.
 * Match 1 is for tuning, 2 and 3 for checking (printed together as VERIFICA).
 *
 * To compare with another version of proposals.ts (e.g. a new possession model), name it in PROPOSALS as in
 * metrica_rules.ts: both are printed.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TeamSide } from "../../app/src/api/types";
import { prepareAnalysis, sideOf } from "../../app/src/ai/ai";
import * as current from "../../app/src/ai/proposals";
import { mergeRules } from "../../app/src/ai/rules";
import { degrade, VIDEO_LIKE } from "./degrade";

const other = (process.env.PROPOSALS ? await import(/* @vite-ignore */ process.env.PROPOSALS) : null) as typeof current | null;
const versions: [string, typeof current][] = other ? [["attuale", current], ["PROPOSALS", other]] : [["attuale", current]];

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/poss_eval.ts -- <cartella di metrica_matches.py> [partite=1,2,3] [modo=pulito,video] [semi=3] [v=1] [diag=1] [regola=valore ...]");
  process.exit(1);
}
const opt: Record<string, string> = {};
const given: Record<string, number> = {};
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  if (["partite", "modo", "semi", "v", "diag", "q"].includes(k)) opt[k] = v;
  else given[k] = Number(v);
}
const rules = mergeRules(given);
const matches = (opt.partite ?? "1,2,3").split(",").map(Number);
const modes = (opt.modo ?? "pulito,video").split(",");
const seeds = Number(opt.semi ?? 3);

interface Ev { t: number; end: number; team: TeamSide; type: string; sub: string }
const ONBALL = new Set(["PASS", "RECOVERY", "SET PIECE", "SHOT", "BALL LOST", "BALL OUT", "CARRY"]);
const LOOSE = new Set(["BALL LOST", "BALL OUT", "SHOT"]);

function load(n: number) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"]; events: Ev[] };
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  return { dump, raw };
}

interface Truth {
  /** per clean sample: 1 home, 2 away, 0 undefined (dead, loose) */
  owner: Uint8Array;
  /** seconds since the last true change of team, per sample */
  sinceChange: Float32Array;
  sinceAerial: Float32Array;
  flight: Uint8Array;
  contested: Uint8Array;
  turnovers: { t: number; side: TeamSide; sustained: boolean }[];
  passes: { t: number; side: TeamSide }[];
}

function truthOf(dump: { events: Ev[]; team_map: AnalysisInfo["team_map"] }, clean: AnalysisData): Truth {
  const S = clean.samples;
  const n = S.length;
  const on = dump.events.filter((e) => ONBALL.has(e.type)).sort((a, b) => a.t - b.t);
  const owner = new Uint8Array(n);
  const sinceChange = new Float32Array(n).fill(99);
  const sinceAerial = new Float32Array(n).fill(99);
  const flight = new Uint8Array(n);
  const contested = new Uint8Array(n);
  const code = (s: TeamSide) => (s === "home" ? 1 : 2);
  let k = -1;
  let lastChange = -Infinity;
  let prevTeam: TeamSide | null = null;
  const turnovers: Truth["turnovers"] = [];
  const aerial = dump.events.filter((e) => e.type === "CHALLENGE" && e.sub.includes("AERIAL")).map((e) => e.t);
  let ai = 0;
  let lastAerial = -Infinity;
  const hasBall = (i: number) => !!S[i].ball?.[3];
  for (let i = 0; i < n; i++) {
    const t = S[i].t;
    while (k + 1 < on.length && on[k + 1].t <= t) {
      k++;
      const e = on[k];
      if (prevTeam && e.team !== prevTeam) {
        lastChange = e.t;
        if (e.type === "RECOVERY") turnovers.push({ t: e.t, side: e.team, sustained: false });
      }
      prevTeam = e.team;
    }
    while (ai < aerial.length && aerial[ai] <= t) lastAerial = aerial[ai++];
    sinceChange[i] = Math.min(99, t - lastChange);
    sinceAerial[i] = Math.min(99, t - lastAerial);
    if (!hasBall(i) || k < 0) continue;
    const e = on[k];
    const next = on[k + 1];
    if (LOOSE.has(e.type)) continue;
    if (next && next.team !== e.team && t > e.end) continue;
    owner[i] = code(e.team);
    const b = S[i].ball![3]!;
    const pb = i > 0 && S[i - 1].ball?.[3] && S[i].t - S[i - 1].t < 0.5 ? S[i - 1].ball![3]! : null;
    if (pb && Math.hypot(b[0] - pb[0], b[1] - pb[1]) / (S[i].t - S[i - 1].t) > 12) flight[i] = 1;
    let dH = Infinity, dA = Infinity;
    for (const o of S[i].objs) {
      if (!o[7]) continue;
      const side = sideOf(o, dump.team_map);
      const d = Math.hypot(o[7][0] - b[0], o[7][1] - b[1]);
      if (side === "home") dH = Math.min(dH, d);
      else if (side === "away") dA = Math.min(dA, d);
    }
    if (dH < 2 && dA < 2) contested[i] = 1;
  }
  // sustained turnovers: the team keeps it for 3 s or more (no change back within 3 s)
  for (let j = 0; j < turnovers.length; j++) {
    const tv = turnovers[j];
    const back = on.find((e) => e.t > tv.t && e.team !== tv.side && ["RECOVERY", "PASS", "SET PIECE"].includes(e.type));
    // ...and the other team really had it before: its last on-ball spell lasted 3 s or more
    let k0 = on.findIndex((e) => e.t === tv.t && e.type === "RECOVERY" && e.team === tv.side);
    let first = tv.t;
    for (let q = k0 - 1; q >= 0 && on[q].team !== tv.side; q--) first = on[q].t;
    tv.sustained = (!back || back.t - tv.t >= 3) && tv.t - first >= 3;
  }
  const passes = dump.events.filter((e) => e.type === "PASS").map((e) => ({ t: e.t, side: e.team }));
  return { owner, sinceChange, sinceAerial, flight, contested, turnovers, passes };
}

interface Res {
  defined: number; claimed: number; correct: number;
  causes: Record<string, [number, number]>; // [not claimed, wrong]
  passN: number; passOk: number; passNull: number;
  tv: number; tvS: number; found: number; right: number; caught: number; caughtS: number;
  nPoss: number; n: number;
}
const zero = (): Res => ({ defined: 0, claimed: 0, correct: 0, causes: {}, passN: 0, passOk: 0, passNull: 0, tv: 0, tvS: 0, found: 0, right: 0, caught: 0, caughtS: 0, nPoss: 0, n: 0 });

function evaluate(P: typeof current, data: AnalysisData, clean: AnalysisData, map: AnalysisInfo["team_map"], T: Truth): Res {
  const list = P.possessions({ data, map, videoId: "v", names: { home: "H", away: "A" }, rules });
  const r = zero();
  r.n = 1;
  r.nPoss = list.length;
  const S = clean.samples;
  let k = 0;
  const at = (t: number): TeamSide | null => {
    while (k < list.length && list[k].end < t) k++;
    const p = list[k];
    return p && t >= p.start ? p.side : null;
  };
  for (let i = 0; i < S.length; i++) {
    if (!T.owner[i]) continue;
    r.defined++;
    const m = at(S[i].t);
    const truth: TeamSide = T.owner[i] === 1 ? "home" : "away";
    if (m) r.claimed++;
    if (m === truth) { r.correct++; continue; }
    const seenHere = !!data.samples[i]?.ball?.[3];
    const cause = T.sinceChange[i] < 3 ? "entro 3 s da un cambio vero (ritardo)" : T.sinceAerial[i] < 3 ? "dopo un duello aereo" : !seenHere ? "palla non vista" : T.flight[i] ? "palla in volo" : T.contested[i] ? "palla contesa (<2 m entrambe)" : "altro";
    const c = (r.causes[cause] ??= [0, 0]);
    c[m ? 1 : 0]++;
  }
  k = 0;
  for (const p of T.passes) {
    r.passN++;
    const m = at(p.t);
    if (m === p.side) r.passOk++;
    else if (!m) r.passNull++;
  }
  // turnovers: model = possessions won; one-to-one within ±3 s, same side
  const won = list.filter((p) => p.won);
  r.found = won.length;
  r.tv = T.turnovers.length;
  r.tvS = T.turnovers.filter((t) => t.sustained).length;
  const used = new Set<number>();
  for (const w of won) {
    let best = -1;
    for (let j = 0; j < T.turnovers.length; j++) {
      const tv = T.turnovers[j];
      if (used.has(j) || tv.side !== w.side || Math.abs(tv.t - w.start) > 3) continue;
      if (best < 0 || Math.abs(tv.t - w.start) < Math.abs(T.turnovers[best].t - w.start)) best = j;
    }
    if (best >= 0) {
      used.add(best);
      r.right++;
      r.caught++;
      if (T.turnovers[best].sustained) r.caughtS++;
    }
  }
  if (opt.diag === "1") {
    const stops = P.stoppages(data, rules);
    const sideAt = (t: number): TeamSide | null => { const p = list.find((q) => t >= q.start && t <= q.end); return p ? p.side : null; };
    T.turnovers.forEach((tv, j) => {
      if (!tv.sustained || used.has(j)) return;
      let cause: string;
      const near = list.filter((p) => p.side === tv.side && Math.abs(p.start - tv.t) <= 3);
      const late = list.find((p) => p.side === tv.side && p.start - tv.t > 3 && p.start - tv.t <= 8);
      const stopped = stops.some(([a, b]) => tv.t >= a - 1 && tv.t <= b + 1);
      const before = sideAt(tv.t - 1.5);
      if (near.length && near.some((p) => !p.won)) cause = stopped ? "cambio visto, ma dopo un gioco fermo proposto" : "cambio visto ma non contato come recupero (palla non vista / inizio tratto)";
      else if (near.length) cause = "recupero gia' abbinato a un altro vicino";
      else if (stopped) cause = stops.some(([a, b]) => tv.t >= a + 2 && tv.t <= b - 2) ? "dentro un gioco fermo proposto (oltre 2 s dai bordi)" : "al bordo di un gioco fermo proposto (entro 2 s)";
      else if (before === tv.side && sideAt(tv.t + 1.5) === tv.side) cause = "la perdita prima non e' stata vista (stessa squadra per il modello)";
      else if (late) cause = "visto con ritardo > 3 s";
      else cause = "possesso mai assegnato alla squadra (breve, filtrato o senza 2 tocchi)";
      const c = (r.causes["TV " + cause] ??= [0, 0]);
      c[0]++;
    });
    for (const w of won) {
      const ok = T.turnovers.some((tv) => tv.side === w.side && Math.abs(tv.t - w.start) <= 3);
      if (ok) continue;
      const anyChange = T.turnovers.some((tv) => Math.abs(tv.t - w.start) <= 3);
      const truthIdx = clean.samples.findIndex((s) => s.t >= w.start);
      const dead = !clean.samples[truthIdx]?.ball?.[3] || !clean.samples[Math.max(0, truthIdx - 10)]?.ball?.[3];
      const cause = dead ? "FP a cavallo di un gioco fermo vero" : anyChange ? "FP: recupero vero ma dell'altra squadra (lato sbagliato)" : T.owner[truthIdx] && (T.owner[truthIdx] === 1 ? "home" : "away") === w.side ? "FP: la squadra aveva gia' la palla (perdita inventata prima)" : "FP: nessun cambio vero (palla dell'altra squadra o contesa)";
      const c = (r.causes["TV " + cause] ??= [0, 0]);
      c[1]++;
    }
  }
  return r;
}

function add(a: Res, b: Res): Res {
  for (const key of Object.keys(a) as (keyof Res)[]) if (key !== "causes") (a[key] as number) += b[key] as number;
  for (const [c, v] of Object.entries(b.causes)) {
    const x = (a.causes[c] ??= [0, 0]);
    x[0] += v[0];
    x[1] += v[1];
  }
  return a;
}
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "–");

function print(title: string, r: Res, verbose: boolean): void {
  console.log(`${title.padEnd(44)} tempo giusto ${pct(r.correct, r.defined)} (dichiarato ${pct(r.claimed, r.defined)}, giusto sul dichiarato ${pct(r.correct, r.claimed)}) · ai passaggi ${pct(r.passOk, r.passN)} (nessuno ${pct(r.passNull, r.passN)}) · ` +
    `recuperi: proposti ${(r.found / r.n).toFixed(0)}, precisione ${pct(r.right, r.found)}, richiamo ${pct(r.caught, r.tv)} (tenuti ≥3 s ${pct(r.caughtS, r.tvS)}) · possessi ${(r.nPoss / r.n).toFixed(0)}`);
  for (const [c, v] of Object.entries(r.causes).filter(([c]) => c.startsWith("TV "))) console.log(`      ${c.padEnd(84)} mancati ${(v[0] / r.n).toFixed(1).padStart(6)}  falsi ${(v[1] / r.n).toFixed(1).padStart(6)}`);
  if (!verbose) return;
  const wrong = r.defined - r.correct;
  for (const [c, v] of Object.entries(r.causes).filter(([c]) => !c.startsWith("TV ")).sort((a, b) => b[1][0] + b[1][1] - a[1][0] - a[1][1])) {
    console.log(`      ${c.padEnd(40)} ${pct(v[0] + v[1], wrong).padStart(6)} degli errori (non dichiarato ${pct(v[0], wrong)}, squadra sbagliata ${pct(v[1], wrong)}) = ${(((v[0] + v[1]) * 0.2) / r.n / 60).toFixed(1)} min`);
  }
}

const sums: Record<string, Res> = {};
for (const nmatch of matches) {
  const { dump, raw } = load(nmatch);
  const clean = prepareAnalysis(structuredClone(raw), dump.second_half);
  const T = truthOf(dump, clean);
  for (const mode of modes) {
    const datas = mode === "pulito" ? [clean] : Array.from({ length: seeds }, (_, s) => prepareAnalysis(degrade(raw, (s + 1) * 101 + nmatch, { ...VIDEO_LIKE }), dump.second_half));
    for (const [v, P] of versions) {
      let res = zero();
      for (const d of datas) res = add(res, evaluate(P, d, clean, dump.team_map, T));
      if (opt.q !== "1") print(`Metrica ${nmatch} · ${mode} · ${v}`, res, opt.v === "1");
      if (nmatch !== 1) sums[`${mode} · ${v}`] = add(sums[`${mode} · ${v}`] ?? zero(), res);
    }
  }
}
for (const [k, r] of Object.entries(sums)) print(`VERIFICA (2+3) · ${k}`, r, opt.v === "1");
process.exit(0);
