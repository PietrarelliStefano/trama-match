/**
 * Ranking the tags of one code (e.g. every «Costruzione bassa» imported from Sportscode) from the most to the least
 * important. Importance = recurrence (situations that repeat: "costanti") × effectiveness.
 *
 * 1. Features per clip, from the AI pre-analysis (prepared with ai.prepareAnalysis), always turned so that the team
 *    on the ball attacks left → right: route of the ball (10 points + corridors), structure of the team on the ball
 *    (10 outfield players matched to the code's average shape with the Hungarian algorithm), opponents pressing in
 *    the first PRESS_ZONE m, outcome (exit side, band reached, where it was lost, duration, changes of possession).
 * 2. Effectiveness E ∈ [0, 1] = 0.5·outcome + 0.3·progression (xT gained, speed) + 0.2·opponents bypassed. Defensive
 *    codes read it from the defending team: 1 − E of the team on the ball (ball won high = good).
 * 3. Distance between clips = how alike they START: route of the ball in the first openingS seconds + structure of
 *    the team and pressure at the start, on what both clips have. The outcome is NOT in the distance (until
 *    November 2026 it was, and a «costante efficace» was in good part clips grouped because they had ended alike):
 *    how a recurring situation ends is worked out afterwards, as a property of it.
 * 4. Agglomerative clustering (average linkage) up to a distance threshold gives the candidate groups; one of ≥ 3
 *    clips is a pattern ("costante") only if it is tighter than chance: than the tightest group of its size found
 *    when every piece of the clips' starts (where the ball is, each of its next steps, the place of each role, the
 *    pressure) is dealt again at random among the clips (dealtAtRandom, patternChance). The rest are exceptions. The medoid describes the pattern in
 *    words. A code with fewer than minCodeClips clips, or with no group beyond chance, is ordered by effectiveness
 *    alone, and says so (CodeRanking.order / orderNote).
 * 4b. Without a pre-analysis (RankingSource.data null) nothing of the above can be read: the clips are ordered by
 *    the outcome the analyst's own tags give (gol, tiro, occasione, ingresso in area, the «Esito» label), or left in
 *    time order when there is none; CodeRanking.order says which.
 * 5. Two lists: «Punti di forza» (recurrence × effectiveness) and «Punti deboli» (recurrence × (1 − effectiveness)),
 *    round robin across patterns, exceptions last.
 *
 * 6. Set pieces (corner, free kick, throw-in): the features are the delivery (side, and where the ball goes in the
 *    first seconds: short, near post, centre, far post, edge of the box), the players in the box and at its edge,
 *    a hint of zonal or man marking, who touches the ball first; effectiveness is the set-piece table (shot or goal,
 *    first contact, second ball, cleared, counter-attack conceded). Penalties and kick-offs: effectiveness only.
 * 7. Several matches: the features of each match are read once (extractClips) and kept without its analysis; all
 *    the clips of a code are ranked together (rankClips), recurrence counts the matches a pattern appears in, and
 *    with `listMatch` only the clips of the match on screen are listed.
 * 8. Experimental: with a model learned from the analyst's choices (learn.ts) the order is blended with the
 *    probability of being chosen.
 *
 * Pure and deterministic: it runs in the analysis worker (phasePreview.worker.ts), and scripts/eval/patterns.ts
 * measures it on open data. The weights are settings of the installation (rankingSettings.ts, RankingDialog.tsx).
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { attackDirection, PITCH_LENGTH, PITCH_WIDTH, sideOf } from "./ai";
import { probability, type ClipSignals, type LearnedModel } from "./learn";
import { ballEvents, plausible, possessions, span, stoppages, type Possession } from "./proposals";
import type { PhaseRules } from "./rules";

type Dir = "left" | "right";
type TeamMap = AnalysisInfo["team_map"];
type Pt = [number, number];

// ---------------------------------------------------------------------------
// Settings

export interface RankingSettings {
  /** Distance between clips: weights of the route in the first seconds and of the structure at the start. */
  routeWeight: number;
  structureWeight: number;
  /** Effectiveness: shares of outcome, progression and opponents bypassed. */
  outcomeShare: number;
  progressionShare: number;
  bypassShare: number;
  /** Outcome table (team on the ball). */
  outShot: number;
  outBox: number;
  outFinalThird: number;
  outHalfway: number;
  outFoul: number;
  outLongBall: number;
  outKept: number;
  outLostMiddle: number;
  outLostOwn: number;
  /** Window read from the clip's start (s), and the consequences after it (s). */
  windowS: number;
  consequenceS: number;
  /** The start of the action, compared between clips: the ball's route in these first seconds (s). */
  openingS: number;
  /** Opponents in the first metres of the half of the team on the ball: the pressure. */
  pressZoneM: number;
  /**
   * Clusters merge while their average distance is under the distance of this share of the closest pairs of clips of
   * the code (0.15 = the 15% most similar pairs): relative, so it holds for clean tracking and for the noisier
   * pre-analysis of a video alike, and moves little when the weights change.
   */
  clusterQuantile: number;
  /** …but never above this distance (0..1): very different clips do not make a pattern… */
  clusterMaxDistance: number;
  /** …and always at least this one: clips this close are the same situation however few the other pairs are. */
  clusterMinDistance: number;
  /** Clips needed for a pattern. */
  minPattern: number;
  /**
   * A group is a pattern only if chance gives one as tight less often than this (0.05 = 5 times in 100), with the
   * clips' ingredients dealt again at random. 1 = every group under the threshold is a pattern, as before November 2026.
   */
  patternChance: number;
  /** A code with fewer clips than this is not searched for patterns: ordered by effectiveness. */
  minCodeClips: number;
  /** Pattern effectiveness shrunk toward the code's mean as if this many average clips were added. */
  shrinkClips: number;
  /** Outfield players of the team on the ball needed to read the structure. */
  minPlayers: number;
  /** Set pieces (corner, free kick, throw-in): outcome table of the team taking it. */
  outSetFirst: number;
  outSetSecond: number;
  outSetCleared: number;
  outSetCounter: number;
  /** A shot or a goal counts within this time of the kick (s); the delivery is read in the first seconds (s). */
  setShotS: number;
  setFlightS: number;
  /** Experimental: share of the probability learned from the analyst's choices in the order (the rest is the rank). */
  learnedShare: number;
  /** «Ultime gare della squadra»: how many other matches of the team are read with this one (useOtherMatches). */
  otherMatches: number;
}

export const RANKING_DEFAULTS: RankingSettings = {
  routeWeight: 0.4,
  structureWeight: 0.4,
  outcomeShare: 0.5,
  progressionShare: 0.3,
  bypassShare: 0.2,
  outShot: 1,
  outBox: 0.8,
  outFinalThird: 0.6,
  outHalfway: 0.4,
  outFoul: 0.3,
  outLongBall: 0.2,
  outKept: 0.25,
  outLostMiddle: 0.1,
  outLostOwn: 0,
  windowS: 10,
  consequenceS: 10,
  openingS: 4,
  pressZoneM: 35,
  clusterQuantile: 0.15,
  clusterMaxDistance: 0.5,
  clusterMinDistance: 0.2,
  minPattern: 3,
  patternChance: 0.05,
  minCodeClips: 8,
  shrinkClips: 3,
  minPlayers: 8,
  outSetFirst: 0.6,
  outSetSecond: 0.4,
  outSetCleared: 0.1,
  outSetCounter: 0,
  setShotS: 8,
  setFlightS: 3,
  learnedShare: 0.5,
  otherMatches: 4,
};

export const RANKING_LABELS: Record<keyof RankingSettings, string> = {
  routeWeight: "Peso del percorso della palla nei primi secondi nella somiglianza",
  structureWeight: "Peso della struttura della squadra all'inizio nella somiglianza",
  outcomeShare: "Efficacia: peso dell'esito",
  progressionShare: "Efficacia: peso della progressione (xT e velocità)",
  bypassShare: "Efficacia: peso degli avversari superati",
  outShot: "Esito: tiro o gol",
  outBox: "Esito: ingresso in area",
  outFinalThird: "Esito: ultimo terzo con la palla",
  outHalfway: "Esito: metà campo superata con la palla",
  outFoul: "Esito: fallo subito",
  outLongBall: "Esito: costretti alla palla lunga",
  outKept: "Esito: palla tenuta senza superare metà campo",
  outLostMiddle: "Esito: palla persa nel terzo centrale",
  outLostOwn: "Esito: palla persa nel proprio terzo (perdita pericolosa)",
  windowS: "Durata letta dall'inizio della clip (s)",
  consequenceS: "Conseguenze lette dopo (s)",
  openingS: "Inizio dell'azione confrontato tra le clip: primi (s)",
  pressZoneM: "Zona della pressione avversaria (m dalla propria porta)",
  clusterQuantile: "Somiglianza per una costante: quota delle coppie di clip più simili (0-1)",
  clusterMaxDistance: "Distanza massima dentro una costante (0-1)",
  clusterMinDistance: "Distanza sotto cui due clip sono sempre la stessa situazione (0-1)",
  minPattern: "Clip minime per una costante",
  patternChance: "Costante solo se il caso ne dà una così stretta meno di (0-1; 1 = sempre)",
  minCodeClips: "Clip minime di un codice per cercare costanti",
  shrinkClips: "Prudenza sull'efficacia delle costanti (clip medie aggiunte)",
  minPlayers: "Giocatori visti per leggere la struttura",
  outSetFirst: "Palla inattiva: primo contatto vinto",
  outSetSecond: "Palla inattiva: seconda palla vinta",
  outSetCleared: "Palla inattiva: respinta dalla difesa",
  outSetCounter: "Palla inattiva: contropiede subito",
  setShotS: "Palla inattiva: tiro o gol entro (s)",
  setFlightS: "Palla inattiva: battuta letta nei primi (s)",
  learnedShare: "Quota delle mie scelte nell'ordine (0-1, sperimentale)",
  otherMatches: "Ultime gare: altre gare della squadra lette con questa",
};

export function mergeRanking(partial?: unknown): RankingSettings {
  const out = { ...RANKING_DEFAULTS };
  if (partial && typeof partial === "object") {
    for (const k of Object.keys(out) as (keyof RankingSettings)[]) {
      const v = (partial as Record<string, unknown>)[k];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Expected threat

/**
 * Expected threat (xT) on a 12 × 8 grid: Karun Singh, "Introducing Expected Threat (xT)" (2018,
 * karun.in/blog/expected-threat.html), open grid `open_xt_12x8_v1.json`. Rows go across the pitch (touchline to
 * touchline), columns from the own goal (left) to the opponent's goal (right): the chance of scoring within the
 * next actions from a ball in that cell.
 */
export const XT_GRID: readonly (readonly number[])[] = [
  [0.00638303, 0.00779616, 0.00844854, 0.00977659, 0.01126267, 0.01248344, 0.01473596, 0.0174506, 0.02122129, 0.02756312, 0.03485072, 0.0379259],
  [0.00750072, 0.00878589, 0.00942382, 0.0105949, 0.01214719, 0.0138454, 0.01611813, 0.01870347, 0.02401521, 0.02953272, 0.04066992, 0.04647721],
  [0.0088799, 0.00977745, 0.01001304, 0.01110462, 0.01269174, 0.01429128, 0.01685596, 0.01935132, 0.0241224, 0.02855202, 0.05491138, 0.06442595],
  [0.00941056, 0.01082722, 0.01016549, 0.01132376, 0.01262646, 0.01484598, 0.01689528, 0.0199707, 0.02385149, 0.03511326, 0.10805102, 0.25745362],
  [0.00941056, 0.01082722, 0.01016549, 0.01132376, 0.01262646, 0.01484598, 0.01689528, 0.0199707, 0.02385149, 0.03511326, 0.10805102, 0.25745362],
  [0.0088799, 0.00977745, 0.01001304, 0.01110462, 0.01269174, 0.01429128, 0.01685596, 0.01935132, 0.0241224, 0.02855202, 0.05491138, 0.06442595],
  [0.00750072, 0.00878589, 0.00942382, 0.0105949, 0.01214719, 0.0138454, 0.01611813, 0.01870347, 0.02401521, 0.02953272, 0.04066992, 0.04647721],
  [0.00638303, 0.00779616, 0.00844854, 0.00977659, 0.01126267, 0.01248344, 0.01473596, 0.0174506, 0.02122129, 0.02756312, 0.03485072, 0.0379259],
];

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

/** xT of a ball at (x, y) m for the team attacking left → right. */
export function xT(x: number, y: number): number {
  const col = clamp(Math.floor((x / PITCH_LENGTH) * 12), 0, 11);
  const row = clamp(Math.floor((y / PITCH_WIDTH) * 8), 0, 7);
  return XT_GRID[row][col];
}

/** Progression from xT: log scale, threat ×10 (own third → edge of the box) = 1. */
export function xtGain(from: number, to: number): number {
  return from > 0 && to > from ? clamp(Math.log(to / from) / Math.log(10)) : 0;
}

// ---------------------------------------------------------------------------
// Geometry: lanes, bands, resampling

export const HALFWAY = PITCH_LENGTH / 2;
export const OWN_THIRD = 35;
export const FINAL_THIRD = 70;
const BOX_DEPTH = 16.5;
const BOX_HALF = 20.16;
const MID_Y = PITCH_WIDTH / 2;

/** Corridor 0..14: depth band (own, middle, final third) × 5 lanes across (left to right of the team attacking right). */
export function corridor(x: number, y: number): number {
  const band = x < OWN_THIRD ? 0 : x < FINAL_THIRD ? 1 : 2;
  const lane = clamp(Math.floor((y / PITCH_WIDTH) * 5), 0, 4);
  return band * 5 + lane;
}

/** The path resampled to `n` points evenly spaced in time (linear between samples). */
export function resample(path: readonly { t: number; x: number; y: number }[], n = 10): Pt[] {
  if (!path.length) return [];
  if (path.length === 1) return Array.from({ length: n }, () => [path[0].x, path[0].y] as Pt);
  const a = path[0].t;
  const b = path[path.length - 1].t;
  const out: Pt[] = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = a + ((b - a) * i) / (n - 1);
    while (j < path.length - 2 && path[j + 1].t < t) j++;
    const p = path[j];
    const q = path[j + 1];
    const f = q.t > p.t ? clamp((t - p.t) / (q.t - p.t)) : 0;
    out.push([p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f]);
  }
  return out;
}

/** Corridors crossed, consecutive repeats dropped. */
export function corridors(path: readonly { x: number; y: number }[]): number[] {
  const out: number[] = [];
  for (const p of path) {
    const c = corridor(p.x, p.y);
    if (out[out.length - 1] !== c) out.push(c);
  }
  return out;
}

/** Edit distance of two sequences, divided by the longer length (0 same, 1 nothing in common). */
export function sequenceDistance(a: readonly number[], b: readonly number[]): number {
  if (!a.length && !b.length) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = keep;
    }
  }
  return prev[b.length] / Math.max(a.length, b.length);
}

