/**
 * The sub-phase of a generic transition, from the tracking (pure logic, tested).
 *
 * Tags imported as just «Transizione+» / «Transizione-» (codes transizione_pos / transizione_neg) say that the ball
 * changed hands, not what the teams did next. With the pre-analysis of the video:
 * - who won the ball: contropiede (the rule of the proposals: the ball goes counterM forward and into the final third
 *   within counterS of the recovery) or consolidamento;
 * - who lost it: riaggressione (counterpressPlayers within counterpressM of the ball in the first seconds),
 *   ripiegamento (no press and the team drops back fast) or temporeggiamento (neither: it delays).
 * Where the clip does not show enough (ball not seen, fewer than MIN_PLAYERS players) the tag stays generic.
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { GENERIC_TRANSITIONS } from "../analysis/codebook";
import { attackDirection, PITCH_LENGTH, sideOf } from "./ai";
import { plausible, span, SWITCH_TOUCHES, TOUCH_M } from "./proposals";
import { DEFAULT_RULES, type PhaseRules } from "./rules";

/** The first seconds after the loss in which the counter-press is read (as in the proposals). */
export const PRESS_WINDOW_S = 2;
/** Dropping back: the outfield players' centroid moves this far towards the own goal… */
export const RETREAT_M = 5;
/** …within this long after the loss. */
export const RETREAT_S = 5;
/** Outfield players of the team that must be seen to read what it does. */
export const MIN_PLAYERS = 6;
/** Ball positions needed on the path after the recovery. */
export const MIN_BALL = 3;

export type Subphase = "contropiede" | "consolidamento" | "riaggressione" | "ripiegamento" | "temporeggiamento";

export const SUBPHASE_NAME: Record<Subphase, string> = {
  contropiede: "Contropiede", consolidamento: "Consolidamento", riaggressione: "Riaggressione", ripiegamento: "Ripiegamento",
  temporeggiamento: "Temporeggiamento",
};

export interface RefineSource {
  /** Prepared analysis (ai.prepareAnalysis). */
  data: AnalysisData;
  map: AnalysisInfo["team_map"];
  /** The effective rules of the match (ruleProfiles.effectiveRules); what is missing is the default. */
  rules?: Partial<PhaseRules>;
}

export interface Suggestion {
  /** The tag's id. */
  id: string;
  generic: "transizione_pos" | "transizione_neg";
  /** null = the tag stays generic. */
  phase: Subphase | null;
  /** In Italian, for the queue: what was measured. */
  reason: string;
  /** 0..1: how far from the thresholds and how much of the window was seen; 0 with no suggestion. */
  confidence: number;
  /** The instant the ball changed hands, as read in the clip. */
  recovery: number;
}

const other = (s: TeamSide): TeamSide => (s === "home" ? "away" : "home");
const depth = (x: number, dir: "left" | "right") => (dir === "right" ? x : PITCH_LENGTH - x);
const metres = (v: number) => String(Math.round(v));
const decimal = (v: number) => v.toFixed(1).replace(".", ",");
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Which generic transition a tag is, or null. */
export function genericOf(ev: TagEvent): Suggestion["generic"] | null {
  if (ev.kind !== "moment" || ev.moment !== "transizione" || !ev.owner) return null;
  if (ev.attack_phase === "transizione_pos") return "transizione_pos";
  if (ev.defense_phase === "transizione_neg") return "transizione_neg";
  return null;
}

/**
 * When the owner won the ball inside the clip: its first touches after one of the opponent. A clip without a change
 * of hands (the owner already on the ball, or the ball not seen) starts at its recovery, as Sportscode clips are cut
 * there; `read` says which it was.
 */
function recoveryOf(src: RefineSource, ev: TagEvent): { t: number; read: boolean } {
  const owner = ev.owner as TeamSide;
  const [from, to] = span(src.data.samples, ev.start - 1, ev.end);
  const touches: { t: number; side: TeamSide }[] = [];
  for (let i = from; i < to; i++) {
    const s = src.data.samples[i];
    const ball = s.ball?.[3];
    if (!ball || s.shot === "replay") continue;
    let best: { d: number; side: TeamSide } | null = null;
    for (const obj of s.objs) {
      const pos = obj[7];
      const side = pos ? sideOf(obj, src.map) : null;
      if (!pos || !side) continue;
      const d = Math.hypot(pos[0] - ball[0], pos[1] - ball[1]);
      if (!best || d < best.d) best = { d, side };
    }
    if (best && best.d <= TOUCH_M) touches.push({ t: s.t, side: best.side });
  }
  // A change of hands needs SWITCH_TOUCHES touches in a row (as in the proposals): one deflection is not a recovery.
  for (let i = 1; i + SWITCH_TOUCHES - 1 < touches.length; i++) {
    if (touches[i - 1].side === owner) continue;
    if (touches.slice(i, i + SWITCH_TOUCHES).every((x) => x.side === owner)) return { t: Math.max(touches[i].t, ev.start), read: true };
  }
  return { t: ev.start, read: false };
}

