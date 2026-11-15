/**
 * Why shots, crosses, entries into the box and stoppages are missed or wrongly proposed (app/src/ai/proposals.ts),
 * on the open Metrica matches: every miss and every false proposal gets a cause, read from Metrica's events and
 * from the ball as the rules saw it. It says where the next gain is: upstream (ball not seen) or in the rules.
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
 *   cd app && npx vite-node ../scripts/eval/events_diag.ts -- /tmp/metrica [partite=2,3] [modo=pulito,video] [semi=3] [regola=valore ...]
 *
 * - modo: "pulito" = the tracking as Metrica gives it, "video" = made to look like a video (degrade.ts), the
 *   numbers averaged over `semi` degradations;
 * - regola=valore: rules by the names of app/src/ai/rules.ts (e.g. shotHolderS=0 to see the false shots it removes).
 * [a monte] = nothing the rules can do with that ball; [logica] = the ball was there, a rule said no.
 * For the counts (precision, recall) use metrica_rules.ts: here a proposal is right within ±3 s, many to many.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import * as P from "../../app/src/ai/proposals";
import { mergeRules } from "../../app/src/ai/rules";
import { degrade, nullRuns, VIDEO_LIKE } from "./degrade";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = args[0];
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/events_diag.ts -- <cartella di metrica_matches.py> [partite=2,3] [modo=pulito,video] [semi=3] [regola=valore ...]");
  process.exit(1);
}
const opt: Record<string, string> = {};
const given: Record<string, number> = {};
for (const kv of args.slice(1)) {
  const [k, v] = kv.split("=");
  if (["partite", "modo", "semi"].includes(k)) opt[k] = v;
  else given[k] = Number(v);
}
const rules = mergeRules(given);
const matches = (opt.partite ?? "2,3").split(",").map(Number);
const modes = (opt.modo ?? "pulito,video").split(",");
const seeds = Number(opt.semi ?? 3);

interface Ev { t: number; end: number; team: TeamSide; type: string; sub: string; x: number | null; y: number | null; end_x: number | null; end_y: number | null }
const MID_Y = 34, BOX_HALF = 20.16, BOX_DEPTH = 16.5;
const tally: Record<string, Record<string, number>> = {};
const bump = (table: string, key: string, by = 1) => {
  (tally[table] ??= {})[key] = ((tally[table] ??= {})[key] ?? 0) + by;
};

function run(n: number, mode: string, data: AnalysisData, clean: AnalysisData, dump: { second_half: number; team_map: AnalysisInfo["team_map"]; events: Ev[] }, w: number): void {
  const second = dump.second_half;
  const homeRight = dump.team_map.home_attacks !== "left";
  const depth = (side: TeamSide, x: number) => ((side === "home") === homeRight ? x : 105 - x);
  const events = dump.events.map((e) => {
    const turn = e.t >= second;
    const fx = (x: number | null) => (x === null ? null : turn ? 105 - x : x);
    const fy = (y: number | null) => (y === null ? null : turn ? 68 - y : y);
    return { ...e, x: fx(e.x), y: fy(e.y), end_x: fx(e.end_x), end_y: fy(e.end_y) };
  });
  const all = P.propose({ data, map: dump.team_map, videoId: "v", names: { home: "CASA", away: "OSPITI" }, rules });
  // The ball as the rules read it: in play, without the jumps of wrong detections.
  const path = P.plausible(data.samples.flatMap((s) => (s.ball?.[3] && (s.shot === "campo_largo" || s.shot === "campo_medio") ? [{ t: s.t, x: s.ball[3][0], y: s.ball[3][1] }] : [])));
  const at = (e: TagEvent) => e.at ?? e.start;
  const T = `${mode}`;
  const near = (t: number, a: number, b: number) => path.filter((p) => p.t >= t + a && p.t <= t + b);
  const pairIn = (t: number, a: number, b: number) => {
    const pts = near(t, a, b);
    for (let i = 1; i < pts.length; i++) if (pts[i].t - pts[i - 1].t <= 0.5) return true;
    return false;
  };
  const evNear = (t: number, a = -1.2, b = 0.6) => {
    const list = events.filter((e) => e.t >= t + a && e.t <= t + b && ["PASS", "BALL LOST", "BALL OUT", "SHOT", "SET PIECE", "RECOVERY"].includes(e.type));
    const ball = list.filter((e) => ["PASS", "BALL LOST", "BALL OUT", "SHOT"].includes(e.type));
    const pool = ball.length ? ball : list;
    return pool.sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0] ?? null;
  };

  // ---- shots
  const shots = events.filter((e) => e.type === "SHOT");
  const mine = all.filter((e) => e.code === "tiro");
  for (const r of shots) {
    const d = r.x !== null ? 105 - depth(r.team, r.x) : NaN;
    const outside = d > BOX_DEPTH || Math.abs((r.y ?? MID_Y) - MID_Y) > BOX_HALF;
    const kind = `${r.sub.includes("HEAD") ? "testa" : outside ? "fuori area" : "in area"} · ${r.sub.includes("BLOCKED") ? "respinto" : r.sub.includes("OFF TARGET") ? "fuori" : r.sub.includes("GOAL") ? "gol" : "parato"}`;
    const ok = mine.some((m) => m.owner === r.team && Math.abs(at(m) - r.t) <= 3);
    bump(`${T} · TIRI veri per tipo (trovati/totale)`, kind + (ok ? " ✓" : " ✗"), w);
    if (ok) continue;
    let cause: string;
    if (!near(r.t, -0.6, 1.5).length) cause = "palla non vista attorno al tiro [a monte]";
    else if (!pairIn(r.t, -0.4, 1.2)) cause = "volo non visto: nessuna coppia di campioni consecutivi [a monte + regole shotGapS / shotOutS]";
    else if (mine.some((m) => m.owner !== r.team && Math.abs(at(m) - r.t) <= 3)) cause = "proposto per l'altra squadra [logica]";
    else if (d > rules.shotRangeM) cause = `da oltre ${rules.shotRangeM} m [logica: shotRangeM]`;
    else {
      // The fastest step towards that goal seen around the shot.
      const pts = near(r.t, -0.6, 1.5);
      let fastest = 0;
      for (let i = 1; i < pts.length; i++) {
        const dt = pts[i].t - pts[i - 1].t;
        const gain = depth(r.team, pts[i].x) - depth(r.team, pts[i - 1].x);
        if (dt <= 0.5 && gain > 0) fastest = Math.max(fastest, Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) / dt);
      }
      const reaches = near(r.t, 0, 1.5).some((p) => 105 - depth(r.team, p.x) <= 8);
      cause = fastest < rules.shotMs ? `mai più veloce di ${rules.shotMs} m/s verso la porta tra due campioni (respinto subito, 5 al secondo) [logica: shotMs]`
        : !reaches ? "non arriva agli ultimi 8 m (respinto, parato, deviato presto) [logica]"
        : "veloce e fino in fondo, ma la regola non scatta (direzione fuori dai pali, calciatore non visto, possesso di chi difende) [logica]";
    }
    bump(`${T} · TIRI mancati per causa`, cause, w);
  }
  for (const m of mine) {
    if (shots.some((r) => r.team === m.owner && Math.abs(at(m) - r.t) <= 3)) continue;
    const t = at(m);
    let cause: string;
    if (shots.some((r) => r.team !== m.owner && Math.abs(t - r.t) <= 3)) cause = "tiro vero dell'altra squadra (lato sbagliato)";
    else if (shots.some((r) => r.team === m.owner && Math.abs(t - r.t) <= 8)) cause = "tiro vero a 3–8 s (tempo sbagliato / seconda palla)";
    else {
      const e = evNear(t);
      if (!e) cause = clean.samples.find((s) => s.t >= t)?.ball?.[3] ? "nessun evento vicino (conduzione/rimbalzo)" : "a gioco fermo (palla inventata o falsa)";
      else {
        const same = e.team === m.owner;
        const intoBox = e.end_x !== null && e.end_y !== null && 105 - depth(m.owner, e.end_x) <= BOX_DEPTH && Math.abs(e.end_y - MID_Y) <= BOX_HALF;
        if (e.sub.includes("CROSS")) cause = "cross (stessa squadra)";
        else if (e.type === "SET PIECE" || e.sub.includes("FREE KICK") || e.sub.includes("CORNER")) cause = "palla inattiva calciata in area";
        else if (same && e.type === "PASS") cause = intoBox ? "passaggio riuscito dell'attaccante dentro l'area" : "passaggio dell'attaccante verso la porta (fuori area)";
        else if (same) cause = `palla persa/uscita dell'attaccante verso la porta (${e.sub || "passaggio sbagliato"})`.replace(/\(.*INTERCEPTION.*\)/, "(passaggio intercettato)");
        else if (e.type === "PASS") cause = "passaggio del DIFENSORE verso la propria porta (retropassaggio)";
        else cause = `rinvio/uscita del DIFENSORE (${e.type === "BALL OUT" ? "palla fuori" : e.sub.includes("CLEARANCE") ? "spazzata" : "persa"})`;
      }
    }
    bump(`${T} · TIRI falsi per causa`, cause, w);
  }

  // ---- crosses
  const R = rules;
  const crosses = events.filter((e) => ["PASS", "BALL LOST", "BALL OUT"].includes(e.type) && e.sub.includes("CROSS") && e.x !== null && e.y !== null);
  const myCross = all.filter((e) => e.code === "cross");
  const neutral = events.filter((e) => {
    if (!["PASS", "BALL LOST", "BALL OUT"].includes(e.type) || e.x === null || e.y === null || e.sub.includes("CROSS") || e.end_x === null || e.end_y === null) return false;
    const from = depth(e.team, e.x);
    const to = depth(e.team, e.end_x);
    return 105 - from <= 30 && Math.abs(e.y - MID_Y) > BOX_HALF && 105 - to <= BOX_DEPTH && Math.abs(e.end_y - MID_Y) <= BOX_HALF;
  });
  for (const r of crosses) {
    const ok = myCross.some((m) => m.owner === r.team && Math.abs(at(m) - r.t) <= 3);
    if (ok) { bump(`${T} · CROSS mancati per causa`, "(trovati)", w); continue; }
    const from = depth(r.team, r.x!);
    const to = r.end_x !== null ? depth(r.team, r.end_x) : null;
    const inBox = to !== null && r.end_y !== null && 105 - to <= BOX_DEPTH && Math.abs(r.end_y - MID_Y) <= BOX_HALF;
    let cause: string;
    if (Math.abs(r.y! - MID_Y) <= R.crossWideM) cause = "parte a meno di 20 m dal centro del campo (dentro/accanto all'area) [logica: crossWideM]";
    else if (105 - from > R.crossDepthM) cause = "parte a più di 30 m dalla linea di fondo [logica: crossDepthM]";
    else if (!inBox) cause = `non finisce in area: ${r.type === "BALL OUT" ? "fuori" : r.type === "BALL LOST" ? "respinto/intercettato prima" : "passaggio fuori area"} [logica]`;
    else if (Math.abs(r.end_y! - r.y!) < 8) cause = "meno di 8 m di spostamento laterale [logica]";
    else if (r.end - r.t > R.crossS) cause = "volo più lungo di 1,6 s [logica: crossS]";
    else if (!near(r.t, -0.4, 0.4).length) cause = "palla non vista alla battuta [a monte]";
    else if (!near(r.t, 0.3, 2.5).some((p) => true)) cause = "palla non rivista entro 2,5 s [a monte]";
    else if (myCross.some((m) => m.owner !== r.team && Math.abs(at(m) - r.t) <= 3)) cause = "attribuito all'altra squadra [logica: possesso]";
    else cause = "geometria giusta ma regola non scatta (calciatore entro 3 m, ≥2 m verso il centro in un campione, possesso ignoto, palla in area non vista) [logica+dati]";
    bump(`${T} · CROSS mancati per causa`, cause, w);
  }
  for (const m of myCross) {
    if (crosses.some((r) => r.team === m.owner && Math.abs(at(m) - r.t) <= 3)) continue;
    if (neutral.some((r) => r.team === m.owner && Math.abs(at(m) - r.t) <= 3)) { bump(`${T} · CROSS proposti non veri`, "neutro: palla dalla fascia in area che Metrica non chiama cross", w); continue; }
    const e = evNear(at(m));
    const cause = !e ? "nessun evento vicino (conduzione in area / falso)" : e.team !== m.owner ? `evento dell'altra squadra (${e.type})` : e.type === "SET PIECE" || /CORNER|FREE KICK|THROW/.test(e.sub) ? "palla inattiva" : `${e.type === "PASS" ? "passaggio" : "palla persa"} non dalla fascia o non in area per Metrica`;
    bump(`${T} · CROSS proposti non veri`, cause, w);
  }

  // ---- box entries (truth on the clean path, team of the last event)
  {
    const S = clean.samples;
    let k = 0;
    let last: TeamSide | null = null;
    let prev: { t: number; x: number; y: number } | null = null;
    const real: { t: number; side: TeamSide }[] = [];
    for (let i = 0; i < S.length; i++) {
      const b = S[i].ball?.[3];
      while (k < events.length && events[k].t <= S[i].t) {
        if (["PASS", "CARRY", "RECOVERY", "SHOT", "SET PIECE"].includes(events[k].type)) last = events[k].team;
        k++;
      }
      if (!b) { prev = null; continue; }
      const cur = { t: S[i].t, x: b[0], y: b[1] };
      if (prev && last && cur.t - prev.t < 0.5) {
        const inside = (p: { x: number; y: number }) => 105 - depth(last!, p.x) <= BOX_DEPTH && Math.abs(p.y - MID_Y) <= BOX_HALF;
        const next = S[i + 2]?.ball?.[3];
        if (!inside(prev) && inside(cur) && next && inside({ x: next[0], y: next[1] })) {
          if (!real.length || cur.t - real[real.length - 1].t >= 4 || real[real.length - 1].side !== last) real.push({ t: cur.t, side: last });
        }
      }
      prev = cur;
    }
    const myIn = all.filter((e) => e.code === "ingresso_area");
    const poss = P.possessions({ data, map: dump.team_map, videoId: "v", names: { home: "", away: "" }, rules });
    for (const r of real) {
      if (myIn.some((m) => m.owner === r.side && Math.abs(at(m) - r.t) <= 3)) { bump(`${T} · INGRESSI IN AREA mancati per causa`, "(trovati)", w); continue; }
      const before = near(r.t, -0.5, -0.01);
      const after = near(r.t, -0.01, 0.9);
      const holder = poss.find((p) => r.t >= p.start - 0.5 && r.t <= p.end + 0.5)?.side ?? null;
      const how = evNear(r.t, -2.5, 0.3);
      const via = how ? (how.sub.includes("CROSS") ? "cross" : how.type === "SET PIECE" || /CORNER|FREE KICK/.test(how.sub) ? "palla inattiva" : how.type === "PASS" && how.end - how.t > 0.01 ? "passaggio" : "conduzione/altro") : "conduzione/altro";
      let cause: string;
      if (myIn.some((m) => m.owner !== r.side && Math.abs(at(m) - r.t) <= 3)) cause = "proposto per l'altra squadra [logica: possesso]";
      else if (!before.length || !after.length) cause = `palla non vista nel mezzo secondo prima o dopo l'ingresso [a monte; recuperabile con ponte sul buco] (${via})`;
      else if (after.length < 3) cause = `in area per meno di 2 campioni visti dopo l'ingresso [a monte + regola] (${via})`;
      else if (holder !== r.side) cause = `possesso ${holder ? "dell'altra squadra" : "non assegnato"} in quel momento [logica: possesso]`;
      else cause = "altro (unito entro 4 s, traiettoria filtrata)";
      bump(`${T} · INGRESSI IN AREA mancati per causa`, cause, w);
    }
    for (const m of myIn) {
      if (real.some((r) => r.side === m.owner && Math.abs(at(m) - r.t) <= 3)) continue;
      const t = at(m);
      const cause = real.some((r) => r.side !== m.owner && Math.abs(t - r.t) <= 3) ? "ingresso vero, squadra sbagliata [possesso]" : real.some((r) => r.side === m.owner && Math.abs(t - r.t) <= 8) ? "ingresso vero a 3–8 s (secondo ingresso della stessa azione)" : !clean.samples.find((s) => s.t >= t)?.ball?.[3] ? "a gioco fermo" : "palla in area di passaggio (verità: <2 campioni dentro) o della squadra che difende";
      bump(`${T} · INGRESSI IN AREA falsi per causa`, cause, w);
    }
  }

  // ---- stoppages by restart
  {
    const S = clean.samples;
    const dead = nullRuns(S).map(([i, j]): [number, number] => [S[i].t, S[j - 1].t]).filter(([a, b]) => b - a >= 1);
    const pauses = P.stoppages(data, rules);
    const ov = (a: number, b: number, list: [number, number][]) => list.reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
    for (const [a, b] of dead) {
      const e = events.find((x) => x.t >= b - 0.5 && x.t <= b + 2.5 && (x.type === "SET PIECE" || x.sub.includes("GOAL KICK")));
      const kind = e ? (e.sub.includes("GOAL KICK") ? "rimessa dal fondo" : e.sub.includes("THROW") ? "rimessa laterale" : e.sub.includes("CORNER") ? "corner" : e.sub.includes("KICK OFF") ? "calcio d'inizio" : e.sub.includes("PENALTY") ? "rigore" : "punizione") : "altro/ignoto";
      bump(`${T} · GIOCO FERMO vero: secondi`, kind, w * (b - a));
      bump(`${T} · GIOCO FERMO vero: secondi presi`, kind, w * ov(a, b, pauses));
      bump(`${T} · GIOCO FERMO vero: numero`, kind, w);
    }
    for (const [a, b] of pauses) {
      const o = ov(a, b, dead);
      const wrong = b - a - o;
      if (wrong <= 0) continue;
      const kind = o === 0 ? "pausa proposta tutta in gioco vero" : "bordo di una pausa vera (anticipo/ritardo)";
      bump(`${T} · GIOCO FERMO proposto ma in gioco: secondi`, kind, w * wrong);
    }
  }
}

for (const n of matches) {
  const dump = JSON.parse(readFileSync(`${dir}/metrica${n}/events.json`, "utf8"));
  const raw = JSON.parse(gunzipSync(readFileSync(`${dir}/metrica${n}/analysis.json.gz`)).toString()) as AnalysisData;
  // keepers as metrica_rules.ts marks them
  const sum = new Map<number, { team: number; x: number; n: number }>();
  for (const s of raw.samples) {
    if (s.t >= dump.second_half) break;
    for (const o of s.objs) {
      if (!o[7]) continue;
      const a = sum.get(o[0]) ?? { team: o[2], x: 0, n: 0 };
      a.x += o[7][0];
      a.n++;
      sum.set(o[0], a);
    }
  }
  if (!raw.samples.some((s) => s.objs.some((o) => o[1] === 1))) {
    const keepers = new Set<number>();
    for (const team of [0, 1]) {
      const list = [...sum].filter(([, a]) => a.team === team && a.n > 1000).map(([id, a]) => ({ id, x: a.x / a.n }));
      const mean = list.reduce((s, a) => s + a.x, 0) / list.length;
      const side = mean < 52.5 ? 1 : -1;
      list.sort((a, b) => side * (a.x - b.x));
      if (list[0]) keepers.add(list[0].id);
    }
    for (const s of raw.samples) for (const o of s.objs) if (keepers.has(o[0])) o[1] = 1;
  }
  const clean = prepareAnalysis(structuredClone(raw), dump.second_half);
  for (const mode of modes) {
    if (mode === "pulito") run(n, mode, clean, clean, dump, 1);
    else for (let seed = 1; seed <= seeds; seed++) run(n, mode, prepareAnalysis(degrade(raw, seed * 101 + n, { ...VIDEO_LIKE }), dump.second_half), clean, dump, 1 / seeds);
  }
}
for (const [table, rows] of Object.entries(tally).sort()) {
  console.log(`\n## ${table}`);
  const total = Object.values(rows).reduce((a, b) => a + b, 0);
  for (const [k, v] of Object.entries(rows).sort((a, b) => b[1] - a[1])) console.log(`  ${v.toFixed(1).padStart(8)}  ${((100 * v) / total).toFixed(0).padStart(3)}%  ${k}`);
}
process.exit(0);