// ---------------------------------------------------------------------------
// Assignment

/**
 * Minimum-cost assignment of a square cost matrix (Hungarian algorithm with potentials, O(n³)):
 * result[row] = column.
 */
export function hungarian(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0); // p[col] = row (1-based), 0 = free
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= n; j++) if (p[j]) out[p[j] - 1] = j - 1;
  return out;
}

/** Players (fewer or as many as the roles) to roles: role → index of the player, or -1. */
export function assignRoles(players: readonly Pt[], roles: readonly Pt[]): number[] {
  const n = Math.max(players.length, roles.length);
  const cost = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i < players.length && j < roles.length ? (players[i][0] - roles[j][0]) ** 2 + (players[i][1] - roles[j][1]) ** 2 : 0)),
  );
  const rowToCol = hungarian(cost);
  const out = new Array<number>(roles.length).fill(-1);
  rowToCol.forEach((col, row) => {
    if (row < players.length && col < roles.length) out[col] = row;
  });
  return out;
}

const centred = (pts: readonly Pt[]): Pt[] => {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return pts.map((p) => [p[0] - cx, p[1] - cy]);
};

// ---------------------------------------------------------------------------
// Codes

export interface CodeOf {
  /** Same key = same code, from the analysed team's side. */
  key: string;
  /** The code's id (attack or defense slot, or the event's code). */
  code: string;
  /** The team doing what the code says. */
  actor: TeamSide;
  /** The team on the ball. */
  possessor: TeamSide;
  /** The code describes the team without the ball (pressing, blocks…). */
  defensive: boolean;
  setPiece: boolean;
}

const other = (s: TeamSide): TeamSide => (s === "home" ? "away" : "home");

/** Which code a tag is, read like perspective.readEvent (the analysed team's slot first). Null: nothing to rank. */
export function codeOf(ev: TagEvent, team: TeamSide): CodeOf | null {
  if (!ev.owner) return null;
  const owner = ev.owner;
  const tail = (actor: TeamSide) => (actor === team ? "o" : "x");
  if (ev.kind === "event") return { key: `ev:${ev.code}:${tail(owner)}`, code: ev.code, actor: owner, possessor: owner, defensive: false, setPiece: false };
  if (ev.kind !== "moment") return null;
  if (ev.moment === "palla_inattiva") {
    return { key: `mo:palla_inattiva:${ev.attack_phase}:${tail(owner)}`, code: ev.attack_phase, actor: owner, possessor: owner, defensive: false, setPiece: true };
  }
  if (ev.moment !== "possesso" && ev.moment !== "transizione") return null;
  const attack = { code: ev.attack_phase, actor: owner, defensive: false };
  const defense = { code: ev.defense_phase, actor: other(owner), defensive: true };
  const [first, second] = owner === team ? [attack, defense] : [defense, attack];
  const pick = first.code ? first : second.code ? second : null;
  if (!pick) return null;
  return { key: `mo:${ev.moment}:${pick.code}:${tail(pick.actor)}`, code: pick.code, actor: pick.actor, possessor: owner, defensive: pick.defensive, setPiece: false };
}

// ---------------------------------------------------------------------------
// Features

export type OutcomeKind =
  | "gol" | "tiro" | "area" | "ultimo_terzo" | "meta_campo" | "fallo" | "palla_lunga" | "tenuta" | "persa_centrocampo" | "persa_dietro" | "sconosciuto"
  | "pi_primo_contatto" | "pi_seconda_palla" | "pi_respinta" | "pi_contropiede";

export const OUTCOME_TEXT: Record<OutcomeKind, string> = {
  gol: "gol",
  tiro: "tiro",
  area: "ingresso in area",
  ultimo_terzo: "ultimo terzo con la palla",
  meta_campo: "metà campo superata",
  fallo: "fallo subito",
  palla_lunga: "costretti alla palla lunga",
  tenuta: "palla tenuta dietro",
  persa_centrocampo: "persa nel terzo centrale",
  persa_dietro: "perdita pericolosa",
  sconosciuto: "esito non letto",
  pi_primo_contatto: "primo contatto vinto",
  pi_seconda_palla: "seconda palla vinta",
  pi_respinta: "respinta dalla difesa",
  pi_contropiede: "contropiede subito",
};

export function outcomeValue(kind: OutcomeKind, S: RankingSettings): number | null {
  switch (kind) {
    case "gol":
    case "tiro":
      return S.outShot;
    case "area":
      return S.outBox;
    case "ultimo_terzo":
      return S.outFinalThird;
    case "meta_campo":
      return S.outHalfway;
    case "fallo":
      return S.outFoul;
    case "palla_lunga":
      return S.outLongBall;
    case "tenuta":
      return S.outKept;
    case "persa_centrocampo":
      return S.outLostMiddle;
    case "persa_dietro":
      return S.outLostOwn;
    case "pi_primo_contatto":
      return S.outSetFirst;
    case "pi_seconda_palla":
      return S.outSetSecond;
    case "pi_respinta":
      return S.outSetCleared;
    case "pi_contropiede":
      return S.outSetCounter;
    default:
      return null;
  }
}

/** What happened, from the team on the ball. */
export interface OutcomeEvidence {
  goal: boolean;
  shot: boolean;
  box: boolean;
  finalThird: boolean;
  halfway: boolean;
  foul: boolean;
  longBall: boolean;
  /** Where the ball was lost (m from the own goal of the team on the ball), null if not lost. */
  lostAt: number | null;
  lost: boolean;
  /** Anything known (ball seen or the analyst's tags). */
  known: boolean;
}

/** The outcome table: the best thing reached, else how the ball was lost. */
export function outcomeKind(e: OutcomeEvidence): OutcomeKind {
  if (e.goal) return "gol";
  if (e.shot) return "tiro";
  if (e.box) return "area";
  if (e.finalThird) return "ultimo_terzo";
  if (e.halfway) return "meta_campo";
  if (e.foul) return "fallo";
  if (e.longBall) return "palla_lunga";
  if (e.lost) return (e.lostAt ?? HALFWAY) < OWN_THIRD ? "persa_dietro" : "persa_centrocampo";
  return e.known ? "tenuta" : "sconosciuto";
}

export interface Traits {
  /** Players in the first line (2..5). */
  back: number;
  /** Three in the first line with a team that defends with four: the holding midfielder between the centre-backs. */
  pivotDrop: boolean;
  /** Deepest player on each flank, metres ahead of the deepest player of the team. */
  leftBack: number | null;
  rightBack: number | null;
  width: number;
  length: number;
}

export type SetPieceKind = "corner" | "punizione" | "rimessa_laterale";
export type DeliveryZone = "corto" | "primo_palo" | "centro" | "secondo_palo" | "limite" | "lungo" | "indietro";
type Contact = "att" | "def";

/** A corner, free kick or throw-in, from the team taking it (attacking left → right). */
export interface SetPieceFeatures {
  kind: SetPieceKind;
  /** The kick (video time): the ball leaving the spot, else the tag's instant. */
  kickAt: number;
  /** Where it is taken from: 0 left, 1 centre (free kicks), 2 right; null if the ball is not seen there. */
  side: 0 | 1 | 2 | null;
  /** Where the ball goes in the first setFlightS seconds. */
  zone: DeliveryZone | null;
  /** Outfield players in the box and within 10 m of it, at the kick. */
  attBox: number | null;
  defBox: number | null;
  attEdge: number | null;
  defEdge: number | null;
  /** Defenders in the box standing still before the kick (zona) or following an attacker (uomo). */
  marking: "zona" | "uomo" | "mista" | null;
  firstContact: Contact | null;
  secondBall: Contact | null;
  /** The defending team carried the ball past halfway within the consequences. */
  counter: boolean;
  /** After a touch of the taking team the ball went fast to the goal mouth: a shot, even if nobody tagged it. */
  struck: boolean;
}

export interface ClipFeatures {
  id: string;
  sourceId: string;
  matchId: string;
  start: number;
  end: number;
  actor: TeamSide;
  possessor: TeamSide;
  defensive: boolean;
  setPiece: boolean;
  /** The actor is the analysed team («nostro» / «loro» in the descriptions). */
  own: boolean;
  /** Corner, free kick, throw-in: the delivery and the box (null for every other code). */
  setPlay: SetPieceFeatures | null;
  /**
   * False when the clip was read without a pre-analysis: only the analyst's tags say how it ended (absent = read
   * from the tracking, as every clip was before November 2026).
   */
  tracked?: boolean;
  /** Ball route (10 points) and corridors, attack left → right; null if the ball is hardly seen. */
  route: Pt[] | null;
  lanes: number[] | null;
  /**
   * How the action starts: the route of the first openingS seconds (5 points) and its corridors. This, with the
   * structure and the pressure, is what two clips are compared on. Absent on clips read before November 2026.
   */
  opening?: Pt[] | null;
  openingLanes?: number[] | null;
  /** Lane where the ball left the own third (or at the end): 0 left, 1 centre, 2 right. */
  exit: 0 | 1 | 2 | null;
  /** Outfield players of the team on the ball, centred, in the order of the code's roles (null = not seen). */
  roles: (Pt | null)[] | null;
  /** The same players as seen (absolute, attack left → right), for the traits. */
  players: Pt[] | null;
  traits: Traits | null;
  /** Opponents in the first pressZoneM m of the half of the team on the ball, and how spread across (m). */
  pressure: number | null;
  pressureSpread: number | null;
  startX: number | null;
  evidence: OutcomeEvidence;
  outcome: OutcomeKind;
  /** Outcome value of the team on the ball (table), null if unknown. */
  outcomeValue: number | null;
  /** Analyst's tags decided the outcome (else the AI's reading of the ball). */
  outcomeByAnalyst: boolean;
  progression: number | null;
  bypassed: number | null;
  duration: number;
  changes: number;
  /** Effectiveness for the actor (0..1); null when nothing is known. */
  E: number | null;
  /** E minus the median E of the code's clips facing the same pressure (difficulty correction). */
  residual: number | null;
  /** What could not be compared, in words. */
  missing: string[];
}

export interface RankingSource {
  /** The analysis (one video). */
  id: string;
  /** The match it belongs to: recurrence counts matches. */
  matchId: string;
  /** The pre-analysis of the video; null when there is none yet: the clips are then read from the tags alone. */
  data: AnalysisData | null;
  map: TeamMap;
  /** The analysed team. */
  team: TeamSide;
  /** Tags to rank. */
  tags: TagEvent[];
  /** Other tags of the same video (the analyst's, imported ones): outcome evidence (tiro, gol, ingresso_area, fallo…). */
  context?: TagEvent[];
  /**
   * The rules of this match (ruleProfiles.effectiveRules): possessions, stoppages and the AI's shots and entries
   * into the box are read with them, as the proposals of the same match are. None = the defaults.
   */
  rules?: Partial<PhaseRules>;
}

interface SourceCtx {
  src: RankingSource & { data: AnalysisData };
  dir: Record<TeamSide, Dir>;
  ball: { t: number; x: number; y: number }[];
  poss: Possession[];
  stops: [number, number][];
  /** AI ball events (shots, entries into the box), only when the analyst tagged none of them. */
  aiEvents: TagEvent[] | null;
  backline: Record<TeamSide, number | null>;
  evidence: TagEvent[];
}

const PLAY = new Set(["campo_largo", "campo_medio"]);
const turn = (x: number, y: number, dir: Dir): Pt => (dir === "right" ? [x, y] : [PITCH_LENGTH - x, PITCH_WIDTH - y]);
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
/** Players within this depth (m) of the deepest one make the first line. */
const LINE_M = 6;
/** A full-back this far (m) ahead of the deepest player is high, this close is low. */
const HIGH_BACK_M = 15;
const LOW_BACK_M = 7;
/** Flanks for the full-backs: within this distance (m) of a touchline. */
const FLANK_M = 20;

