/**
 * The tag ranking (app/src/ai/patterns.ts) on open data: the Metrica sample matches (tracking + events).
 *
 *   engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica 1 2 3     (three matches: <dir>/metricaN/)
 *   engine/.venv/bin/python scripts/eval/metrica_dump.py /tmp/metrica3             (or the app's sample alone)
 *   cd app && npx vite-node ../scripts/eval/patterns.ts -- <dir> [quota] [rumore] [v]
 *
 * - quota: clusterQuantile (default from RANKING_DEFAULTS); "-" keeps the default;
 * - rumore: makes the tracking look like a video pre-analysis with scripts/eval/degrade.ts, the same degradation
 *   the proposal rules are measured with (ball lost in flight and in stretches, 10% of the players not seen,
 *   positions off by ~1 m, and track ids that change every few seconds), to see what the ranking keeps with
 *   AI-quality data. It also prints what the broken tracks do to the counts of players (in the box at a set piece,
 *   pressing at a build-up) against the same clips on the clean tracking;
 * - v: also the first 10 of «Punti di forza» and «Punti deboli» of each code, with times.
 *
 * Tags are made from Metrica's events as the Sportscode import makes them (origin "import", status "proposed"):
 * - build-ups («Costruzione bassa»): possessions that start in the team's own third (goal kicks, the keeper,
 *   regains by the back line), for both teams;
 * - set pieces: corners, free kicks from the attacking half and throw-ins from the final third, 2 s before to
 *   12 s after the kick.
 * The ranking only sees the tracking (as the AI pre-analysis), never the events, so what it reads can be checked
 * against what really happened next (shots, entries into the box, who touched the ball first).
 *
 * With several matches the home team of each is taken as «the analysed team» (the data are anonymous: whether
 * they are the same club is not known, so recurrence across matches here measures the method, not a team).
 *
 * Prints, per match: patterns per code, effectiveness against the real outcome (Spearman, AUC). Across matches:
 * patterns found on all the clips together, how many recur in 2 matches or more, what «Ultime gare della
 * squadra» changes for the last match, stability when weights and threshold change by ±20% (adjusted Rand
 * index), set pieces (delivery, box, first contact against the events), and a technical check of learn.ts.
 *
 * To compare with another version of patterns.ts (the "before" of a change), save it next to the current one and
 * name it in PATTERNS (as PROPOSALS in metrica_rules.ts):
 *   git show <commit>:app/src/ai/patterns.ts > app/src/ai/patterns.prima.ts
 *   cd app && PATTERNS=$PWD/src/ai/patterns.prima.ts npx vite-node ../scripts/eval/patterns.ts -- <dir> - rumore
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import { learn, type Example } from "../../app/src/ai/learn";
import * as current from "../../app/src/ai/patterns";
import type { ClipFeatures, CodedClips, CodeRanking, RankingSettings, RankingSource } from "../../app/src/ai/patterns";
import { degrade, VIDEO_LIKE } from "./degrade";
const mod = (process.env.PATTERNS ? await import(/* @vite-ignore */ process.env.PATTERNS) : current) as typeof current;
const { clipDistance, describe, extractClips, fitRoles, mergeClips, mergeRanking, RANKING_DEFAULTS, rankClips } = mod;

const args = process.argv.slice(2).filter((a) => a !== "--");
const [dir, thresholdArg] = args;
const noise = args.includes("rumore");
const verbose = args.includes("v");
if (!dir) {
  console.error("Uso: npx vite-node ../scripts/eval/patterns.ts -- <cartella di metrica_matches.py o metrica_dump.py> [quota] [rumore] [v]");
  process.exit(1);
}
const settings: Partial<RankingSettings> = thresholdArg && !Number.isNaN(Number(thresholdArg)) ? { clusterQuantile: Number(thresholdArg) } : {};

// ---------------------------------------------------------------------------
// Events, in one shape for both dumps (kloppy's names from metrica_dump.py, Metrica's own from metrica_matches.py)