/** Outfield players of `side` with a position, per sample of [a, b]. */
function playersIn(src: RefineSource, side: TeamSide, a: number, b: number): { t: number; ball: [number, number] | null; players: [number, number][] }[] {
  const [from, to] = span(src.data.samples, a, b);
  const out = [];
  for (let i = from; i < to; i++) {
    const s = src.data.samples[i];
    if (s.shot === "replay") continue;
    const players: [number, number][] = [];
    for (const obj of s.objs) if (obj[1] === 0 && obj[7] && sideOf(obj, src.map) === side) players.push(obj[7]);
    out.push({ t: s.t, ball: s.ball?.[3] ?? null, players });
  }
  return out;
}

function positive(src: RefineSource, ev: TagEvent, R: PhaseRules, t0: number, read: boolean): Omit<Suggestion, "id" | "generic" | "recovery"> {
  const owner = ev.owner as TeamSide;
  const dir = attackDirection(src.data, src.map, owner);
  const [from, to] = span(src.data.samples, t0, t0 + R.counterS);
  const seen = [];
  let samples = 0;
  for (let i = from; i < to; i++) {
    const s = src.data.samples[i];
    if (s.shot === "replay") continue;
    samples++;
    const ball = s.ball?.[3];
    if (ball) seen.push({ t: s.t, x: ball[0], y: ball[1] });
  }
  const path = plausible(seen);
  if (path.length < MIN_BALL) return { phase: null, confidence: 0, reason: `dati insufficienti: palla vista ${path.length} volte nei ${R.counterS} s dopo il recupero` };
  const start = depth(path[0].x, dir);
  const reach = path.find((b) => depth(b.x, dir) >= R.finalThirdStartM);
  const advance = Math.max(0, Math.max(...path.map((b) => depth(b.x, dir))) - start);
  const counter = start < R.finalThirdStartM - 10 && advance >= R.counterM && !!reach;
  const coverage = clamp(path.length / Math.max(1, samples));
  const margin = clamp(Math.abs(advance - R.counterM) / 10);
  const confidence = Math.round(clamp(0.45 + 0.3 * coverage + 0.25 * (counter || reach ? margin : Math.max(margin, 0.6)) - (read ? 0 : 0.1)) * 100) / 100;
  if (counter) {
    return { phase: "contropiede", confidence, reason: `palla +${metres(advance)} m in ${Math.max(1, Math.round(reach!.t - t0))} s, fino all'ultimo terzo` };
  }
  const why = start >= R.finalThirdStartM - 10
    ? "recupero già a ridosso dell'ultimo terzo"
    : reach ? `palla +${metres(advance)} m in ${R.counterS} s (meno di ${R.counterM})` : `palla +${metres(advance)} m in ${R.counterS} s, senza arrivare all'ultimo terzo`;
  return { phase: "consolidamento", confidence, reason: why };
}