function sourceCtx(src: RankingSource & { data: AnalysisData }): SourceCtx {
  const { data, map } = src;
  const dir = { home: attackDirection(data, map, "home"), away: attackDirection(data, map, "away") };
  const ball = plausible(data.samples.flatMap((s) => (s.ball?.[3] && PLAY.has(s.shot) ? [{ t: s.t, x: s.ball[3][0], y: s.ball[3][1] }] : [])));
  const ctx = { data, map, videoId: src.id, names: { home: "", away: "" }, rules: src.rules };
  const poss = possessions(ctx);
  const evidence = (src.context ?? []).filter((e) => e.status !== "rejected" && e.kind === "event");
  const analystEvents = evidence.some((e) => e.code === "tiro" || e.code === "gol" || e.code === "ingresso_area");
  const aiEvents = analystEvents ? null : ballEvents(ctx, dir, poss).filter((e) => e.code === "tiro" || e.code === "ingresso_area");
  const sc: SourceCtx = { src, dir, ball, poss, stops: stoppages(data, src.rules), aiEvents, backline: { home: null, away: null }, evidence };
  sc.backline = { home: baseline(sc, "home"), away: baseline(sc, "away") };
  return sc;
}

/** Players of the first line of a team without the ball over the match (median): 4 for a back four. */
function baseline(sc: SourceCtx, side: TeamSide): number | null {
  const counts: number[] = [];
  let last = -Infinity;
  for (const p of sc.poss) {
    if (p.side === side) continue;
    const [a, b] = span(sc.src.data.samples, p.start, p.end);
    for (let i = a; i < b; i++) {
      const s = sc.src.data.samples[i];
      if (s.t - last < 2 || !PLAY.has(s.shot)) continue;
      const pts = s.objs.filter((o) => o[1] === 0 && o[7] && sideOf(o, sc.src.map) === side).map((o) => turn(o[7]![0], o[7]![1], sc.dir[side]));
      if (pts.length < 9) continue;
      last = s.t;
      counts.push(firstLine(pts).length);
    }
  }
  return counts.length >= 5 ? Math.round(median(counts)) : null;
}

function firstLine(pts: readonly Pt[]): Pt[] {
  const x0 = Math.min(...pts.map((p) => p[0]));
  return pts.filter((p) => p[0] <= x0 + LINE_M);
}

/**
 * A track that ends and one of the same team that starts within MERGE_GAP_S, no further than MERGE_M from where the
 * first was last seen: the same player with a new id (in a video pre-analysis a track lasts a few seconds).
 */
const MERGE_M = 3;
const MERGE_GAP_S = 0.7;

interface SeenPlayer {
  /** Every track id he had in the window. */
  ids: number[];
  /** Mean position (pitch coordinates as in the analysis) and samples seen. */
  x: number;
  y: number;
  n: number;
}

/**
 * The outfield players of `side` seen in [a, b]: one entry per player, not per track. Counting tracks gave a player
 * whose id changed in the window twice (measured on open tracking with ids broken as in a video: about one
 * attacker and two defenders too many in the box at a corner).
 */
function seenPlayers(sc: SourceCtx, side: TeamSide, a: number, b: number): SeenPlayer[] {
  interface Track { id: number; sx: number; sy: number; n: number; firstT: number; first: Pt; lastT: number; last: Pt; into: Track | null }
  const tracks = new Map<number, Track>();
  const [i0, i1] = span(sc.src.data.samples, a, b);
  for (let i = i0; i < i1; i++) {
    const s = sc.src.data.samples[i];
    if (!PLAY.has(s.shot)) continue;
    for (const o of s.objs) {
      if (o[1] !== 0 || !o[7] || sideOf(o, sc.src.map) !== side) continue;
      const cur = tracks.get(o[0]);
      if (!cur) tracks.set(o[0], { id: o[0], sx: o[7][0], sy: o[7][1], n: 1, firstT: s.t, first: o[7], lastT: s.t, last: o[7], into: null });
      else {
        cur.sx += o[7][0];
        cur.sy += o[7][1];
        cur.n++;
        cur.lastT = s.t;
        cur.last = o[7];
      }
    }
  }
  // In the order they start, each new track continues the closest one that has just ended (and that nobody continued).
  const list = [...tracks.values()].sort((p, q) => p.firstT - q.firstT || p.id - q.id);
  const taken = new Set<Track>();
  const continues = new Set<Track>();
  for (const t of list) {
    let best: Track | null = null;
    let bestD = MERGE_M;
    for (const e of list) {
      if (e === t || taken.has(e) || e.lastT >= t.firstT || t.firstT - e.lastT > MERGE_GAP_S) continue;
      const d = Math.hypot(e.last[0] - t.first[0], e.last[1] - t.first[1]);
      if (d <= bestD) {
        best = e;
        bestD = d;
      }
    }
    if (best) {
      taken.add(best);
      continues.add(t);
      best.into = t;
    }
  }
  const out: SeenPlayer[] = [];
  for (const t of list) {
    if (continues.has(t)) continue; // not the start of a chain
    const p: SeenPlayer = { ids: [], x: 0, y: 0, n: 0 };
    for (let c: Track | null = t; c; c = c.into) {
      p.ids.push(c.id);
      p.x += c.sx;
      p.y += c.sy;
      p.n += c.n;
    }
    p.x /= p.n;
    p.y /= p.n;
    out.push(p);
  }
  return out;
}

/** Outfield players of `side` averaged over [a, b], the 10 seen most, in the frame of `dir` (that team attacking left → right). */
function playersAt(sc: SourceCtx, side: TeamSide, a: number, b: number, dir: Dir = sc.dir[side]): Pt[] {
  return seenPlayers(sc, side, a, b)
    .sort((p, q) => q.n - p.n || p.ids[0] - q.ids[0])
    .slice(0, 10)
    .map((p) => turn(p.x, p.y, dir));
}

function ballNear(sc: SourceCtx, t: number, within = 1): { t: number; x: number; y: number } | null {
  const [i, j] = span(sc.ball, t - within, t + within);
  let best: { t: number; x: number; y: number } | null = null;
  for (let k = i; k < j; k++) if (!best || Math.abs(sc.ball[k].t - t) < Math.abs(best.t - t)) best = sc.ball[k];
  return best;
}

export function traitsOf(players: readonly Pt[], baselineBack: number | null): Traits {
  const line = firstLine(players);
  const x0 = Math.min(...players.map((p) => p[0]));
  const back = clamp(line.length, 2, 5);
  const flank = (left: boolean) => {
    const wide = players.filter((p) => (left ? p[1] < FLANK_M : p[1] > PITCH_WIDTH - FLANK_M));
    return wide.length ? Math.min(...wide.map((p) => p[0])) - x0 : null;
  };
  const leftBack = flank(true);
  const rightBack = flank(false);
  const ys = line.map((p) => p[1]);
  const central = ys.length === 3 && Math.max(...ys) - Math.min(...ys) <= 45 && ys.every((y) => y > 8 && y < PITCH_WIDTH - 8);
  const xs = players.map((p) => p[0]);
  const yAll = players.map((p) => p[1]);
  return {
    back,
    pivotDrop: back === 3 && central && (baselineBack ?? 4) >= 4,
    leftBack,
    rightBack,
    width: Math.max(...yAll) - Math.min(...yAll),
    length: Math.max(...xs) - Math.min(...xs),
  };
}

const LANE_NAMES = ["a sinistra", "centrale", "a destra"];
/** Points of the opening route (the first openingS seconds). */
const OPENING_POINTS = 5;

function laneOf(y: number): 0 | 1 | 2 {
  return y < PITCH_WIDTH / 3 ? 0 : y > (2 * PITCH_WIDTH) / 3 ? 2 : 1;
}

/** The features of one clip (see the header). */
function clipFeatures(sc: SourceCtx, ev: TagEvent, code: CodeOf, S: RankingSettings): ClipFeatures {
  const { possessor } = code;
  const them = other(possessor);
  const d = sc.dir[possessor];
  const start = ev.start;
  const horizon = start + S.windowS + S.consequenceS;
  const missing: string[] = [];
  const norm = (b: { t: number; x: number; y: number }) => {
    const [x, y] = turn(b.x, b.y, d);
    return { t: b.t, x, y };
  };
  const [bi, bj] = span(sc.ball, start - 0.5, horizon);
  const path = sc.ball.slice(bi, bj).map(norm);
  const first = path.find((b) => b.t <= start + 1.5) ?? null;
  const startX = first?.x ?? null;

  // The ball lost: the other team's next possession; play stopped: a stoppage starting after the clip did.
  const loss = sc.poss.find((p) => p.side === them && p.start > start + 1 && p.start <= horizon)?.start ?? null;
  const stop = sc.stops.find(([a]) => a > start + 1 && a < horizon)?.[0] ?? null;
  const halfT = startX !== null && startX < HALFWAY ? path.find((b) => b.t > start && b.x >= HALFWAY)?.t ?? null : null;
  const actionEnd = Math.max(start + 1, Math.min(start + S.windowS, loss ?? Infinity, halfT ?? Infinity, stop ?? Infinity));
  const consEnd = Math.max(actionEnd, Math.min(actionEnd + S.consequenceS, loss ?? Infinity, stop ?? Infinity));
  const action = path.filter((b) => b.t >= start - 0.5 && b.t <= actionEnd);
  const outcomePath = path.filter((b) => b.t >= start - 0.5 && b.t <= consEnd);

  // Route.
  let route: Pt[] | null = null;
  let lanes: number[] | null = null;
  let exit: 0 | 1 | 2 | null = null;
  let opening: Pt[] | null = null;
  let openingLanes: number[] | null = null;
  if (action.length >= 3 && !code.setPiece) {
    route = resample(action, 10);
    lanes = corridors(action);
    const out = outcomePath.find((b) => b.x >= OWN_THIRD) ?? action[action.length - 1];
    exit = laneOf(out.y);
    const first = action.filter((b) => b.t <= start + S.openingS);
    if (first.length >= 2) {
      opening = resample(first, OPENING_POINTS);
      openingLanes = corridors(first);
    }
  }
  if (!opening && !code.setPiece) missing.push("percorso della palla");

  // Structure and pressure at the start.
  let players: Pt[] | null = null;
  let traits: Traits | null = null;
  const seen = playersAt(sc, possessor, start, start + 1);
  if (!code.setPiece && seen.length >= S.minPlayers) {
    players = seen;
    traits = traitsOf(seen, sc.backline[possessor]);
  } else if (!code.setPiece) missing.push("struttura (pochi giocatori visti)");
  const opp = playersAt(sc, them, start, start + 2, d);
  const pressing = opp.filter((p) => p[0] < S.pressZoneM);
  const pressure = opp.length >= 6 ? pressing.length : null;
  const pressureSpread = pressing.length >= 2 ? Math.max(...pressing.map((p) => p[1])) - Math.min(...pressing.map((p) => p[1])) : null;

  // Outcome: the analyst's tags first, then the ball as the AI read it.
  const kept = (t: number) => loss === null || loss - t >= 2 || t >= consEnd;
  const evAt = (e: TagEvent) => e.at ?? e.start;
  const inWin = (e: TagEvent) => e.id !== ev.id && evAt(e) >= start - 1 && evAt(e) <= consEnd + 1;
  const tagged = sc.evidence.filter(inWin);
  const by = (codeId: string, side: TeamSide) => tagged.some((e) => e.code === codeId && e.owner === side);
  const label = outcomeLabel(ev);
  const ai = (sc.aiEvents ?? []).filter((e) => e.owner === possessor && evAt(e) >= start - 1 && evAt(e) <= consEnd);
  const evidence: OutcomeEvidence = {
    goal: by("gol", possessor) || label === "gol",
    shot: by("tiro", possessor) || by("occasione", possessor) || label === "tiro" || ai.some((e) => e.code === "tiro"),
    box: by("ingresso_area", possessor) || label === "ingresso_area" || ai.some((e) => e.code === "ingresso_area") ||
      outcomePath.some((b) => kept(b.t) && b.x >= PITCH_LENGTH - BOX_DEPTH && Math.abs(b.y - MID_Y) <= BOX_HALF),
    finalThird: by("cross", possessor) || outcomePath.some((b) => kept(b.t) && b.x >= FINAL_THIRD),
    halfway: outcomePath.some((b) => kept(b.t) && b.x >= HALFWAY),
    foul: by("fallo", them) || label === "pi_conquistata",
    longBall: false,
    lost: (loss !== null && loss <= consEnd) || label === "palla_persa" || label === "persa_subito",
    lostAt: null,
    known: outcomePath.length >= 2 || tagged.length > 0 || !!label,
  };
  const outcomeByAnalyst = tagged.length > 0 || !!label;
  if (evidence.lost) {
    const at = loss !== null ? ballNear(sc, loss, 1.5) : null;
    evidence.lostAt = at ? turn(at.x, at.y, d)[0] : outcomePath.length ? outcomePath[outcomePath.length - 1].x : null;
  }
  // Forced long: 30 m forward in under 3 s from the own half, and the ball gone within 6 s.
  if (loss !== null && loss <= consEnd) {
    outer: for (let i = 0; i < action.length; i++) {
      if (action[i].x >= HALFWAY) continue;
      for (let j = i + 1; j < outcomePath.length && outcomePath[j].t - action[i].t <= 3; j++) {
        if (outcomePath[j].x - action[i].x >= 30 && loss - outcomePath[j].t <= 6) {
          evidence.longBall = true;
          break outer;
        }
      }
    }
  }
  let kind = outcomeKind(evidence);
  let byAnalyst = outcomeByAnalyst;

  // Corner, free kick, throw-in: the delivery, the box and who gets to the ball decide the outcome.
  let setPlay: SetPieceFeatures | null = null;
  if (code.setPiece && SET_KINDS.has(code.code)) {
    setPlay = setPieceFeatures(sc, ev, code, S);
    const k = setPlay.kickAt;
    const near = (e: TagEvent) => e.id !== ev.id && e.owner === possessor && evAt(e) >= k - 1 && evAt(e) <= k + S.setShotS + 1;
    const tag = (codeId: string) => sc.evidence.some((e) => e.code === codeId && near(e));
    const aiShot = (sc.aiEvents ?? []).some((e) => e.code === "tiro" && e.owner === possessor && evAt(e) >= k && evAt(e) <= k + S.setShotS);
    const goal = tag("gol") || label === "gol";
    const shot = tag("tiro") || tag("occasione") || label === "tiro" || aiShot || setPlay.struck;
    kind = setOutcome(setPlay, goal, shot, label);
    byAnalyst = tag("gol") || tag("tiro") || tag("occasione") || !!label;
    if (!setPlay.zone) missing.push("battuta (palla non vista)");
    if (setPlay.attBox === null || setPlay.defBox === null) missing.push("giocatori in area");
  }

  // Progression (xT on a log scale, and forward speed) and opponents bypassed, over the action.
  let progression: number | null = null;
  let bypassed: number | null = null;
  if (first && outcomePath.length >= 2) {
    const reach = outcomePath.filter((b) => kept(b.t));
    const best = Math.max(...reach.map((b) => xT(b.x, b.y)));
    const forward = Math.max(...action.map((b) => b.x)) - first.x;
    progression = 0.7 * xtGain(xT(first.x, first.y), best) + 0.3 * clamp(forward / (actionEnd - start) / 4);
    const endBall = ballNear(sc, actionEnd, 1);
    if (endBall && opp.length >= 6) {
      const later = playersAt(sc, them, actionEnd - 0.6, actionEnd + 0.4, d);
      const eb = turn(endBall.x, endBall.y, d);
      const ahead = (pts: Pt[], x: number) => pts.filter((p) => p[0] > x).length;
      if (later.length >= 6) bypassed = clamp((ahead(opp, first.x) - ahead(later, eb[0])) / 6);
    }
  }
  if (bypassed === null && !code.setPiece) missing.push("avversari superati");

  const changes = sc.poss.filter((p) => p.start > start && p.start <= consEnd).length;
  return evaluate({
    id: ev.id, sourceId: sc.src.id, matchId: sc.src.matchId, start, end: ev.end,
    actor: code.actor, possessor, defensive: code.defensive, setPiece: code.setPiece, own: code.actor === sc.src.team, setPlay,
    tracked: true, route, lanes, opening, openingLanes, exit, roles: null, players, traits, pressure, pressureSpread, startX,
    evidence, outcome: kind, outcomeValue: null, outcomeByAnalyst: byAnalyst, progression, bypassed,
    duration: Math.round((actionEnd - start) * 10) / 10, changes, E: null, residual: null, missing,
  }, S);
}