interface RawEvent { t: number; team: "home" | "away" | null; type: string; result?: string; set_piece?: string | null; sub?: string; x: number | null; y: number | null; end_x: number | null; end_y: number | null }
interface Ev { t: number; team: "home" | "away" | null; kind: "pass" | "carry" | "shot" | "recovery" | "out" | "skip"; complete: boolean; set: string | null; x: number | null; y: number | null; ex: number | null; ey: number | null }

function normalise(raw: RawEvent[], second: number): Ev[] {
  const out: Ev[] = [];
  let pending: { team: string | null; set: string } | null = null;
  for (const e of raw) {
    let kind: Ev["kind"] = "skip";
    let complete = false;
    let set: string | null = null;
    if (e.sub === undefined) {
      // kloppy: the set piece is a qualifier of the pass.
      kind = e.type === "PASS" ? "pass" : e.type === "CARRY" ? "carry" : e.type === "SHOT" ? "shot" : e.type === "RECOVERY" ? "recovery" : e.type === "BALL_OUT" ? "out" : "skip";
      complete = e.result === "COMPLETE";
      set = e.set_piece ?? null;
    } else {
      if (e.type === "SET PIECE") {
        pending = { team: e.team, set: e.sub.split("-")[0].replace(" ", "_").replace("CORNER_KICK", "CORNER_KICK") };
        continue;
      }
      kind = e.type === "PASS" || e.type === "BALL LOST" ? "pass" : e.type === "CARRY" ? "carry" : e.type === "SHOT" ? "shot" : e.type === "RECOVERY" ? "recovery" : e.type === "BALL OUT" ? "out" : "skip";
      complete = e.type === "PASS" || e.type === "CARRY";
      if (pending && kind !== "skip") {
        if (pending.team === e.team && (kind === "pass" || kind === "shot" || kind === "out")) set = pending.set;
        pending = null;
      }
    }
    // In the frame of the team doing it, attacking left → right (home attacks right in the 1st half; the 2nd half
    // is turned round like the analysis).
    const turn = e.t >= second;
    const f = (x: number | null, w: number) => (x === null ? null : turn ? w - x : x);
    let [x, y, ex, ey] = [f(e.x, 105), f(e.y, 68), f(e.end_x, 105), f(e.end_y, 68)];
    if (e.team === "away") [x, y, ex, ey] = [x === null ? null : 105 - x, y === null ? null : 68 - y, ex === null ? null : 105 - ex, ey === null ? null : 68 - ey];
    out.push({ t: e.t, team: e.team, kind, complete, set, x, y, ex, ey });
  }
  return out;
}

// ---------------------------------------------------------------------------
// One match: tags from the events, and what really happened

interface Match {
  id: string;
  second: number;
  source: RankingSource;
  /** Real level of each build-up (0 nothing, 1 halfway, 2 final third, 3 box, 4 shot). */
  real: Map<string, number>;
  /** Set pieces: shot by the taking team within 8 s, and who the events say touched the ball after the kick. */
  setReal: Map<string, { shot: boolean; first: "att" | "def" | null; kind: string }>;
}

const inBox = (x: number | null, y: number | null) => x !== null && y !== null && x >= 105 - 16.5 && Math.abs(y - 34) <= 20.16;
const SET_CODE: Record<string, string> = { CORNER_KICK: "corner", FREE_KICK: "punizione", THROW_IN: "rimessa_laterale" };