function negative(src: RefineSource, ev: TagEvent, R: PhaseRules, t0: number, read: boolean): Omit<Suggestion, "id" | "generic" | "recovery"> {
  // The team that lost the ball defends: the other one owns the transition.
  const side = other(ev.owner as TeamSide);
  const dir = attackDirection(src.data, src.map, side);
  const first = playersIn(src, side, t0, t0 + PRESS_WINDOW_S);
  const withBall = first.filter((s) => s.ball);
  if (!withBall.length) return { phase: null, confidence: 0, reason: `dati insufficienti: palla non vista nei ${PRESS_WINDOW_S} s dopo la perdita` };
  const most = Math.max(...first.map((s) => s.players.length));
  if (most < MIN_PLAYERS) return { phase: null, confidence: 0, reason: `dati insufficienti: ${most} giocatori visti dopo la perdita (ne servono ${MIN_PLAYERS})` };
  let total = 0;
  for (const s of withBall) total += s.players.filter((p) => Math.hypot(p[0] - s.ball![0], p[1] - s.ball![1]) <= R.counterpressM).length;
  const near = total / withBall.length;
  const coverage = clamp(withBall.length / Math.max(1, first.length));
  const lost = read ? 0 : 0.1;
  if (near >= R.counterpressPlayers) {
    const margin = clamp((near - R.counterpressPlayers) / 2 + 0.4);
    return {
      phase: "riaggressione", confidence: Math.round(clamp(0.45 + 0.3 * coverage + 0.25 * margin - lost) * 100) / 100,
      reason: `${decimal(near)} giocatori entro ${R.counterpressM} m dalla palla nei primi ${PRESS_WINDOW_S} s`,
    };
  }
  // No press: does the team drop back? Centroid of the outfield players at the loss and RETREAT_S later.
  const centroid = (a: number, b: number): number | null => {
    const list = playersIn(src, side, a, b).filter((s) => s.players.length >= MIN_PLAYERS);
    if (!list.length) return null;
    return list.reduce((sum, s) => sum + s.players.reduce((x, p) => x + depth(p[0], dir), 0) / s.players.length, 0) / list.length;
  };
  const before = centroid(t0, t0 + 1);
  const after = centroid(t0 + RETREAT_S - 1, t0 + RETREAT_S);
  if (before === null || after === null) {
    return { phase: null, confidence: 0, reason: `dati insufficienti: squadra non vista per i ${RETREAT_S} s dopo la perdita (${decimal(near)} giocatori vicino alla palla)` };
  }
  const back = before - after;
  const margin = clamp(Math.abs(back - RETREAT_M) / 6);
  const confidence = Math.round(clamp(0.4 + 0.3 * coverage + 0.3 * margin - lost) * 100) / 100;
  const press = `${decimal(near)} giocatori entro ${R.counterpressM} m dalla palla`;
  if (back >= RETREAT_M) return { phase: "ripiegamento", confidence, reason: `baricentro arretrato di ${metres(back)} m in ${RETREAT_S} s; ${press}` };
  return {
    phase: "temporeggiamento", confidence,
    reason: `${press} e baricentro ${back > 0.5 ? `arretrato di ${metres(back)} m` : back < -0.5 ? `avanzato di ${metres(-back)} m` : "fermo"} in ${RETREAT_S} s`,
  };
}

/** The suggested sub-phase of each generic transition among `tags` (the others are left out). */
export function refineTransitions(src: RefineSource, tags: TagEvent[]): Suggestion[] {
  const R: PhaseRules = { ...DEFAULT_RULES, ...src.rules };
  const out: Suggestion[] = [];
  for (const ev of tags) {
    const generic = genericOf(ev);
    if (!generic) continue;
    const { t, read } = recoveryOf(src, ev);
    const found = generic === "transizione_pos" ? positive(src, ev, R, t, read) : negative(src, ev, R, t, read);
    out.push({ id: ev.id, generic, recovery: t, ...found });
  }
  return out;
}

const MARK = "Sottofase dal tracking: ";

/** «Contropiede — palla +24 m in 6 s», or the reason it stays generic. */
export function suggestionText(s: Suggestion): string {
  return s.phase ? `${SUBPHASE_NAME[s.phase]} — ${s.reason}` : s.reason;
}

/**
 * The tag with its suggested sub-phase in place of the generic code. What it was in Sportscode stays in ai_reason
 * («Da Sportscode (file): Possesso › Transizione+»), followed by what the tracking measured.
 */
export function applySuggestion(ev: TagEvent, s: Suggestion | undefined): TagEvent {
  if (!s?.phase || genericOf(ev) !== s.generic || !GENERIC_TRANSITIONS[s.generic]?.includes(s.phase)) return ev;
  const origin = (ev.ai_reason ?? "").split(` · ${MARK}`)[0];
  const ai_reason = `${origin}${origin ? " · " : ""}${MARK}${suggestionText(s)}`.slice(0, 500);
  return s.generic === "transizione_pos" ? { ...ev, attack_phase: s.phase, ai_reason } : { ...ev, defense_phase: s.phase, ai_reason };
}

/** Ops that give every tag its suggested sub-phase (one undo step); nothing for the ones that stay generic. */
export function applySuggestions(tags: TagEvent[], suggestions: Map<string, Suggestion>): TagEvent[] {
  return tags.map((ev) => applySuggestion(ev, suggestions.get(ev.id))).filter((ev, i) => ev !== tags[i]);
}
