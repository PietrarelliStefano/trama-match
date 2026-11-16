import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisInfo, AnalysisObject, AnalysisSample, TagEvent } from "../api/types";
import { buildCodebook, GENERIC_TRANSITIONS, inCodeWindow, keyConflicts } from "../analysis/codebook";
import { readEvent } from "../analysis/perspective";
import { keyForCode } from "../analysis/tagging";
import { applySuggestion, applySuggestions, genericOf, refineTransitions, suggestionText, type Suggestion } from "./refineTransitions";

const map: AnalysisInfo["team_map"] = { "0": "home", "1": "away", home_attacks: "right" };
type Pt = [number, number];

/** Ten outfield players in two lines of five, the back line at depth `x` (from the left goal line). */
const shape = (x: number, spread = 12): Pt[] => [0, 1, 2, 3, 4].flatMap((i) => [[x, 10 + i * 12], [x + spread, 10 + i * 12]] as Pt[]);

function sample(t: number, ball: Pt | null, home: Pt[], away: Pt[]): AnalysisSample {
  const objs: AnalysisObject[] = [
    ...home.map((p, i): AnalysisObject => [i + 1, 0, 0, 0, 0, 0, 0, p]),
    ...away.map((p, i): AnalysisObject => [i + 101, 0, 1, 0, 0, 0, 0, p]),
  ];
  return { t, shot: "campo_largo", cut: false, q: 1, objs, ball: ball ? [0.5, 0.5, 0.9, ball] : null };
}

/** 5 samples a second from 0 to 30 s; `at(t)` gives the ball and the two teams. */
function data(at: (t: number) => { ball: Pt | null; home: Pt[]; away: Pt[] }): AnalysisData {
  const samples: AnalysisSample[] = [];
  for (let i = 0; i <= 150; i++) {
    const t = i / 5;
    const s = at(t);
    samples.push(sample(t, s.ball, s.home, s.away));
  }
  return { version: 1, fps: 25, pitch: [105, 68], teams: { colors_bgr: null }, samples };
}

const tag = (id: string, owner: "home" | "away", generic: "transizione_pos" | "transizione_neg", start = 10, end = 25): TagEvent => ({
  id, video_id: "v", kind: "moment", moment: "transizione", owner, attack_phase: generic === "transizione_pos" ? generic : "",
  defense_phase: generic === "transizione_neg" ? generic : "", code: "", at: null, start, end, labels: {}, players: [], note: "",
  origin: "import", status: "proposed", ai_score: null, ai_reason: "Da Sportscode (x.xml): Possesso › Transizione+", ai_original: null,
});

/** Home wins the ball at 10 s at x = 35 (an away player had it before) and carries it at `speed` m/s; home attacks right. */
const homeBreak = (speed: number, stopAt = 200) => data((t) => {
  const x = t < 10 ? 35 : Math.min(stopAt, 35 + (t - 10) * speed);
  const carrier: Pt = [x, 34];
  return {
    ball: [x, 34],
    home: t < 10 ? shape(15) : [carrier, ...shape(15 + (x - 35) * 0.6).slice(1)],
    away: t < 10 ? [[35.5, 34], ...shape(60).slice(1)] : shape(Math.max(70, x + 12)),
  };
});

/** Home loses the ball at 10 s at x = 60: away has it from then on (it stays there); what home does is `home(t)`. */
const homeLoss = (home: (t: number) => Pt[], ball: (t: number) => Pt | null = () => [60, 34]) => data((t) => ({
  ball: ball(t),
  home: t < 10 ? [[60.5, 34], ...shape(30).slice(1)] : home(t),
  away: t < 10 ? shape(70) : [[60.3, 34.2], ...shape(70).slice(1)],
}));

const one = (d: AnalysisData, ev: TagEvent, rules = {}): Suggestion => refineTransitions({ data: d, map, rules }, [ev])[0];