/** The «Esito» the analyst gave the tag itself (any of the three groups of the codebook), "" if none. */
function outcomeLabel(ev: TagEvent): string {
  return String(ev.labels.esito ?? ev.labels.esito_tr ?? ev.labels.esito_pi ?? "");
}

/** After a clip without a pre-analysis, the analyst's events count up to this long after its end (s). */
const UNTRACKED_TAIL_S = 3;

/**
 * A clip of a video without a pre-analysis: nothing of how it starts or develops can be read. What is left is how it
 * ended according to the analyst's own tags: the events tagged inside the clip or just after it (gol, tiro, grande
 * occasione, ingresso in area, cross, fallo subito) and the tag's «Esito» label.
 */
function untrackedFeatures(src: RankingSource, ev: TagEvent, code: CodeOf, S: RankingSettings): ClipFeatures {
  const { possessor } = code;
  const them = other(possessor);
  const evAt = (e: TagEvent) => e.at ?? e.start;
  const tagged = (src.context ?? []).filter((e) => e.status !== "rejected" && e.kind === "event" && e.id !== ev.id && evAt(e) >= ev.start - 1 && evAt(e) <= ev.end + UNTRACKED_TAIL_S);
  const by = (codeId: string, side: TeamSide) => tagged.some((e) => e.code === codeId && e.owner === side);
  const label = outcomeLabel(ev);
  const evidence: OutcomeEvidence = {
    goal: by("gol", possessor) || label === "gol",
    shot: by("tiro", possessor) || by("occasione", possessor) || label === "tiro",
    box: by("ingresso_area", possessor) || label === "ingresso_area",
    finalThird: by("cross", possessor),
    halfway: false,
    foul: by("fallo", them) || label === "pi_conquistata",
    longBall: false,
    lost: label === "palla_persa" || label === "persa_subito",
    lostAt: null,
    // «Tenuta» needs the ball: without it only what the tags say is an outcome.
    known: false,
  };
  let kind = outcomeKind(evidence);
  if (code.setPiece && SET_KINDS.has(code.code)) kind = setOutcome({ firstContact: null, secondBall: null, counter: false }, evidence.goal, evidence.shot, label);
  return evaluate({
    id: ev.id, sourceId: src.id, matchId: src.matchId, start: ev.start, end: ev.end,
    actor: code.actor, possessor, defensive: code.defensive, setPiece: code.setPiece, own: code.actor === src.team, setPlay: null,
    tracked: false, route: null, lanes: null, opening: null, openingLanes: null, exit: null, roles: null, players: null, traits: null, pressure: null, pressureSpread: null, startX: null,
    evidence, outcome: kind, outcomeValue: null, outcomeByAnalyst: kind !== "sconosciuto", progression: null, bypassed: null,
    duration: Math.round((ev.end - ev.start) * 10) / 10, changes: 0, E: null, residual: null, missing: [],
  }, S);
}

/**
 * Outcome value and effectiveness of a clip from the settings' tables. Features are kept between runs (the other
 * matches of the team are read once): with this they follow the weights of the moment.
 */
export function evaluate(c: ClipFeatures, S: RankingSettings): ClipFeatures {
  const o = outcomeValue(c.outcome, S);
  c.outcomeValue = o;
  c.E = null;
  if (o !== null) {
    const parts: [number, number][] = [[S.outcomeShare, o]];
    if (!c.setPlay) {
      if (c.progression !== null) parts.push([S.progressionShare, c.progression]);
      if (c.bypassed !== null) parts.push([S.bypassShare, c.bypassed]);
    }
    const w = parts.reduce((s, [a]) => s + a, 0);
    const e = w > 0 ? parts.reduce((s, [a, v]) => s + a * v, 0) / w : o;
    c.E = Math.round((c.defensive ? 1 - e : e) * 1000) / 1000;
  }
  return c;
}

/** What the features read from the analysis depend on: the same key = the kept features are still good. */
export function featureKey(settings?: unknown): string {
  const S = mergeRanking(settings);
  return [S.windowS, S.consequenceS, S.openingS, S.pressZoneM, S.minPlayers, S.setShotS, S.setFlightS].join("|");
}

// ---------------------------------------------------------------------------
// Set pieces

const SET_KINDS = new Set<string>(["corner", "punizione", "rimessa_laterale"]);
/** The ball leaves the spot at this speed (m/s) or more. */
const KICK_MS = 7;
/** A player this close (m) to a ball that slows down or changes direction touched it. */
const CONTACT_M = 2.5;
/** «Al limite»: within this distance (m) of the box. */
const EDGE_M = 10;
/** Near and far post: this far (m) from the middle of the goal. */
const POST_M = 3;
/** A delivery shorter than this (m) is short. */
const SHORT_M = 15;
/** A ball struck toward goal ends within this distance (m) of the middle of the goal. */
const GOAL_MOUTH_M = 6;

const inBox = (p: Pt) => p[0] >= PITCH_LENGTH - BOX_DEPTH && Math.abs(p[1] - MID_Y) <= BOX_HALF;
const atEdge = (p: Pt) => !inBox(p) && p[0] >= PITCH_LENGTH - BOX_DEPTH - EDGE_M && Math.abs(p[1] - MID_Y) <= BOX_HALF + EDGE_M;

interface Placed { ids: number[]; at: Pt }

/** The outfield players of `side` over [a, b] (one per player: seenPlayers), in the frame of `dir`. */
function placedAt(sc: SourceCtx, side: TeamSide, a: number, b: number, dir: Dir): Placed[] {
  return seenPlayers(sc, side, a, b).map((p) => ({ ids: p.ids, at: turn(p.x, p.y, dir) }));
}

/** A player of `now` a moment earlier: by his track when it is the same, else whoever of `before` was closest to him (within FOLLOW_MAX_M). */
const FOLLOW_MAX_M = 8;
function earlier(p: Placed, before: Placed[], now: Placed[]): Pt | null {
  const same = before.find((q) => q.ids.some((id) => p.ids.includes(id)));
  if (same) return same.at;
  // His track is new: among those of before that nobody of now continues.
  let best: Pt | null = null;
  let bestD = FOLLOW_MAX_M;
  for (const q of before) {
    if (now.some((r) => r !== p && r.ids.some((id) => q.ids.includes(id)))) continue;
    const d = Math.hypot(q.at[0] - p.at[0], q.at[1] - p.at[1]);
    if (d <= bestD) {
      best = q.at;
      bestD = d;
    }
  }
  return best;
}

interface Touched { t: number; side: TeamSide; track: number; x: number; y: number }

/**
 * Who touches the ball in [a, b]: a player within CONTACT_M of a ball that is slow, slows down, speeds up or changes
 * direction there (a cross flying over a player's head keeps its course and is not a touch). `away` = the ball must
 * be this far from that point (the kick: the taker is not a contact).
 */
function contacts(sc: SourceCtx, a: number, b: number, away: { x: number; y: number } | null): Touched[] {
  const samples = sc.src.data.samples;
  const [i0, i1] = span(samples, a - 0.6, b + 0.6);
  const seen = [];
  for (let i = i0; i < i1; i++) {
    const s = samples[i];
    const p = s.ball?.[3];
    if (p && PLAY.has(s.shot)) seen.push({ t: s.t, x: p[0], y: p[1], objs: s.objs });
  }
  const out: Touched[] = [];
  for (let i = 0; i < seen.length; i++) {
    const c = seen[i];
    if (c.t < a || c.t > b) continue;
    if (away ? Math.hypot(c.x - away.x, c.y - away.y) < 4 : c.t < a + 0.5) continue;
    let best: { d: number; side: TeamSide; track: number } | null = null;
    for (const o of c.objs) {
      const side = o[7] && o[1] <= 1 ? sideOf(o, sc.src.map) : null;
      if (!side) continue;
      const d = Math.hypot(o[7]![0] - c.x, o[7]![1] - c.y);
      if (!best || d < best.d) best = { d, side, track: o[0] };
    }
    if (!best || best.d > CONTACT_M) continue;
    const prev = seen[i - 1] && c.t - seen[i - 1].t <= 0.6 ? seen[i - 1] : null;
    const next = seen[i + 1] && seen[i + 1].t - c.t <= 0.6 ? seen[i + 1] : null;
    let touched = !prev || !next;
    if (prev && next) {
      const v1: Pt = [(c.x - prev.x) / (c.t - prev.t), (c.y - prev.y) / (c.t - prev.t)];
      const v2: Pt = [(next.x - c.x) / (next.t - c.t), (next.y - c.y) / (next.t - c.t)];
      const s1 = Math.hypot(v1[0], v1[1]);
      const s2 = Math.hypot(v2[0], v2[1]);
      const cos = s1 > 0 && s2 > 0 ? (v1[0] * v2[0] + v1[1] * v2[1]) / (s1 * s2) : 1;
      touched = s1 < 4 || s2 < 0.6 * s1 || s2 > 1.6 * s1 || cos < 0.9;
    }
    if (!touched) continue;
    const last = out[out.length - 1];
    if (last && last.track === best.track && c.t - last.t <= 0.8) continue;
    out.push({ t: c.t, side: best.side, track: best.track, x: c.x, y: c.y });
  }
  return out;
}

/** Where the delivery goes, seen from where it is taken (near post = the post on the taker's side). */
export function deliveryZone(from: { x: number; y: number }, to: { x: number; y: number }): DeliveryZone {
  if (Math.hypot(to.x - from.x, to.y - from.y) < SHORT_M) return "corto";
  const p: Pt = [to.x, to.y];
  if (inBox(p)) {
    const nearSide = (to.y - MID_Y) * (from.y < MID_Y ? -1 : 1);
    return nearSide > POST_M ? "primo_palo" : nearSide < -POST_M ? "secondo_palo" : "centro";
  }
  if (atEdge(p)) return "limite";
  return to.x < from.x - 5 ? "indietro" : "lungo";
}

const LABEL_ZONE: Record<string, DeliveryZone> = { corta: "corto", primo_palo: "primo_palo", centro: "centro", secondo_palo: "secondo_palo", limite: "limite" };