function loadMatch(folder: string, id: string, noisy = noise): Match {
  const dump = JSON.parse(readFileSync(`${folder}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"]; events: RawEvent[] };
  const clean = JSON.parse(gunzipSync(readFileSync(`${folder}/analysis.json.gz`)).toString()) as AnalysisData;
  const second = dump.second_half;
  // As a video pre-analysis: the same degradation as metrica_rules.ts (track ids broken too), one seed per match.
  const raw = noisy ? degrade(clean, 99 + (Number(id.replace(/\D/g, "")) || 0), { ...VIDEO_LIKE }) : clean;
  const data = prepareAnalysis(raw, second);
  const events = normalise(dump.events, second);

  // Possession chains: consecutive events of one team (challenges and fouls do not break them, the ball out does).
  interface Chain { team: "home" | "away"; events: Ev[] }
  const chains: Chain[] = [];
  let cur: Chain | null = null;
  for (const e of events) {
    if (e.kind === "skip") continue;
    if (e.kind === "out") {
      cur = null;
      continue;
    }
    if (!e.team) continue;
    if (!cur || cur.team !== e.team) {
      cur = { team: e.team, events: [] };
      chains.push(cur);
    }
    cur.events.push(e);
  }
  // A build-up is a settled possession: at least 2 events over 4 s (a regain cleared at once is not one), starting
  // in the own third, except kick-offs and throw-ins.
  const low = chains.filter((c) => c.events.length >= 2 && c.events[c.events.length - 1].t - c.events[0].t >= 4 && c.events[0].x !== null && c.events[0].x < 35 && c.events[0].set !== "KICK_OFF" && c.events[0].set !== "THROW_IN");
  const realLevel = (c: Chain) => {
    const t0 = c.events[0].t;
    const evs = c.events.filter((e) => e.t - t0 <= 25);
    if (evs.some((e) => e.kind === "shot")) return 4;
    if (evs.some((e) => inBox(e.x, e.y) || (e.complete && inBox(e.ex, e.ey)))) return 3;
    const far = Math.max(...evs.map((e) => Math.max(e.x ?? 0, e.complete ? e.ex ?? 0 : 0)));
    return far >= 70 ? 2 : far >= 52.5 ? 1 : 0;
  };
  const base = { video_id: id, code: "", at: null, labels: {}, players: [], note: "", origin: "import", status: "proposed", ai_score: null, ai_reason: "", defense_phase: "" } as const;
  const tags: TagEvent[] = [];
  const real = new Map<string, number>();
  low.forEach((c, i) => {
    const t0 = c.events[0].t;
    const t1 = c.events[c.events.length - 1].t;
    const tag: TagEvent = { ...base, id: `${id}-cb${String(i).padStart(3, "0")}`, kind: "moment", moment: "possesso", owner: c.team, attack_phase: "costruzione_bassa", start: Math.max(0, t0 - 0.5), end: Math.min(t0 + 25, t1 + 1.5) };
    tags.push(tag);
    real.set(tag.id, realLevel(c));
  });

  // Set pieces: every corner; free kicks from the attacking half; throw-ins from the final third.
  const setReal: Match["setReal"] = new Map();
  events.forEach((e, i) => {
    const code = e.set ? SET_CODE[e.set] : undefined;
    if (!code || !e.team || e.x === null) return;
    if ((code === "punizione" && e.x < 52.5) || (code === "rimessa_laterale" && e.x < 70)) return;
    const tag: TagEvent = { ...base, id: `${id}-${code.slice(0, 2)}${String(i).padStart(4, "0")}`, kind: "moment", moment: "palla_inattiva", owner: e.team, attack_phase: code, start: Math.max(0, e.t - 2), end: e.t + 12 };
    tags.push(tag);
    const after = events.slice(i + 1).filter((x) => x.t <= e.t + 8 && x.kind !== "skip");
    // The kick is a pass: complete = a team-mate got it; else the first thing the events record after it.
    const first: "att" | "def" | null = e.kind === "shot" ? null : e.complete ? "att" : after[0]?.team ? (after[0].team === e.team ? "att" : "def") : "def";
    setReal.set(tag.id, { shot: e.kind === "shot" || after.some((x) => x.kind === "shot" && x.team === e.team), first, kind: code });
  });
  return { id, second, source: { id, matchId: id, data, map: dump.team_map, team: "home", tags }, real, setReal };
}

const folders = [1, 2, 3].map((n) => [`${dir}/metrica${n}`, `metrica${n}`] as const).filter(([f]) => existsSync(`${f}/events.json`));
const started0 = Date.now();
const matches = folders.length ? folders.map(([f, id]) => loadMatch(f, id)) : [loadMatch(dir, "metrica3")];
console.log(`${matches.length} ${matches.length === 1 ? "partita" : "partite"} lette in ${((Date.now() - started0) / 1000).toFixed(1)} s${noise ? " · con rumore da video" : ""}`);
// PATTERNS_TAGS=<file>: the tags are also written there (to load them into a project and see the queue).
if (process.env.PATTERNS_TAGS) writeFileSync(process.env.PATTERNS_TAGS, JSON.stringify(Object.fromEntries(matches.map((m) => [m.id, m.source.tags]))));

// PATTERNS_REAL=<file>: what really happened after each build-up (tag id → 0..4), to stand in for an analyst's choices.
if (process.env.PATTERNS_REAL) writeFileSync(process.env.PATTERNS_REAL, JSON.stringify(Object.fromEntries(matches.flatMap((m) => [...m.real]))));

const CODE_NAMES: Record<string, string> = { costruzione_bassa: "Costruzione bassa", corner: "Corner", punizione: "Punizione", rimessa_laterale: "Rimessa laterale" };
const name = (key: string) => `${CODE_NAMES[key.split(":").slice(-2)[0]] ?? key} ${key.endsWith(":o") ? "(casa)" : "(ospiti)"}`;
const isBuildUp = (key: string) => key.includes("costruzione_bassa");
const real = new Map(matches.flatMap((m) => [...m.real]));
const setReal = new Map(matches.flatMap((m) => [...m.setReal]));

// The features are read once per match (as the app does: the analysis is then dropped), and ranked as many times as needed.
const t1 = Date.now();
const perMatch: CodedClips[][] = matches.map((m) => extractClips([m.source], settings));
const extractMs = Date.now() - t1;
// rankClips writes into the clips (roles, residual): every ranking gets its own copy.
const copy = <T,>(v: T): T => structuredClone(v);
const together = (list: CodedClips[][]) => list.slice(1).reduce((acc, g) => mergeAll(acc, g), copy(list[0]));
function mergeAll(a: CodedClips[], b: CodedClips[]): CodedClips[] {
  const out = mergeClips(a, b);
  for (const g of b) if (!out.some((o) => o.key === g.key)) out.push(copy(g));
  return out;
}
const clock = (m: Match, t: number) => {
  const min = t < m.second ? t / 60 : 45 + (t - m.second) / 60;
  return `${Math.floor(min)}'${String(Math.floor((min % 1) * 60)).padStart(2, "0")}`;
};
const matchOf = (id: string) => matches.find((m) => id.startsWith(`${m.id}-`))!;

// ---------------------------------------------------------------------------
// Each match alone

console.log(`\n==== Ogni partita da sola (lettura delle clip: ${extractMs} ms per ${perMatch.flat().reduce((s, g) => s + g.clips.length, 0)} clip)`);
const alone = matches.map((m, i) => rankClips(copy(perMatch[i]), settings));
matches.forEach((m, i) => {
  console.log(`\n== ${m.id}: ${m.source.tags.length} tag`);
  for (const r of alone[i]) {
    console.log(`   ${name(r.key).padEnd(28)} ${String(r.clips).padStart(3)} clip · efficacia media ${pct(r.mean)} · ${r.patterns.length} costanti (${r.patterns.reduce((s, p) => s + p.size, 0)} clip), ${r.strengths.filter((x) => x.exception).length} eccezioni`);
    if (verbose) printLists(r);
  }
  const fs = perMatch[i].filter((g) => isBuildUp(g.key)).flatMap((g) => g.clips).filter((c) => c.E !== null);
  console.log(`   costruzioni, efficacia contro l'esito vero: ${agreement(fs)}`);
});

function agreement(fs: ClipFeatures[]): string {
  const E = fs.map((f) => f.E!);
  const L = fs.map((f) => real.get(f.id)!);
  if (fs.length < 8) return `solo ${fs.length} clip`;
  return `${fs.length} clip · Spearman ρ = ${spearman(E, L).toFixed(2)} (p = ${permutationP(E, L, 2000).toFixed(4)}) · AUC «arriva all'ultimo terzo» ${auc(E, L.map((l) => l >= 2)).toFixed(2)} · AUC «area o tiro» ${auc(E, L.map((l) => l >= 3)).toFixed(2)}`;
}

function printLists(r: CodeRanking): void {
  for (const p of [...r.patterns].sort((a, b) => b.size - a.size)) {
    console.log(`      costante ${p.index + 1}: ${String(p.size).padStart(2)} clip${p.matchesAll > 1 ? ` in ${p.matches} partite su ${p.matchesAll}` : ""} · efficacia ${pct(p.effectiveness)} (grezza ${pct(p.rawMean)}) · ${p.successText}\n         ${p.description}`);
  }
  for (const [label, list] of [["Punti di forza", r.strengths], ["Punti deboli", r.weaknesses]] as const) {
    console.log(`      -- ${label}, prime 10`);
    for (const x of list.slice(0, 10)) {
      const m = matchOf(x.id);
      const start = m.source.tags.find((t) => t.id === x.id)!.start;
      console.log(`      ${String(x.rank + 1).padStart(2)}. ${m.id} ${clock(m, start).padStart(6)} ${x.pattern !== null ? `C${x.pattern + 1}` : "ecc"} vero=${real.get(x.id) ?? "-"} · ${x.reason}`);
    }
  }
}

if (matches.length > 1) {
  // -------------------------------------------------------------------------
  // All the matches together

  const t2 = Date.now();
  const all = rankClips(together(perMatch), settings);
  console.log(`\n==== ${matches.length} partite insieme (ordine in ${Date.now() - t2} ms)`);
  let total = 0;
  let recurring = 0;
  let everywhere = 0;
  for (const r of all) {
    const two = r.patterns.filter((p) => p.matches >= 2).length;
    const every = r.patterns.filter((p) => p.matches === r.matches).length;
    total += r.patterns.length;
    recurring += two;
    everywhere += every;
    const single = alone.map((a) => a.find((x) => x.key === r.key)?.patterns.length ?? 0);
    console.log(`\n== ${name(r.key)}: ${r.clips} clip in ${r.matches} partite · ${r.patterns.length} costanti (da sole: ${single.join(" + ")}) · in almeno 2 partite ${two} · in tutte ${every}`);
    for (const p of [...r.patterns].sort((a, b) => b.strength - a.strength)) {
      const per = matches.map((m) => p.clipIds.filter((id) => id.startsWith(`${m.id}-`)).length).join("/");
      console.log(`   ${String(p.size).padStart(2)} clip (${per}) · in ${p.matches} partite su ${p.matchesAll} · efficacia ${pct(p.effectiveness)} · ${p.successText}\n      ${p.description}`);
    }
    if (verbose) printLists(r);
  }
  console.log(`\n   In tutto: ${total} costanti, ${recurring} ricorrono in almeno 2 partite (${pct(total ? recurring / total : 0)}), ${everywhere} in tutte.`);
  const pooled = perMatch.flat().filter((g) => isBuildUp(g.key)).flatMap((g) => g.clips).filter((c) => c.E !== null);
  console.log(`   Costruzioni, tutte le partite: ${agreement(pooled)}`);

  // «Ultime gare della squadra» for the last match: what the other matches add to its own patterns.
  const last = matches.length - 1;
  const mine = () => copy(perMatch[last]);
  const others = perMatch.filter((_, i) => i !== last).flat();
  const team = rankClips(mergeClips(mine(), copy(others)), settings, { listMatch: matches[last].id });
  console.log(`\n==== «Ultime gare della squadra» vista da ${matches[last].id} (in elenco solo le sue clip)`);
  for (const r of team) {
    const solo = alone[last].find((x) => x.key === r.key)!;
    const inPattern = (x: CodeRanking) => x.strengths.filter((c) => !c.exception).length;
    const here = r.patterns.filter((p) => p.here > 0);
    const moved = r.strengths.filter((c, i) => solo.strengths[i]?.id !== c.id).length;
    console.log(`   ${name(r.key).padEnd(28)} ${r.listed} clip in elenco · in una costante: da sola ${inPattern(solo)}, con le altre ${inPattern(r)} · costanti presenti qui ${here.length} su ${r.patterns.length} (${here.filter((p) => p.matches >= 2).length} anche in altre partite) · posti cambiati ${moved} su ${r.listed}`);
  }

  // Stability: weights and threshold ±20%, on all the matches together.
  console.log("\n==== Stabilità delle costanti con più partite (indice di Rand corretto rispetto ai predefiniti; eccezioni = gruppi da 1)");
  const base = labelsOf(all);
  const keys: (keyof RankingSettings)[] = ["routeWeight", "structureWeight", "outcomeWeight", "clusterQuantile", "clusterMaxDistance", "outcomeShare", "progressionShare", "bypassShare"];
  const aris: number[] = [];
  const buildAris: number[] = [];
  for (const k of keys) {
    for (const f of [0.8, 1.2]) {
      const s = { ...RANKING_DEFAULTS, ...settings, [k]: (({ ...RANKING_DEFAULTS, ...settings })[k] as number) * f };
      const other = labelsOf(rankClips(together(perMatch), s));
      const row: string[] = [];
      for (const key of base.keys()) {
        const a = base.get(key)!;
        const b = other.get(key)!;
        const ari = adjustedRand(a.labels, b.labels);
        aris.push(ari);
        if (isBuildUp(key)) {
          buildAris.push(ari);
          row.push(`${key.endsWith(":o") ? "casa" : "ospiti"} ${ari.toFixed(2)} (${a.patterns}→${b.patterns})`);
        }
      }
      console.log(`   ${k.padEnd(18)} ×${f.toFixed(1)}: costruzioni ${row.join(" · ")}`);
    }
  }
  const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
  console.log(`   Costruzioni: ARI mediano ${med(buildAris).toFixed(2)}, minimo ${Math.min(...buildAris).toFixed(2)} · tutti i codici: mediano ${med(aris).toFixed(2)}, minimo ${Math.min(...aris).toFixed(2)}`);

  // learn.ts, technical check only: there are no analyst's choices in open data, so «chosen» stands for the
  // build-ups that really reached the final third; the model sees only the ranking's figures.
  const examples: Example[] = [];
  matches.forEach((m, i) => {
    for (const r of alone[i]) {
      if (!isBuildUp(r.key)) continue;
      for (const [id, signals] of Object.entries(r.signals)) examples.push({ matchId: m.id, key: r.key, signals, chosen: (real.get(id) ?? 0) >= 2 });
    }
  });
  const learned = learn(examples);
  console.log(`\n==== «Usa le mie scelte», prova tecnica (scelta = costruzione arrivata davvero nell'ultimo terzo; non sono scelte di un analista)`);
  console.log(`   ${learned.message}`);
  if (learned.ok) console.log(`   pesi: ${Object.entries(learned.model.weights).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(" · ")}`);
}

// ---------------------------------------------------------------------------
// Set pieces: what is read against the events

console.log("\n==== Palle inattive: lettura dal tracking contro gli eventi");
const setClips = perMatch.flat().filter((g) => g.code.setPiece).flatMap((g) => g.clips.map((c) => ({ c, key: g.key })));
for (const kind of ["corner", "punizione", "rimessa_laterale"]) {
  const list = setClips.filter((x) => x.c.setPlay?.kind === kind);
  if (!list.length) continue;
  const known = list.filter((x) => x.c.setPlay!.firstContact && setReal.get(x.c.id)!.first);
  const right = known.filter((x) => x.c.setPlay!.firstContact === setReal.get(x.c.id)!.first).length;
  const shots = list.filter((x) => setReal.get(x.c.id)!.shot);
  const shotRead = shots.filter((x) => x.c.outcome === "tiro" || x.c.outcome === "gol").length;
  const falseShots = list.filter((x) => !setReal.get(x.c.id)!.shot && (x.c.outcome === "tiro" || x.c.outcome === "gol")).length;
  const count = (f: (c: ClipFeatures) => unknown) => list.filter((x) => f(x.c)).length;
  const outcomes = new Map<string, number>();
  for (const x of list) outcomes.set(x.c.outcome, (outcomes.get(x.c.outcome) ?? 0) + 1);
  console.log(`\n== ${CODE_NAMES[kind]}: ${list.length} (${matches.map((m) => list.filter((x) => x.c.matchId === m.id).length).join(" + ")})`);
  console.log(`   battuta letta ${count((c) => c.setPlay!.zone)} · lato ${count((c) => c.setPlay!.side !== null)} · giocatori in area ${count((c) => c.setPlay!.attBox !== null)} · marcatura ${count((c) => c.setPlay!.marking)} · primo contatto ${count((c) => c.setPlay!.firstContact)}`);
  console.log(`   primo contatto uguale agli eventi: ${right} su ${known.length} · tiri entro 8 s negli eventi ${shots.length}, letti ${shotRead}, letti in più ${falseShots}`);
  console.log(`   esiti: ${[...outcomes].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(" · ")}`);
  if (kind === "corner" || verbose) {
    for (const x of list) {
      const m = matchOf(x.c.id);
      const r = setReal.get(x.c.id)!;
      console.log(`   ${m.id} ${clock(m, x.c.start + 2).padStart(6)} ${x.key.endsWith(":o") ? "casa  " : "ospiti"} · ${describe(x.c)} · ${x.c.outcome} (E ${x.c.E ?? "–"}) · eventi: primo contatto ${r.first ?? "–"}${r.shot ? ", tiro" : ""}`);
    }
  }
}

// Broken tracks: players counted on the degraded tracking against the same clips on the clean one.
if (noise) {
  console.log("\n==== Giocatori contati col tracking come da video contro il tracking pulito (stesse clip)");
  const cleanClips = new Map<string, ClipFeatures>();
  for (const [f, id] of folders.length ? folders : [[dir, "metrica3"] as const]) {
    const m = loadMatch(f, id, false);
    for (const g of extractClips([m.source], settings)) for (const c of g.clips) cleanClips.set(c.id, c);
  }
  const noisy = perMatch.flat().flatMap((g) => g.clips);
  const row = (name: string, get: (c: ClipFeatures) => number | null | undefined) => {
    let n = 0;
    let bias = 0;
    let abs = 0;
    let same = 0;
    for (const c of noisy) {
      const a = get(c);
      const b = cleanClips.get(c.id) ? get(cleanClips.get(c.id)!) : null;
      if (a == null || b == null) continue;
      n++;
      bias += a - b;
      abs += Math.abs(a - b);
      if (a === b) same++;
    }
    console.log(`   ${name.padEnd(34)} clip ${String(n).padStart(4)} · in media ${n ? (bias / n >= 0 ? "+" : "") + (bias / n).toFixed(2) : "–"} · errore medio ${n ? (abs / n).toFixed(2) : "–"} · uguale ${n ? pct(same / n) : "–"}`);
  };
  row("attaccanti in area", (c) => c.setPlay?.attBox);
  row("difensori in area", (c) => c.setPlay?.defBox);
  row("attaccanti al limite", (c) => c.setPlay?.attEdge);
  row("difensori al limite", (c) => c.setPlay?.defEdge);
  row("avversari in pressione (costruzione)", (c) => (c.setPlay ? null : c.pressure));
  row("giocatori per la struttura", (c) => (c.setPlay ? null : c.players?.length));
  let mk = 0;
  let mkSame = 0;
  let mkClean = 0;
  for (const c of noisy) {
    const b = cleanClips.get(c.id)?.setPlay?.marking;
    if (!b) continue;
    mkClean++;
    if (!c.setPlay?.marking) continue;
    mk++;
    if (c.setPlay.marking === b) mkSame++;
  }
  console.log(`   marcatura: letta sul pulito ${mkClean}, anche da video ${mk}, uguale ${mkSame}`);
}

// Distances between the clips of a code, per component (quantiles 5/10/25/50%): the threshold is read against them.
if (verbose) {
  console.log("\n==== Distanze tra clip, tutte le partite (quantili 5, 10, 25, 50%)");
  for (const g of together(perMatch)) {
    if (g.clips.length < 6) continue;
    fitRoles(g.clips);
    const q = (w: Partial<RankingSettings>) => {
      const S = mergeRanking({ ...settings, ...w });
      const v: number[] = [];
      for (let i = 0; i < g.clips.length; i++) for (let j = i + 1; j < g.clips.length; j++) v.push(clipDistance(g.clips[i], g.clips[j], S).d);
      v.sort((a, b) => a - b);
      return [0.05, 0.1, 0.25, 0.5].map((p) => v[Math.floor(p * v.length)].toFixed(2)).join(" ");
    };
    console.log(`   ${name(g.key)}: percorso/battuta ${q({ structureWeight: 0, outcomeWeight: 0 })} · struttura/area ${q({ routeWeight: 0, outcomeWeight: 0 })} · esito ${q({ routeWeight: 0, structureWeight: 0 })} · insieme ${q({})}`);
  }
}

function labelsOf(rs: CodeRanking[]): Map<string, { labels: number[]; patterns: number }> {
  const out = new Map<string, { labels: number[]; patterns: number }>();
  for (const r of rs) {
    const ids = [...r.strengths].map((x) => x.id).sort();
    let single = 1000;
    const of = new Map<string, number>();
    for (const p of r.patterns) for (const id of p.clipIds) of.set(id, p.index);
    out.set(r.key, { labels: ids.map((id) => of.get(id) ?? single++), patterns: r.patterns.length });
  }
  return out;
}

function adjustedRand(a: number[], b: number[]): number {
  const n = a.length;
  const c2 = (x: number) => (x * (x - 1)) / 2;
  const cont = new Map<string, number>();
  const ra = new Map<number, number>();
  const rb = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    cont.set(`${a[i]}|${b[i]}`, (cont.get(`${a[i]}|${b[i]}`) ?? 0) + 1);
    ra.set(a[i], (ra.get(a[i]) ?? 0) + 1);
    rb.set(b[i], (rb.get(b[i]) ?? 0) + 1);
  }
  const index = [...cont.values()].reduce((s, v) => s + c2(v), 0);
  const sa = [...ra.values()].reduce((s, v) => s + c2(v), 0);
  const sb = [...rb.values()].reduce((s, v) => s + c2(v), 0);
  const expected = n > 1 ? (sa * sb) / c2(n) : 0;
  const max = (sa + sb) / 2;
  return max === expected ? 1 : (index - expected) / (max - expected);
}

function ranks(v: number[]): number[] {
  const idx = v.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
  const r = new Array<number>(v.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

function spearman(a: number[], b: number[]): number {
  return pearson(ranks(a), ranks(b));
}

function permutationP(a: number[], b: number[], times: number): number {
  const obs = spearman(a, b);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let hits = 0;
  const bb = [...b];
  for (let k = 0; k < times; k++) {
    for (let i = bb.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [bb[i], bb[j]] = [bb[j], bb[i]];
    }
    if (spearman(a, bb) >= obs) hits++;
  }
  return (hits + 1) / (times + 1);
}

function auc(score: number[], pos: boolean[]): number {
  const r = ranks(score);
  const np = pos.filter(Boolean).length;
  const nn = pos.length - np;
  if (!np || !nn) return NaN;
  const sum = r.reduce((s, x, i) => s + (pos[i] ? x + 1 : 0), 0);
  return (sum - (np * (np + 1)) / 2) / (np * nn);
}

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}