describe("refineTransitions", () => {
  it("positive transition: a counter-attack when the ball runs into the final third", () => {
    const s = one(homeBreak(8), tag("a", "home", "transizione_pos"));
    expect(s).toMatchObject({ id: "a", generic: "transizione_pos", phase: "contropiede", recovery: 10 });
    expect(s.reason).toMatch(/^palla \+\d+ m in \d+ s, fino all'ultimo terzo$/);
    expect(s.confidence).toBeGreaterThan(0.6);
    expect(suggestionText(s)).toMatch(/^Contropiede — palla \+/);
  });

  it("positive transition: consolidation when the ball stays", () => {
    const s = one(homeBreak(1.5), tag("a", "home", "transizione_pos"));
    expect(s).toMatchObject({ phase: "consolidamento" });
    expect(s.reason).toBe("palla +14 m in 9 s, senza arrivare all'ultimo terzo");
    // The club's rules decide: with a counter-attack at 8 m and the final third from 46 m, the same clip is one.
    expect(one(homeBreak(1.5), tag("a", "home", "transizione_pos"), { counterM: 8, finalThirdStartM: 46 }).phase).toBe("contropiede");
  });

  it("negative transition: counter-press with players around the ball", () => {
    const d = homeLoss(() => [[58, 33], [61, 37], [63, 32], ...shape(30).slice(3)]);
    const s = one(d, tag("n", "away", "transizione_neg"));
    expect(s).toMatchObject({ generic: "transizione_neg", phase: "riaggressione" });
    expect(s.reason).toBe("3,0 giocatori entro 6 m dalla palla nei primi 2 s");
  });

  it("negative transition: dropping back when nobody presses and the team retreats", () => {
    const s = one(homeLoss((t) => shape(30 - Math.min(5, t - 10) * 3)), tag("n", "away", "transizione_neg"));
    expect(s.phase).toBe("ripiegamento");
    expect(s.reason).toMatch(/^baricentro arretrato di 1[0-4] m in 5 s; 0,0 giocatori entro 6 m dalla palla$/);
  });

  it("negative transition: delaying when it neither presses nor retreats", () => {
    const s = one(homeLoss(() => shape(30)), tag("n", "away", "transizione_neg"));
    expect(s.phase).toBe("temporeggiamento");
    expect(s.reason).toBe("0,0 giocatori entro 6 m dalla palla e baricentro fermo in 5 s");
  });

  it("stays generic without enough data", () => {
    const noBall = one(homeLoss(() => shape(30), (t) => (t < 10 ? [60, 34] : null)), tag("n", "away", "transizione_neg"));
    expect(noBall).toMatchObject({ phase: null, confidence: 0 });
    expect(noBall.reason).toMatch(/^dati insufficienti: palla non vista/);
    const few = one(homeLoss(() => shape(30).slice(0, 5)), tag("n", "away", "transizione_neg"));
    expect(few).toMatchObject({ phase: null });
    expect(few.reason).toBe("dati insufficienti: 5 giocatori visti dopo la perdita (ne servono 6)");
    const lostBall = data((t) => ({ ball: t < 10.3 ? [35, 34] : null, home: shape(15), away: shape(60) }));
    expect(one(lostBall, tag("a", "home", "transizione_pos")).reason).toMatch(/^dati insufficienti: palla vista \d volte/);
    // A replay over the clip: nothing to read.
    const replay = homeBreak(8);
    for (const s of replay.samples) if (s.t >= 9) Object.assign(s, { shot: "replay", objs: [], ball: null });
    expect(one(replay, tag("a", "home", "transizione_pos")).phase).toBeNull();
  });

  it("only generic transitions are looked at, and the suggestion goes on the tag", () => {
    const d = homeBreak(8);
    const tp = tag("a", "home", "transizione_pos");
    const done = { ...tag("b", "home", "transizione_pos"), attack_phase: "contropiede" };
    const list = refineTransitions({ data: d, map }, [tp, done]);
    expect(list.map((s) => s.id)).toEqual(["a"]);
    expect(genericOf(done)).toBeNull();
    const refined = applySuggestion(tp, list[0]);
    expect(refined).toMatchObject({ id: "a", attack_phase: "contropiede", defense_phase: "", start: 10, end: 25, status: "proposed" });
    expect(refined.ai_reason).toMatch(/^Da Sportscode \(x\.xml\): Possesso › Transizione\+ · Sottofase dal tracking: Contropiede — palla \+/);
    expect(genericOf(refined)).toBeNull();
    // No suggestion, or one for the other kind: the tag is untouched.
    expect(applySuggestion(tp, { ...list[0], phase: null })).toBe(tp);
    expect(applySuggestion(tp, { ...list[0], generic: "transizione_neg", phase: "riaggressione" })).toBe(tp);
    const tn = tag("n", "away", "transizione_neg");
    const byId = new Map(refineTransitions({ data: homeLoss(() => shape(30)), map }, [tn]).map((s) => [s.id, s]));
    expect(applySuggestions([tp, tn], byId)).toMatchObject([{ id: "n", defense_phase: "temporeggiamento", attack_phase: "" }]);
  });
});

describe("generic transition codes", () => {
  const book = buildCodebook();
  it("are moments without a key, out of the code window until they get one", () => {
    const [pos, neg] = ["transizione_pos", "transizione_neg"].map((id) => book.moments.find((c) => c.id === id)!);
    expect(pos).toMatchObject({ moment: "transizione", side: "attack", key: "", generic: true });
    expect(neg).toMatchObject({ moment: "transizione", side: "defense", key: "", generic: true });
    expect(keyConflicts(book).size).toBe(0);
    expect(keyForCode(book, "", false)).toBeNull();
    expect(book.moments.filter(inCodeWindow).some((c) => c.generic)).toBe(false);
    expect(book.moments.filter(inCodeWindow)).toHaveLength(book.moments.length - 2);
    const keyed = buildCodebook({ codes: { transizione_pos: { key: "N" } } });
    expect(keyed.moments.filter(inCodeWindow).map((c) => c.id)).toContain("transizione_pos");
    expect(keyForCode(keyed, "N", false)?.code.id).toBe("transizione_pos");
    expect(keyConflicts(keyed).size).toBe(0);
    for (const [generic, subs] of Object.entries(GENERIC_TRANSITIONS)) {
      for (const id of subs) expect(book.byId.get(id)).toMatchObject({ moment: "transizione", side: book.byId.get(generic)!.kind === "moment" ? (book.byId.get(generic) as { side: string }).side : "" });
    }
  });

  it("read from both sides", () => {
    const tp = tag("a", "home", "transizione_pos");
    const tn = tag("n", "away", "transizione_neg");
    expect(readEvent(tp, "home", book)).toMatchObject({ momento: "TP", name: "Transizione positiva", own: true });
    expect(readEvent(tp, "away", book)).toMatchObject({ momento: "TN", name: "Loro transizione positiva", own: false });
    expect(readEvent(tn, "home", book)).toMatchObject({ momento: "TN", name: "Transizione negativa", own: true });
    expect(readEvent(tn, "away", book)).toMatchObject({ momento: "TP", name: "Loro transizione negativa", own: false });
  });
});