function setPieceFeatures(sc: SourceCtx, ev: TagEvent, code: CodeOf, S: RankingSettings): SetPieceFeatures {
  const kind = code.code as SetPieceKind;
  const att = code.possessor;
  const def = other(att);
  const d = sc.dir[att];
  // The kick: around the tag's instant when it has one (a one-touch code), else anywhere in the clip.
  const [from, to] = ev.at !== null ? [ev.at - 3, ev.at + 4] : [ev.start - 1, Math.max(ev.end, ev.start + 6)];
  const [bi, bj] = span(sc.ball, from, to + S.consequenceS + 6);
  const path = sc.ball.slice(bi, bj).map((b) => {
    const [x, y] = turn(b.x, b.y, d);
    return { t: b.t, x, y, raw: b };
  });
  const onSpot = (p: { t: number; x: number; y: number }, i: number) => {
    if (kind === "corner") return p.x >= PITCH_LENGTH - 6 && (p.y <= 6 || p.y >= PITCH_WIDTH - 6);
    if (kind === "rimessa_laterale") return p.y <= 3 || p.y >= PITCH_WIDTH - 3;
    // A free kick: the ball was still, or not seen (play stopped) until now.
    const q = path[i - 1];
    return !q || p.t - q.t > 1 || Math.hypot(p.x - q.x, p.y - q.y) / Math.max(0.05, p.t - q.t) < 2;
  };
  let k = -1;
  for (let i = 0; i + 1 < path.length && path[i].t <= to; i++) {
    const dt = path[i + 1].t - path[i].t;
    if (dt <= 0 || dt > 1) continue;
    if (Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y) / dt >= KICK_MS && onSpot(path[i], i)) {
      k = i;
      break;
    }
  }
  const spot = k >= 0 ? path[k] : null;
  const kickAt = spot ? spot.t : ev.at ?? Math.min(ev.end, ev.start + 2);

  const touched = contacts(sc, kickAt + 0.2, kickAt + S.setShotS, spot ? spot.raw : null);
  const first = touched[0] ?? null;
  const second = first ? touched.find((c) => c.t >= first.t + 0.6 && c.track !== first.track) ?? null : null;
  const who = (c: Touched | null): Contact | null => (c ? (c.side === att ? "att" : "def") : null);

  // Where it goes: the first contact when it comes within the flight, else where the ball is at the end of it.
  const flight = path.filter((p) => p.t > kickAt && p.t <= kickAt + S.setFlightS);
  let target: { x: number; y: number } | null = flight.length ? flight[flight.length - 1] : null;
  if (first && first.t <= kickAt + S.setFlightS) {
    const [x, y] = turn(first.x, first.y, d);
    target = { x, y };
  }
  // Seen from where the kick is taken. Not seen leaving its spot: a corner is read from the side the ball first
  // appears on, a free kick or a throw-in from where the ball is at the tag's instant.
  const about = path.find((p) => Math.abs(p.t - kickAt) <= 1) ?? null;
  const origin = spot ?? (kind !== "corner" ? about : flight.length && Math.abs(flight[0].y - MID_Y) > 12 ? { x: PITCH_LENGTH, y: flight[0].y < MID_Y ? 0 : PITCH_WIDTH } : null);
  let side: 0 | 1 | 2 | null = null;
  if (origin) side = kind === "punizione" ? laneOf(origin.y) : origin.y < MID_Y ? 0 : 2;
  const battuta = String(ev.labels.battuta ?? "");
  const zone = LABEL_ZONE[battuta] ?? (origin && target ? deliveryZone(origin, target) : null);

  const attNow = placedAt(sc, att, kickAt - 1, kickAt + 0.2, d);
  const defNow = placedAt(sc, def, kickAt - 1, kickAt + 0.2, d);
  const count = (m: Placed[], where: (p: Pt) => boolean) => (m.length >= 5 ? m.filter((p) => where(p.at)).length : null);

  // Marking: defenders in the box who were already there and stood still, against those who moved with an attacker.
  let marking: SetPieceFeatures["marking"] = null;
  const said = String(ev.labels.marcatura ?? "");
  if (said === "zona" || said === "uomo" || said === "mista") marking = said;
  else {
    const defBefore = placedAt(sc, def, kickAt - 3, kickAt - 2, d);
    const attBefore = placedAt(sc, att, kickAt - 3, kickAt - 2, d);
    const dist = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    let n = 0;
    let follow = 0;
    for (const p of defNow) {
      const now = p.at;
      const before = earlier(p, defBefore, defNow);
      if (!before || !(inBox(now) || atEdge(now))) continue;
      n++;
      if (dist(before, now) < 2) continue;
      for (const q of attNow) {
        const a = q.at;
        const ab = earlier(q, attBefore, attNow);
        if (ab && dist(a, now) <= 3 && dist(ab, before) <= 3.5) {
          follow++;
          break;
        }
      }
    }
    if (n >= 4) marking = follow / n >= 0.5 ? "uomo" : follow / n <= 0.2 ? "zona" : "mista";
  }

  // A counter-attack conceded: from an attacking set piece, the other team has the ball past halfway soon after.
  const attacking = kind === "corner" || (origin?.x ?? 0) >= FINAL_THIRD;
  const counter = attacking && path.some((p) => p.t > kickAt + 1 && p.t <= kickAt + S.consequenceS + 5 && p.x <= HALFWAY - 5 &&
    sc.poss.some((q) => q.side === def && q.start <= p.t && q.end >= p.t));

  // A shot the AI's ball events miss (headers from a cross): after a touch of the taking team, the ball goes fast
  // to the goal mouth.
  const header = touched.find((c) => c.side === att);
  const struck = !!header && path.some((p, i) => {
    const q = path[i - 1];
    if (!q || p.t <= header.t || p.t > kickAt + S.setShotS || p.t - q.t > 0.6) return false;
    return p.x >= PITCH_LENGTH - 2 && Math.abs(p.y - MID_Y) <= GOAL_MOUTH_M && q.x < PITCH_LENGTH - 2 && (p.x - q.x) / (p.t - q.t) >= 6;
  });

  return {
    kind, kickAt, side, zone, struck,
    attBox: count(attNow, inBox), defBox: count(defNow, inBox), attEdge: count(attNow, atEdge), defEdge: count(defNow, atEdge),
    marking, firstContact: who(first), secondBall: who(second), counter,
  };
}

/** The set-piece table: shot or goal, counter-attack conceded, first contact, second ball, cleared. */
export function setOutcome(sp: Pick<SetPieceFeatures, "firstContact" | "secondBall" | "counter">, goal: boolean, shot: boolean, label = ""): OutcomeKind {
  if (goal) return "gol";
  if (shot) return "tiro";
  if (sp.counter) return "pi_contropiede";
  if (sp.firstContact === "att") return "pi_primo_contatto";
  if (sp.secondBall === "att" || label === "seconda_nostra") return "pi_seconda_palla";
  if (sp.firstContact === "def" || label === "seconda_loro" || label === "nessun_pericolo") return "pi_respinta";
  return "sconosciuto";
}

/** The code's average shape (10 roles, centred) and each clip's players in that order. */
export function fitRoles(clips: ClipFeatures[], iterations = 4): Pt[] | null {
  const withPlayers = clips.filter((c) => c.players);
  const seed = withPlayers.find((c) => c.players!.length === 10) ?? withPlayers[0];
  if (!seed) return null;
  let roles = centred(seed.players!);
  while (roles.length < 10) roles.push([0, 0]);
  for (let it = 0; it < iterations; it++) {
    const sum = roles.map(() => [0, 0, 0]);
    for (const c of withPlayers) {
      const pts = centred(c.players!);
      const assign = assignRoles(pts, roles);
      c.roles = assign.map((i) => (i >= 0 ? pts[i] : null));
      c.roles.forEach((p, r) => {
        if (!p) return;
        sum[r][0] += p[0];
        sum[r][1] += p[1];
        sum[r][2] += 1;
      });
    }
    roles = roles.map((old, r) => (sum[r][2] ? [sum[r][0] / sum[r][2], sum[r][1] / sum[r][2]] : old));
  }
  return roles;
}

// ---------------------------------------------------------------------------
// Distance and clustering

export interface PairDistance {
  d: number;
  /** Components compared. */
  parts: ("percorso" | "struttura" | "battuta" | "area")[];
}

/** Routes this far apart on average (the whole route, or its first seconds), shapes 15 m apart: as different as it gets. */
const ROUTE_SCALE_M = 45;
const OPENING_SCALE_M = 30;
const SHAPE_SCALE_M = 15;
/** Pressing players: 4 more is as different as it gets. */
const PRESSURE_SCALE = 4;
/** Players in the box: 4 more or fewer is as different as it gets. */
const BOX_SCALE = 4;

const POSTS: DeliveryZone[] = ["primo_palo", "centro", "secondo_palo"];
/** Neighbouring zones in front of goal are half as different as two unrelated deliveries. */
function zoneDistance(a: DeliveryZone, b: DeliveryZone): number {
  if (a === b) return 0;
  const i = POSTS.indexOf(a);
  const j = POSTS.indexOf(b);
  return i >= 0 && j >= 0 && Math.abs(i - j) === 1 ? 0.5 : 1;
}

export function clipDistance(a: ClipFeatures, b: ClipFeatures, S: RankingSettings): PairDistance {
  const parts: PairDistance["parts"] = [];
  let sum = 0;
  let w = 0;
  if (a.setPlay && b.setPlay) {
    // Set pieces: the delivery (side and zone) as the route, the box (numbers, marking) as the structure.
    const p = a.setPlay;
    const q = b.setPlay;
    if (p.zone && q.zone) {
      const d = 0.4 * (p.side !== null && q.side !== null && p.side !== q.side ? 1 : 0) + 0.6 * zoneDistance(p.zone, q.zone);
      sum += S.routeWeight * d;
      w += S.routeWeight;
      parts.push("battuta");
    }
    const box: number[] = [];
    if (p.attBox !== null && q.attBox !== null) box.push(clamp(Math.abs(p.attBox - q.attBox) / BOX_SCALE));
    if (p.defBox !== null && q.defBox !== null) box.push(clamp(Math.abs(p.defBox - q.defBox) / BOX_SCALE));
    if (p.attEdge !== null && q.attEdge !== null) box.push(clamp(Math.abs(p.attEdge - q.attEdge) / BOX_SCALE));
    if (p.marking && q.marking) box.push(p.marking === q.marking ? 0 : p.marking === "mista" || q.marking === "mista" ? 0.5 : 1);
    if (box.length) {
      sum += S.structureWeight * (box.reduce((x, y) => x + y, 0) / box.length);
      w += S.structureWeight;
      parts.push("area");
    }
  }
  // How the action starts: the first seconds of the route (the whole route for clips read before the opening was kept).
  const old = a.opening === undefined || b.opening === undefined;
  const [ra, rb, la, lb] = old ? [a.route, b.route, a.lanes, b.lanes] : [a.opening, b.opening, a.openingLanes, b.openingLanes];
  if (ra && rb && la && lb && ra.length === rb.length) {
    let m = 0;
    for (let i = 0; i < ra.length; i++) m += Math.hypot(ra[i][0] - rb[i][0], ra[i][1] - rb[i][1]);
    const d = 0.7 * clamp(m / ra.length / (old ? ROUTE_SCALE_M : OPENING_SCALE_M)) + 0.3 * sequenceDistance(la, lb);
    sum += S.routeWeight * d;
    w += S.routeWeight;
    parts.push("percorso");
  }
  if (a.roles && b.roles) {
    let m = 0;
    let n = 0;
    for (let r = 0; r < a.roles.length; r++) {
      const p = a.roles[r];
      const q = b.roles[r];
      if (!p || !q) continue;
      m += Math.hypot(p[0] - q[0], p[1] - q[1]);
      n++;
    }
    if (n >= 6) {
      const press = a.pressure !== null && b.pressure !== null ? clamp(Math.abs(a.pressure - b.pressure) / PRESSURE_SCALE) : null;
      const shape = clamp(m / n / SHAPE_SCALE_M);
      const d = press === null ? shape : 0.75 * shape + 0.25 * press;
      sum += S.structureWeight * d;
      w += S.structureWeight;
      parts.push("struttura");
    }
  }
  return { d: w > 0 ? sum / w : 1, parts };
}

/**
 * Agglomerative clustering with average linkage: the two closest clusters merge while their average distance is
 * at most `threshold`. Returns the clusters as lists of indices (each sorted), in order of their first member.
 */
export function cluster(dist: readonly (readonly number[])[], threshold: number): number[][] {
  const n = dist.length;
  const groups: (number[] | null)[] = Array.from({ length: n }, (_, i) => [i]);
  const D = dist.map((row) => [...row]);
  for (;;) {
    let best = Infinity;
    let bi = -1;
    let bj = -1;
    for (let i = 0; i < n; i++) {
      if (!groups[i]) continue;
      for (let j = i + 1; j < n; j++) {
        if (!groups[j]) continue;
        if (D[i][j] < best - 1e-12) {
          best = D[i][j];
          bi = i;
          bj = j;
        }
      }
    }
    if (bi < 0 || best > threshold) break;
    const ni = groups[bi]!.length;
    const nj = groups[bj]!.length;
    for (let k = 0; k < n; k++) {
      if (!groups[k] || k === bi || k === bj) continue;
      const v = (ni * D[bi][k] + nj * D[bj][k]) / (ni + nj);
      D[bi][k] = v;
      D[k][bi] = v;
    }
    groups[bi] = [...groups[bi]!, ...groups[bj]!].sort((x, y) => x - y);
    groups[bj] = null;
  }
  return groups.filter((g): g is number[] => !!g).sort((x, y) => x[0] - y[0]);
}

interface TreeNode {
  members: number[];
  /** Mean distance between its members (0 for a single clip). */
  tightness: number;
  /** The average distance at which its two halves merged. */
  height: number;
  children: [number, number] | null;
}

/** The whole tree of the average-linkage clustering: the n clips first, then every merge in order (the last is the root). */
function tree(dist: readonly (readonly number[])[]): TreeNode[] {
  const n = dist.length;
  const nodes: TreeNode[] = Array.from({ length: n }, (_, i) => ({ members: [i], tightness: 0, height: 0, children: null }));
  const at: number[] = Array.from({ length: n }, (_, i) => i); // slot → node
  const alive = new Uint8Array(n).fill(1);
  const sums = new Float64Array(n); // slot → sum of the distances inside
  const D = dist.map((row) => Float64Array.from(row));
  for (let left = n; left > 1; left--) {
    let best = Infinity;
    let bi = -1;
    let bj = -1;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const row = D[i];
      for (let j = i + 1; j < n; j++) {
        if (alive[j] && row[j] < best - 1e-12) {
          best = row[j];
          bi = i;
          bj = j;
        }
      }
    }
    const A = nodes[at[bi]];
    const B = nodes[at[bj]];
    const ni = A.members.length;
    const nj = B.members.length;
    for (let k = 0; k < n; k++) {
      if (!alive[k] || k === bi || k === bj) continue;
      const v = (ni * D[bi][k] + nj * D[bj][k]) / (ni + nj);
      D[bi][k] = v;
      D[k][bi] = v;
    }
    sums[bi] += sums[bj] + ni * nj * best;
    const m = ni + nj;
    nodes.push({ members: [...A.members, ...B.members].sort((x, y) => x - y), tightness: sums[bi] / ((m * (m - 1)) / 2), height: best, children: [at[bi], at[bj]] });
    at[bi] = nodes.length - 1;
    alive[bj] = 0;
  }
  return nodes;
}

/** For each size m (index), the tightness of the tightest group of at least m clips anywhere in the tree (Infinity if none). */
function tightestBySize(dist: readonly (readonly number[])[]): Float64Array {
  const n = dist.length;
  const out = new Float64Array(n + 1).fill(Infinity);
  for (const node of tree(dist)) {
    const m = node.members.length;
    if (m >= 2 && node.tightness < out[m]) out[m] = node.tightness;
  }
  for (let m = n - 1; m >= 0; m--) out[m] = Math.min(out[m], out[m + 1]);
  return out;
}

/** Runs of the comparison with chance: fewer for many clips (each run clusters them all again). */
const CHANCE_RUNS = 100;
const CHANCE_RUNS_SOME = 40;
const CHANCE_RUNS_MANY = 20;
const SOME_CLIPS = 60;
const MANY_CLIPS = 150;

/**
 * The clips of a code with nothing recurring in them: every piece of how a clip starts taken from another clip
 * chosen at random, piece by piece (where the ball is at the start, each of its next steps, the place of each of
 * the ten roles, the pressure; for a set piece the side, the delivery, each number in the box, the marking). Each
 * piece keeps the values it has in the code (a team that always builds from the left still does), but no two clips
 * share a whole route or a whole shape any more than chance makes them. `rnd` gives numbers in [0, 1).
 */
export function dealtAtRandom(clips: readonly ClipFeatures[], rnd: () => number): ClipFeatures[] {
  const n = clips.length;
  const deal = () => {
    const p = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [p[i], p[j]] = [p[j], p[i]];
    }
    return p;
  };
  const from = deal();
  const steps = Array.from({ length: OPENING_POINTS - 1 }, deal);
  const roleFrom = Array.from({ length: 10 }, deal);
  const [press, whole, side, zone, att, def, edge, mark] = [deal(), deal(), deal(), deal(), deal(), deal(), deal(), deal()];
  return clips.map((c, i): ClipFeatures => {
    // The route: the start of one clip, then each step of another.
    let opening: Pt[] | null | undefined = c.opening;
    let openingLanes = c.openingLanes;
    if (c.opening !== undefined) {
      const start = clips[from[i]].opening?.[0];
      const moves = steps.map((p, k) => {
        const o = clips[p[i]].opening;
        return o && o.length === OPENING_POINTS ? ([o[k + 1][0] - o[k][0], o[k + 1][1] - o[k][1]] as Pt) : null;
      });
      if (start && moves.every((m) => m)) {
        opening = [start];
        for (const m of moves) opening.push([clamp((opening[opening.length - 1][0] + m![0]) / PITCH_LENGTH) * PITCH_LENGTH, clamp((opening[opening.length - 1][1] + m![1]) / PITCH_WIDTH) * PITCH_WIDTH]);
        openingLanes = corridors(opening.map(([x, y]) => ({ x, y })));
      } else {
        opening = null;
        openingLanes = null;
      }
    }
    const roles = c.roles ? c.roles.map((_, r) => clips[roleFrom[r % roleFrom.length][i]].roles?.[r] ?? null) : null;
    const sp = c.setPlay;
    return {
      ...c,
      // Clips read before the opening was kept are compared on the whole route: that is dealt whole.
      route: clips[whole[i]].route, lanes: clips[whole[i]].lanes, opening, openingLanes, roles, pressure: clips[press[i]].pressure,
      setPlay: sp && {
        ...sp, side: clips[side[i]].setPlay?.side ?? null, zone: clips[zone[i]].setPlay?.zone ?? null,
        attBox: clips[att[i]].setPlay?.attBox ?? null, defBox: clips[def[i]].setPlay?.defBox ?? null, attEdge: clips[edge[i]].setPlay?.attEdge ?? null, marking: clips[mark[i]].setPlay?.marking ?? null,
      },
    };
  });
}

/**
 * What chance gives: the clips dealt at random piece by piece (dealtAtRandom) and clustered like the real ones;
 * per run, the tightest group of each size. A handful of clips alike only because the code's clips all start in
 * much the same way is no tighter than these; a situation that recurs (that shape WITH that first pass, again and
 * again) is. This is the comparison of the gap statistic (Tibshirani, Walther, Hastie 2001), on the tightness of
 * a group instead of the number of groups. The same clips always give the same runs (the random numbers are seeded
 * by their number).
 * Tried and dropped: dealing only the two halves (route / structure with pressure) whole. A team that builds five
 * times in the same shape down the left then has no «costante», because its routes and its shapes are few: what the
 * analyst calls a recurring situation was lost.
 */
function chanceTightness(clips: readonly ClipFeatures[], S: RankingSettings): Float64Array[] {
  const n = clips.length;
  let seed = 20261116 + n;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x80000000);
  const runs = n > MANY_CLIPS ? CHANCE_RUNS_MANY : n > SOME_CLIPS ? CHANCE_RUNS_SOME : CHANCE_RUNS;
  const out: Float64Array[] = [];
  const dist = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let r = 0; r < runs; r++) {
    const fake = dealtAtRandom(clips, rnd);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) dist[i][j] = dist[j][i] = clipDistance(fake[i], fake[j], S).d;
    out.push(tightestBySize(dist));
  }
  return out;
}

interface Group {
  members: number[];
  tightness: number;
  /** Share of the chance runs that gave a group of this size at least as tight (0 = never). */
  chance: number;
}

/**
 * The patterns of a code: the largest groups under the merge threshold that are tighter than chance (see
 * chanceTightness). A group that is not is opened up: one of its two halves may be.
 */
function patternGroups(dist: readonly (readonly number[])[], threshold: number, clips: readonly ClipFeatures[], S: RankingSettings): Group[] {
  const nodes = tree(dist);
  if (nodes.length <= dist.length) return [];
  const always = S.patternChance >= 1;
  const runs = always ? [] : chanceTightness(clips, S);
  // Several groups are tried, each against chance: the more there are, the less chance each is allowed (Bonferroni),
  // or one of them would pass by luck more often than patternChance says.
  let tried = 0;
  const count = (k: number) => {
    const node = nodes[k];
    if (node.members.length < S.minPattern || node.members.length < 2) return;
    if (node.height <= threshold + 1e-12) tried++;
    else if (node.children) for (const c of node.children) count(c);
  };
  count(nodes.length - 1);
  const allowed = S.patternChance / Math.max(1, tried);
  const out: Group[] = [];
  const visit = (k: number) => {
    const node = nodes[k];
    const m = node.members.length;
    if (m < S.minPattern || m < 2) return;
    if (node.height <= threshold + 1e-12) {
      const chance = runs.length ? runs.filter((best) => best[m] <= node.tightness).length / runs.length : 0;
      if (always || chance < allowed) {
        out.push({ members: node.members, tightness: node.tightness, chance });
        return;
      }
    }
    if (node.children) for (const c of node.children) visit(c);
  };
  visit(nodes.length - 1);
  return out.sort((x, y) => x.members[0] - y.members[0]);
}

// ---------------------------------------------------------------------------
// Patterns and ranking

export interface Pattern {
  index: number;
  clipIds: string[];
  medoid: string;
  size: number;
  /** Matches where it appears, out of the matches ranked together. */
  matches: number;
  matchesAll: number;
  /** Clips of the match on screen (all of them when one match is ranked). */
  here: number;
  /** How the situation starts, in words (the medoid's start: nothing of how it ends). */
  description: string;
  /** Mean distance between its clips (0..1), and how often chance gave a group of its size as tight (0..1). */
  tightness?: number;
  chance?: number;
  /** Mean E shrunk toward the code's mean, as if shrinkClips average clips were added. */
  effectiveness: number;
  rawMean: number;
  /** Clips that got where the code is meant to go (e.g. past halfway for a build-up) / clips. */
  successes: number;
  /** In words: «arriva a metà campo 7 volte su 9». */
  successText: string;
  dangerousLosses: number;
  shots: number;
  recurrence: number;
  strength: number;
  weakness: number;
}

export interface RankedClip {
  id: string;
  sourceId: string;
  matchId: string;
  /** Position in the list (0 = first). */
  rank: number;
  /** Rank score 0..1 (1 = first of the list). */
  score: number;
  /** In words, in the fixed layout of reasonText (parseImportanceReason reads it back from a tag's ai_reason). */
  reason: string;
  /** The same reason in its parts (always there in what rankClips gives). */
  parts?: ReasonParts;
  pattern: number | null;
  exception: boolean;
  /** An exception that ended with a shot or a goal. */
  effective: boolean;
  /** Effectiveness of this clip (0..1), null when nothing is known. */
  E: number | null;
  /** Probability of being chosen, from the analyst's past choices (only with a learned model). */
  chosen?: number;
}

export type RankList = "strengths" | "weaknesses";
export type RankOrder = "costanti" | "efficacia" | "esiti" | "tempo";

/** What the queue says when a video has no pre-analysis yet (CodeRanking.order "esiti" or "tempo"). */
export const NEEDS_TRACKING = "Serve la pre-analisi per ordinare per importanza";

/** True when none of the rankings could use a pre-analysis: the importance order is not available for this video. */
export function needsTracking(rankings: readonly Pick<CodeRanking, "order">[]): boolean {
  return rankings.length > 0 && rankings.every((r) => r.order === "esiti" || r.order === "tempo");
}

/**
 * Why a clip is where it is in the order, in three parts for the queue:
 * - `pattern` («Situazione»): the recurring situation it belongs to, in words; null for an exception;
 * - `recurs` («Si ripete»): how often, in how many matches, and how it usually ends; "" when it is not known;
 * - `clip` («Questa clip»): its place in the situation, how it ended, its effectiveness, what could not be compared.
 */
export interface ReasonParts {
  /** «Costante efficace», «Eccezione»…: the headline. */
  title: string;
  pattern: string | null;
  recurs: string;
  clip: string;
}

/** What parseImportanceReason gives back from a tag's ai_reason. */
export interface ImportanceReason extends ReasonParts {
  /** What the import said before the ranking («Da Sportscode (file.xml): <codice>»), "" if nothing. */
  origin: string;
  list: "forza" | "deboli";
  /** Place in the list, from 1. */
  position: number;
  /** Effectiveness of the clip (0..1), null when it was not read. */
  effectiveness: number | null;
  /** Experimental: the probability learned from the analyst's choices (0..1), with the place before it. */
  chosen: number | null;
}

/**
 * The layout of a ranking reason, the same in RankedClip.reason and (after «Punti di forza n. N») in ai_reason:
 *
 *   <titolo> · Situazione: <…> · Si ripete: <…> · Questa clip: <…>[ · dalle tue scelte: NN% (era n. K)]
 *
 * Segments are joined by " · " in this order, each with its fixed prefix; «Situazione» and «Si ripete» are left out
 * when empty. Inside a segment the pieces are joined by "; " or ", ", never by " · ".
 */
const SEP = " · ";
const P_PATTERN = "Situazione: ";
const P_RECURS = "Si ripete: ";
const P_CLIP = "Questa clip: ";
const P_CHOSEN = "dalle tue scelte: ";
const inside = (text: string) => text.split(SEP).join("; ");

export function reasonText(p: ReasonParts): string {
  const out = [inside(p.title)];
  if (p.pattern) out.push(P_PATTERN + inside(p.pattern));
  if (p.recurs) out.push(P_RECURS + inside(p.recurs));
  out.push(P_CLIP + inside(p.clip));
  return out.join(SEP);
}

/**
 * The ranking written on a tag (rankedTag: kept when the proposal is accepted), back in its parts.
 * Null when the text is not a ranking reason (an AI proposal, an import not ranked yet, a tag ranked before this layout).
 */
export function parseImportanceReason(reason: string | null | undefined): ImportanceReason | null {
  const segments = (reason ?? "").split(SEP);
  const at = segments.findIndex((x) => /^Punti (di forza|deboli) n\. \d+$/.test(x));
  if (at < 0) return null;
  const head = /^Punti (di forza|deboli) n\. (\d+)$/.exec(segments[at])!;
  const rest = segments.slice(at + 1);
  const take = (prefix: string) => rest.find((x) => x.startsWith(prefix))?.slice(prefix.length) ?? null;
  const clip = take(P_CLIP);
  if (clip === null || !rest.length || rest[0].startsWith(P_CLIP)) return null;
  const eff = /efficacia (\d+)%/.exec(clip);
  const chosen = /^(\d+)%/.exec(take(P_CHOSEN) ?? "");
  return {
    origin: segments.slice(0, at).join(SEP),
    list: head[1] === "di forza" ? "forza" : "deboli",
    position: Number(head[2]),
    title: rest[0],
    pattern: take(P_PATTERN),
    recurs: take(P_RECURS) ?? "",
    clip,
    effectiveness: eff ? Number(eff[1]) / 100 : null,
    chosen: chosen ? Number(chosen[1]) / 100 : null,
  };
}

export interface CodeRanking {
  key: string;
  code: string;
  defensive: boolean;
  setPiece: boolean;
  /** Clips the patterns were computed on (every match), and those listed (the match on screen). */
  clips: number;
  listed: number;
  matches: number;
  /** Mean E of the code's clips (the team's mean, toward which patterns are shrunk). */
  mean: number;
  patterns: Pattern[];
  strengths: RankedClip[];
  weaknesses: RankedClip[];
  /**
   * What the order of the two lists comes from:
   * - "costanti": recurring situations × effectiveness (the full ranking);
   * - "efficacia": effectiveness alone, because the code has too few clips or no situation recurs beyond chance;
   * - "esiti": no pre-analysis; the outcomes the analyst's own tags give (gol, tiro, ingresso in area, «Esito»);
   * - "tempo": no pre-analysis and no outcome on the tags: the clips are in time order, not ranked.
   */
  order: RankOrder;
  /** The same in words for the analyst ("" for "costanti"), e.g. «Poche clip (5): ordine per efficacia». */
  orderNote: string;
  /** Per clip, in words: outcome and what could not be compared. */
  notes: Record<string, string>;
  /** Per clip, the figures the order comes from (learn.ts fits the analyst's choices on them). */
  signals: Record<string, ClipSignals>;
}

/** The clips of one code, with their features: what is kept of a match once its analysis is dropped. */
export interface CodedClips {
  key: string;
  code: CodeOf;
  clips: ClipFeatures[];
}

export interface RankOptions {
  /** Only the clips of this match are listed; the others count for patterns, recurrence and effectiveness. */
  listMatch?: string;
  /** Experimental: the order is blended with the probability learned from the analyst's choices. */
  learned?: LearnedModel | null;
}

/** Where a clip of this code is meant to get, from the median start: past halfway, into the final third, into the box. */
function successLevel(clips: ClipFeatures[], S: RankingSettings): { value: number; text: string; defText: string } {
  if (clips.some((c) => c.setPlay)) return { value: S.outSetFirst, text: "primo contatto o tiro", defText: "primo contatto o tiro" };
  const xs = clips.map((c) => c.startX).filter((x): x is number => x !== null);
  const x = xs.length ? median(xs) : 0;
  if (x < HALFWAY) return { value: S.outHalfway, text: "supera metà campo", defText: "li ferma prima di metà campo" };
  if (x < FINAL_THIRD) return { value: S.outFinalThird, text: "arriva nell'ultimo terzo", defText: "li ferma prima dell'ultimo terzo" };
  return { value: S.outBox, text: "entra in area", defText: "li tiene fuori dall'area" };
}

const succeeded = (c: ClipFeatures, level: number) =>
  c.outcomeValue !== null && (c.defensive ? c.outcomeValue < level - 1e-9 : c.outcomeValue >= level - 1e-9);

const PRESS_TEXT_M = RANKING_DEFAULTS.pressZoneM;

function pressureText(c: ClipFeatures): string {
  if (c.pressure === null) return "";
  const n = c.pressure;
  if (c.defensive) return n === 0 ? "senza pressing" : `pressing con ${n}`;
  if (n === 0) return "senza pressing avversario";
  if (n === 1) return "contro 1 in pressione";
  // Many opponents in the zone are not a press: the team is still coming back (after a regain).
  if (n >= 5) return `con ${n} avversari nei primi ${PRESS_TEXT_M} m`;
  const shape = c.pressureSpread !== null ? (c.pressureSpread < 20 ? " stretto" : c.pressureSpread > 40 ? " largo" : "") : "";
  return `contro pressing a ${n}${shape}`;
}

const SET_NAMES: Record<SetPieceKind, string> = { corner: "corner", punizione: "punizione", rimessa_laterale: "rimessa laterale" };
const SIDE_TEXT = ["da sinistra", "centrale", "da destra"];
const ZONE_TEXT: Record<DeliveryZone, string> = {
  corto: "corta", primo_palo: "sul primo palo", centro: "al centro dell'area", secondo_palo: "sul secondo palo",
  limite: "al limite dell'area", lungo: "lunga in avanti", indietro: "all'indietro",
};

/**
 * A set piece in words: «corner da destra sul secondo palo, 6 in area contro 8, primo contatto loro».
 * `contact` false leaves out who got to the ball first: that is how it ended, not how it was set up.
 */
export function describeSetPiece(sp: SetPieceFeatures, own: boolean, contact = true): string {
  let head = SET_NAMES[sp.kind];
  if (sp.side !== null) head += ` ${SIDE_TEXT[sp.side]}`;
  if (sp.zone) head += ` ${sp.kind === "corner" && sp.zone === "corto" ? "battuto corto" : ZONE_TEXT[sp.zone]}`;
  const bits = [head];
  if (sp.attBox !== null && sp.defBox !== null) bits.push(`${sp.attBox} in area contro ${sp.defBox}${sp.attEdge ? ` (${sp.attEdge} al limite)` : ""}`);
  if (sp.marking) bits.push(sp.marking === "mista" ? "marcatura mista" : `marcatura a ${sp.marking}`);
  // «Nostro» is the analysed team, whoever takes the set piece.
  if (contact && sp.firstContact) bits.push(`primo contatto ${(sp.firstContact === "att") === own ? "nostro" : "loro"}`);
  return bits.join(", ");
}

const TOWARDS = ["verso sinistra", "verso il centro", "verso destra"];
/** The ball goes forward «at once» when the first seconds gain this much (m). */
const OPENING_FORWARD_M = 15;

/** The first seconds of the ball in words: «inizio a sinistra, palla subito verso il centro». */
function openingText(opening: readonly Pt[]): string {
  const a = opening[0];
  const b = opening[opening.length - 1];
  const from = laneOf(a[1]);
  const to = laneOf(b[1]);
  const forward = b[0] - a[0] >= OPENING_FORWARD_M;
  const head = `inizio ${LANE_NAMES[from]}`;
  if (to !== from) return `${head}, palla subito ${TOWARDS[to]}${forward ? " e in avanti" : ""}`;
  return forward ? `${head}, palla subito in avanti` : head;
}

/**
 * How a clip STARTS, in words (the medoid's start describes its pattern): «inizio a sinistra, palla subito verso il
 * centro, mediano tra i centrali, terzino destro alto; contro pressing a 2». Nothing of how it ends: that is said
 * of the pattern afterwards («Si ripete»).
 */
export function describe(c: ClipFeatures): string {
  if (c.setPlay) return describeSetPiece(c.setPlay, c.own, false);
  const bits: string[] = [];
  if (c.opening) bits.push(openingText(c.opening));
  // Clips read before the opening was kept: where the ball left the own third.
  else if (c.opening === undefined && c.exit !== null) bits.push(`uscita ${LANE_NAMES[c.exit]}`);
  const t = c.traits;
  if (t) {
    bits.push(t.pivotDrop ? "mediano tra i centrali" : t.back === 3 ? "difesa a 3" : `prima linea a ${t.back}`);
    if (t.leftBack !== null && t.leftBack >= HIGH_BACK_M) bits.push("terzino sinistro alto");
    else if (t.leftBack !== null && t.leftBack <= LOW_BACK_M && t.back >= 4) bits.push("terzino sinistro basso");
    if (t.rightBack !== null && t.rightBack >= HIGH_BACK_M) bits.push("terzino destro alto");
    else if (t.rightBack !== null && t.rightBack <= LOW_BACK_M && t.back >= 4) bits.push("terzino destro basso");
    if (t.width >= 52) bits.push("squadra larga");
    else if (t.width <= 38) bits.push("squadra stretta");
  }
  let out = bits.join(", ");
  if (c.defensive && out) out = `loro ${out}`;
  const press = pressureText(c);
  if (press) out = out ? `${out}; ${press}` : press;
  return out || "situazione senza dati di posizione";
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The features of every tagged clip of the sources, by code (the analyses are only read here). */
export function extractClips(sources: RankingSource[], settings?: unknown): CodedClips[] {
  const S = mergeRanking(settings);
  const byCode = new Map<string, CodedClips>();
  for (const src of sources) {
    const coded = src.tags.map((ev) => [ev, codeOf(ev, src.team)] as const).filter((x): x is readonly [TagEvent, CodeOf] => !!x[1]);
    if (!coded.length) continue;
    // Without a pre-analysis (none yet, or an empty one) only the tags can be read.
    const sc = src.data && src.data.samples.length ? sourceCtx(src as RankingSource & { data: AnalysisData }) : null;
    for (const [ev, code] of [...coded].sort((a, b) => a[0].start - b[0].start || a[0].id.localeCompare(b[0].id))) {
      const entry = byCode.get(code.key) ?? { key: code.key, code, clips: [] };
      entry.clips.push(sc ? clipFeatures(sc, ev, code, S) : untrackedFeatures(src, ev, code, S));
      byCode.set(code.key, entry);
    }
  }
  return [...byCode.values()];
}

/** The clips of several matches by code: the codes of the first list (the match on screen), with the others' clips after its own. */
export function mergeClips(mine: CodedClips[], others: CodedClips[]): CodedClips[] {
  return mine.map((g) => ({ ...g, clips: [...g.clips, ...others.filter((o) => o.key === g.key).flatMap((o) => o.clips)] }));
}

/** Ranks the clips of every code (see the header). */
export function rankClips(groups: CodedClips[], settings?: unknown, options: RankOptions = {}): CodeRanking[] {
  const S = mergeRanking(settings);
  return [...groups].sort((a, b) => a.key.localeCompare(b.key)).map((g) => rankCode(g.key, g.code, g.clips.map((c) => evaluate(c, S)), S, options));
}

/** Ranks the tags of every code found in the sources (several videos and matches are ranked together). */
export function rankTags(sources: RankingSource[], settings?: Partial<RankingSettings>, options: RankOptions = {}): CodeRanking[] {
  return rankClips(extractClips(sources, settings), settings, options);
}

function rankCode(key: string, code: CodeOf, clips: ClipFeatures[], S: RankingSettings, options: RankOptions): CodeRanking {
  const matchesAll = new Set(clips.map((c) => c.matchId)).size;
  const listed = (c: ClipFeatures) => !options.listMatch || c.matchId === options.listMatch;
  const known = clips.filter((c) => c.E !== null);
  const mean = known.length ? known.reduce((s, c) => s + c.E!, 0) / known.length : 0.5;
  const E = (c: ClipFeatures) => c.E ?? mean;
  // Difficulty: against the median of the clips facing the same pressure (0, 1, 2, 3, 4 or more).
  const bucket = (c: ClipFeatures) => (c.pressure === null ? -1 : Math.min(4, c.pressure));
  const byBucket = new Map<number, number[]>();
  for (const c of clips) c.residual = null;
  for (const c of known) byBucket.set(bucket(c), [...(byBucket.get(bucket(c)) ?? []), c.E!]);
  for (const c of known) c.residual = Math.round((c.E! - median(byBucket.get(bucket(c))!)) * 1000) / 1000;

  const level = successLevel(clips, S);
  const notes: Record<string, string> = {};
  const signals: Record<string, ClipSignals> = {};
  for (const c of clips) {
    const bits = [`questa: ${OUTCOME_TEXT[c.outcome]}${c.outcomeByAnalyst ? " (dai tuoi tag)" : ""}`];
    if (c.E !== null) bits.push(`efficacia ${pct(c.E)}`);
    if (c.residual !== null && Math.abs(c.residual) >= 0.05 && c.pressure !== null && !c.setPlay) {
      bits.push(`${c.residual > 0 ? "meglio" : "peggio"} della media con la stessa pressione (${c.residual > 0 ? "+" : "−"}${Math.round(Math.abs(c.residual) * 100)})`);
    }
    if (c.missing.length) bits.push(`confronto senza ${c.missing.join(", ")}`);
    notes[c.id] = bits.join("; ");
    signals[c.id] = {
      outcome: c.outcomeValue ?? mean, progression: c.progression ?? 0, bypassed: c.bypassed ?? 0,
      typicality: 0, recurrence: 0, patternEffectiveness: mean, residual: c.residual ?? 0,
    };
  }
  const shown = clips.filter(listed);
  const base = { key, code: code.code, defensive: code.defensive, setPiece: code.setPiece, clips: clips.length, listed: shown.length, matches: matchesAll, mean: Math.round(mean * 1000) / 1000, notes, signals };
  const chosen = (c: ClipFeatures) => (options.learned ? probability(options.learned, signals[c.id]) : null);
  // No recurring situations to rank by: the best (or the worst) first, with the reason why in every row.
  const byEffectiveness = (order: RankOrder, orderNote: string, title: (strong: boolean) => string): CodeRanking => {
    const mk = (strong: boolean) => {
      const list = [...shown].sort((a, b) => (strong ? E(b) - E(a) : E(a) - E(b)) || a.start - b.start);
      return blend(list.map((c, i) => ranked(c, i, list.length, null, false, effectiveException(c), { title: title(strong), pattern: null, recurs: "", clip: notes[c.id] })), list.map(chosen), S);
    };
    return { ...base, order, orderNote, patterns: [], strengths: mk(true), weaknesses: mk(false) };
  };

  // No pre-analysis for the clips listed: the outcomes of the analyst's own tags, or nothing but time.
  if (shown.length && shown.every((c) => c.tracked === false)) {
    const withOutcome = shown.filter((c) => c.E !== null);
    if (!withOutcome.length) {
      const list = [...shown].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
      const rows = () => list.map((c, i) => ranked(c, i, list.length, null, false, false, { title: "Ordine di tempo", pattern: null, recurs: "", clip: "senza pre-analisi e senza esiti nei tag" }));
      return { ...base, order: "tempo", orderNote: `${NEEDS_TRACKING}: clip in ordine di tempo`, patterns: [], strengths: rows(), weaknesses: rows() };
    }
    // The clips whose outcome the tags do not give come last in both lists, in time order.
    const mk = (strong: boolean) => {
      const known = [...withOutcome].sort((a, b) => (strong ? b.E! - a.E! : a.E! - b.E!) || a.start - b.start);
      const rest = shown.filter((c) => c.E === null).sort((a, b) => a.start - b.start);
      const list = [...known, ...rest];
      return list.map((c, i) => ranked(c, i, list.length, null, false, effectiveException(c), { title: "Ordine dai soli esiti dei tag", pattern: null, recurs: "", clip: c.E === null ? "esito non indicato nei tag" : notes[c.id] }));
    };
    return { ...base, order: "esiti", orderNote: `${NEEDS_TRACKING}: ordine dai soli esiti dei tag (${withOutcome.length} clip su ${shown.length} con un esito)`, patterns: [], strengths: mk(true), weaknesses: mk(false) };
  }

  // Penalties and kick-offs: effectiveness only.
  if (code.setPiece && !clips.some((c) => c.setPlay)) {
    return byEffectiveness("efficacia", "Palla inattiva senza battuta da confrontare: ordine per efficacia", (strong) => `Palla inattiva, ordinata per efficacia (${strong ? "prima le migliori" : "prima le peggiori"})`);
  }
  // Too few clips for anything to «recur»: three alike out of five say nothing.
  const comparable = clips.filter((c) => c.tracked !== false);
  if (comparable.length < S.minCodeClips) {
    return byEffectiveness("efficacia", `Poche clip (${comparable.length}): ordine per efficacia`, () => "Poche clip: ordine per efficacia");
  }

  fitRoles(clips);
  const n = clips.length;
  const dist = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) dist[i][j] = dist[j][i] = clipDistance(clips[i], clips[j], S).d;
  const threshold = clusterThreshold(dist, S);
  const groups = patternGroups(dist, threshold, clips, S);
  if (!groups.length) {
    return byEffectiveness("efficacia", `Nessuna situazione si ripete più di quanto farebbe il caso (${n} clip): ordine per efficacia`, () => "Nessuna situazione ricorrente: ordine per efficacia");
  }

  const patterns: Pattern[] = [];
  const typical = new Map<number, number>(); // clip index → mean distance to its pattern
  const patternOf = new Map<number, number>();
  for (const group of groups) {
    const g = group.members;
    const meanD = g.map((i) => g.reduce((s, j) => s + dist[i][j], 0) / (g.length - 1));
    const m = g[meanD.indexOf(Math.min(...meanD))];
    g.forEach((i, k) => typical.set(i, meanD[k]));
    const members = g.map((i) => clips[i]);
    const raw = members.reduce((s, c) => s + E(c), 0) / members.length;
    const eff = (raw * members.length + mean * S.shrinkClips) / (members.length + S.shrinkClips);
    const ok = members.filter((c) => succeeded(c, level.value)).length;
    const matches = new Set(members.map((c) => c.matchId)).size;
    const recurrence = (members.length / n) * (matches / matchesAll);
    const index = patterns.length;
    g.forEach((i) => {
      patternOf.set(i, index);
      const s = signals[clips[i].id];
      s.typicality = threshold > 0 ? clamp(1 - typical.get(i)! / threshold) : 1;
      s.recurrence = recurrence;
      s.patternEffectiveness = eff;
    });
    patterns.push({
      index, clipIds: members.map((c) => c.id), medoid: clips[m].id, size: members.length, matches, matchesAll, here: members.filter(listed).length,
      description: describe(clips[m]),
      tightness: Math.round(group.tightness * 1000) / 1000, chance: Math.round(group.chance * 1000) / 1000,
      effectiveness: Math.round(eff * 1000) / 1000, rawMean: Math.round(raw * 1000) / 1000,
      successes: ok, successText: `${code.defensive ? level.defText : level.text} ${ok} volte su ${members.length}`,
      dangerousLosses: members.filter((c) => c.outcome === "persa_dietro" || c.outcome === "pi_contropiede").length,
      shots: members.filter((c) => c.outcome === "tiro" || c.outcome === "gol").length,
      recurrence, strength: recurrence * eff, weakness: recurrence * (1 - eff),
    });
  }

  // Per pattern: where the ball usually comes out, who usually gets to a set piece first (said only when most clips agree).
  const endings = new Map<number, string[]>();
  for (const p of patterns) {
    const members = clips.filter((_, i) => patternOf.get(i) === p.index);
    const bits: string[] = [];
    const most = <T,>(values: T[]): [T, number] | null => {
      const count = new Map<T, number>();
      for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
      const top = [...count].sort((a, b) => b[1] - a[1])[0];
      return top && top[1] * 2 > values.length ? top : null;
    };
    const exits = most(members.map((c) => c.exit).filter((x): x is 0 | 1 | 2 => x !== null));
    if (exits && !members[0].setPlay) bits.push(`uscita ${LANE_NAMES[exits[0]]} ${exits[1]} volte`);
    const firsts = most(members.map((c) => c.setPlay?.firstContact).filter((x): x is "att" | "def" => !!x));
    if (firsts) bits.push(`primo contatto ${(firsts[0] === "att") === members[0].own ? "nostro" : "loro"} ${firsts[1]} volte`);
    endings.set(p.index, bits);
  }

  const list = (which: RankList): RankedClip[] => {
    const strong = which === "strengths";
    const order = [...patterns].sort((a, b) => (strong ? b.strength - a.strength : b.weakness - a.weakness) || a.index - b.index);
    // Within a pattern: the most typical clips consistent with the list first (successful for strengths, failed for weaknesses).
    const queues = order.map((p) => {
      const idx = clips.map((_, i) => i).filter((i) => patternOf.get(i) === p.index && listed(clips[i]));
      const fits = (i: number) => (strong ? succeeded(clips[i], level.value) : !succeeded(clips[i], level.value));
      return idx.sort((a, b) => Number(fits(b)) - Number(fits(a)) || typical.get(a)! - typical.get(b)! || clips[a].start - clips[b].start);
    });
    const out: number[] = [];
    for (let round = 0; queues.some((q) => q.length > round); round++) for (const q of queues) if (q.length > round) out.push(q[round]);
    const exceptions = clips.map((_, i) => i).filter((i) => !patternOf.has(i) && listed(clips[i]));
    exceptions.sort((a, b) => {
      const ea = effectiveException(clips[a]);
      const eb = effectiveException(clips[b]);
      if (ea !== eb) return strong ? Number(eb) - Number(ea) : Number(ea) - Number(eb);
      return (strong ? E(clips[b]) - E(clips[a]) : E(clips[a]) - E(clips[b])) || clips[a].start - clips[b].start;
    });
    out.push(...exceptions);
    const firstOf = new Set<number>();
    const rows = out.map((i, rank) => {
      const c = clips[i];
      const p = patternOf.has(i) ? patterns[patternOf.get(i)!] : null;
      if (!p) {
        const eff = effectiveException(c);
        return ranked(c, rank, out.length, null, true, eff, { title: eff ? "Eccezione efficace" : "Eccezione", pattern: null, recurs: "situazione che non si ripete", clip: notes[c.id] });
      }
      const isFirst = !firstOf.has(p.index);
      firstOf.add(p.index);
      const danger = c.setPlay ? "contropiede subito" : "perdita pericolosa";
      const dangers = c.setPlay ? "contropiedi subiti" : "perdite pericolose";
      const label = strong
        ? p.effectiveness >= mean - 1e-9 ? (p.shots > 0 && !c.defensive ? "Costante pericolosa" : "Costante efficace") : "Costante poco efficace"
        : p.effectiveness <= mean + 1e-9 ? (p.dangerousLosses > 0 ? "Costante a rischio" : "Costante che non rende") : "Costante che rende";
      // How the situation usually ends: worked out on its clips, after they were grouped by how they start.
      const recurs = [`${p.size} volte${recurrenceText(p)}`, p.successText, `efficacia media ${pct(p.rawMean)}`, ...endings.get(p.index)!];
      if (p.dangerousLosses && !strong) recurs.push(`${p.dangerousLosses} ${p.dangerousLosses === 1 ? danger : dangers}`);
      const place = isFirst ? "la più tipica" : `${ordinal(queuePos(out, rank, patternOf, p.index))} della costante`;
      return ranked(c, rank, out.length, p.index, false, false, { title: label, pattern: p.description, recurs: recurs.join("; "), clip: `${place}; ${notes[c.id]}` });
    });
    return blend(rows, out.map((i) => chosen(clips[i])), S);
  };

  return { ...base, order: "costanti", orderNote: "", setPiece: code.setPiece, patterns, strengths: list("strengths"), weaknesses: list("weaknesses") };
}

/** «in 4 partite su 5», when several matches are ranked together. */
export function recurrenceText(p: Pick<Pattern, "matches" | "matchesAll">): string {
  return p.matchesAll > 1 ? ` in ${p.matches} ${p.matches === 1 ? "partita" : "partite"} su ${p.matchesAll}` : "";
}

/**
 * Experimental: the order blended with the probability learned from the analyst's choices (learn.ts):
 * (1 − learnedShare) · rank score + learnedShare · probability, then ranks and scores are given again.
 */
function blend(rows: RankedClip[], chosen: (number | null)[], S: RankingSettings): RankedClip[] {
  if (!rows.length || chosen[0] === null) return rows;
  const share = clamp(S.learnedShare);
  const mixed = rows.map((r, i) => ({ r, p: chosen[i]!, v: (1 - share) * r.score + share * chosen[i]! }));
  mixed.sort((a, b) => b.v - a.v || a.r.rank - b.r.rank);
  return mixed.map(({ r, p }, rank) => ({
    ...r, rank, score: Math.round((1 - rank / rows.length) * 100) / 100, chosen: Math.round(p * 100) / 100,
    reason: `${r.reason}${SEP}${P_CHOSEN}${pct(p)} (era n. ${r.rank + 1})`,
  }));
}

/** The merge threshold of a code: the distance of its clusterQuantile closest pairs, within [clusterMinDistance, clusterMaxDistance]. */
export function clusterThreshold(dist: readonly (readonly number[])[], S: RankingSettings): number {
  const v: number[] = [];
  for (let i = 0; i < dist.length; i++) for (let j = i + 1; j < dist.length; j++) v.push(dist[i][j]);
  if (!v.length) return 0;
  v.sort((a, b) => a - b);
  const q = v[Math.min(v.length - 1, Math.floor(S.clusterQuantile * v.length))];
  return Math.min(S.clusterMaxDistance, Math.max(S.clusterMinDistance, q));
}

function queuePos(out: number[], rank: number, patternOf: Map<number, number>, p: number): number {
  let k = 0;
  for (let i = 0; i <= rank; i++) if (patternOf.get(out[i]) === p) k++;
  return k;
}

const ordinal = (k: number) => `${k}ª`;

function effectiveException(c: ClipFeatures): boolean {
  return !c.defensive && (c.outcome === "tiro" || c.outcome === "gol");
}

function ranked(c: ClipFeatures, rank: number, total: number, pattern: number | null, exception: boolean, effective: boolean, parts: ReasonParts): RankedClip {
  return {
    id: c.id, sourceId: c.sourceId, matchId: c.matchId, rank,
    score: Math.round((1 - rank / Math.max(1, total)) * 100) / 100,
    reason: reasonText(parts), parts, pattern, exception, effective, E: c.E,
  };
}

/** Exposed for the evaluation script and tests: the features of every clip, by code. */
export function clipFeaturesOf(sources: RankingSource[], settings?: Partial<RankingSettings>): Map<string, ClipFeatures[]> {
  return new Map(extractClips(sources, settings).map((g) => [g.key, g.clips]));
}

/** The ranking of a list as the tags' ai_score / ai_reason (written when they are accepted). */
export function rankedTag(ev: TagEvent, r: RankedClip, list: RankList): TagEvent {
  // What the import said (e.g. «Da Sportscode (file.xml): <codice>») stays in front.
  const origin = ev.ai_reason && !/^Punti (di forza|deboli) n\./.test(ev.ai_reason) ? `${ev.ai_reason.split(" · ")[0]} · ` : "";
  // The layout parseImportanceReason reads: <origin> · Punti di forza n. N · <reasonText>.
  return { ...ev, ai_score: r.score, ai_reason: `${origin}${list === "strengths" ? "Punti di forza" : "Punti deboli"} n. ${r.rank + 1} · ${r.reason}` };
}
