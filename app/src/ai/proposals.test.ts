import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, AnalysisSample, TagEvent } from "../api/types";
import { ballEvents, passes, penalties, phaseEdges, playerSpeeds, possessionConfidence, possessions, propose, scoreInputs, stoppages } from "./proposals";

const names = { home: "Casa", away: "Ospiti" };
const map = { "0": "home", "1": "away", home_attacks: "right" } as const;

/**
 * Home (cluster 0) attacks right. 0-10 s: home keeps the ball in its own third
 * (x 20). 10-20 s: away wins it and runs from x 60 to x 20 (towards the left
 * goal it attacks), with two home players chasing. 20-30 s: away keeps it at x 20.
 */
function match(): AnalysisData {
  const samples: AnalysisSample[] = [];
  for (let i = 0; i <= 150; i++) {
    const t = i * 0.2;
    let bx: number;
    let holder: 0 | 1;
    // The ball held moves a little (under 3 m/s): lying still for seconds it would be a stoppage.
    const kept = 20 + 3 * Math.sin(t * 0.9);
    if (t < 10) [bx, holder] = [kept, 0];
    else if (t < 20) [bx, holder] = [60 - (t - 10) * 4, 1];
    else [bx, holder] = [kept, 1];
    const objs: AnalysisObject[] = [
      [1, 0, holder, 0, 0, 0, 0, [bx + 0.5, 34]], // on the ball
      [2, 0, 1 - holder, 0, 0, 0, 0, [bx + 15, 20]], // an opponent, far
      [3, 0, 0, 0, 0, 0, 0, [bx + 4, 36]], // two home players always near the ball
      [4, 0, 0, 0, 0, 0, 0, [bx + 5, 31]],
    ];
    samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: [0.5, 0.5, 0.9, [bx, 34]] });
  }
  return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
}

describe("AI proposals", () => {
  const data = match();
  const ctx = { data, map, videoId: "v1", names };

  it("follows possession and its changes", () => {
    const p = possessions(ctx);
    expect(p.map((x) => x.side)).toEqual(["home", "away"]);
    expect(p[1].won).toBe(true);
    // In this made-up match the ball jumps 40 m at the recovery: for 0.8 s it is taken for a wrong detection
    // (as on the ball's plausible path), so the change is read when it is believed again.
    expect(p[1].start).toBeGreaterThanOrEqual(10);
    expect(p[1].start).toBeLessThanOrEqual(11);
  });

  it("keeps the two-touch rule when the rules ask for it (possessionReachM = 0)", () => {
    const p = possessions({ ...ctx, rules: { possessionReachM: 0 } });
    expect(p.map((x) => x.side)).toEqual(["home", "away"]);
    expect(p[1].won).toBe(true);
    expect(p[1].start).toBeCloseTo(10, 0);
    expect(possessionConfidence(p, "away", 12, 15)).toBeNull();
  });

  it("says how sure the possession is: sure with the ball at one team's feet, undecided between two players", () => {
    const p = possessions(ctx);
    expect(possessionConfidence(p, "home", 2, 8)!).toBeGreaterThan(0.95);
    expect(possessionConfidence(p, "away", 12, 18)!).toBeGreaterThan(0.95);
    expect(possessionConfidence(p, "home", 12, 18)!).toBeLessThan(0.05);
    // One player of each team at the same distance from the ball, all the time: it cannot tell.
    const even = match();
    for (const smp of even.samples) {
      const [bx, by] = smp.ball![3]!;
      smp.objs = [[1, 0, 0, 0, 0, 0, 0, [bx + 1, by]], [2, 0, 1, 0, 0, 0, 0, [bx - 1, by]]];
    }
    const q = possessions({ ...ctx, data: even });
    expect(possessionConfidence(q, "home", 2, 8)!).toBeCloseTo(0.5, 1);
  });

  it("does not change possession for a single sample with an opponent closer (one touch, a tackle missed)", () => {
    const touch = match();
    // At 5 s an away player is on the ball for two samples, then home has it again as before.
    for (const smp of touch.samples) if (smp.t >= 5 && smp.t < 5.3) smp.objs.push([9, 0, 1, 0, 0, 0, 0, [smp.ball![3]![0] + 0.1, 34]]);
    expect(possessions({ ...ctx, data: touch }).map((x) => x.side)).toEqual(["home", "away"]);
  });

  it("proposes phases by zone and the transition after a recovery", () => {
    const tags = propose(ctx);
    const brief = tags.map((e) => [e.moment, e.owner, e.attack_phase, e.defense_phase, Math.round(e.start), Math.round(e.end)]);
    // The transition clip starts 3 s before the recovery (how the ball was won): the possession before it ends there.
    expect(brief[0]).toEqual(["possesso", "home", "costruzione_bassa", expect.any(String), 0, 8]);
    // A counter-attack runs until 4 s after the ball reaches the final third (x 35 at 16 s).
    expect(brief[1]).toEqual(["transizione", "away", "contropiede", "riaggressione", 8, 21]);
    // Away attacks left: x 20 is its final third.
    expect(brief.at(-1)!.slice(0, 3)).toEqual(["possesso", "away", "sviluppo_alto"]);
    for (const e of tags) {
      expect(e.origin).toBe("ai");
      expect(e.status).toBe("proposed");
      expect(e.ai_score).toBeGreaterThan(0.5);
      expect(e.ai_reason).toBeTruthy();
    }
  });

  it("ignores a short spell by the other team instead of proposing the action twice", () => {
    const flip = match();
    for (const smp of flip.samples) if (smp.t >= 24 && smp.t < 25) smp.objs[0][2] = 0; // home touches it for 1 s
    const p = possessions({ ...ctx, data: flip });
    expect(p.map((x) => x.side)).toEqual(["home", "away"]);
    expect(propose({ ...ctx, data: flip }).filter((e) => e.moment === "transizione")).toHaveLength(1);
  });

  it("does not follow possession while the ball is not seen", () => {
    const lost = match();
    for (const smp of lost.samples) if (smp.t >= 4 && smp.t < 14) smp.ball = null;
    const p = possessions({ ...ctx, data: lost });
    expect(p.map((x) => [x.side, x.won])).toEqual([["home", false], ["away", false]]);
    expect(p[0].end).toBeLessThan(5);
  });

  it("sees a counter-attack from the players when the camera loses the ball", () => {
    const blind = match();
    for (const smp of blind.samples) {
      // Seen for a moment at the away player's feet after the recovery (the first 0.8 s are the jump of this made-up ball).
      if (smp.t > 11.1 && smp.t < 20) smp.ball = null;
    }
    const tr = propose({ ...ctx, data: blind }).find((e) => e.moment === "transizione")!;
    expect(tr.attack_phase).toBe("contropiede");
    expect(tr.end - tr.start).toBeGreaterThanOrEqual(6);
  });

  it("does not call a recovery lost again at once a consolidation", () => {
    const quick = match();
    // Away wins it at 10 s but home takes it back at 13 s, with no forward run.
    for (const smp of quick.samples) {
      const t = smp.t;
      const holder = t < 10 ? 0 : t < 13 ? 1 : 0;
      smp.objs = [
        [1, 0, holder, 0, 0, 0, 0, [40.5, 34]],
        [2, 0, 1 - holder, 0, 0, 0, 0, [55, 20]],
      ];
      smp.ball = [0.5, 0.5, 0.9, [40, 34]];
    }
    expect(propose({ ...ctx, data: quick }).some((e) => e.moment === "transizione" && e.owner === "away")).toBe(false);
  });

  it("does not propose where the analyst already tagged or rejected", () => {
    const manual = { id: "m", video_id: "v1", kind: "moment", moment: "possesso", owner: "home", start: 0, end: 10, status: "confirmed" } as TagEvent;
    const rejected = { ...manual, id: "r", start: 20, end: 30, status: "rejected" } as TagEvent;
    const tags = propose({ ...ctx, existing: [manual, rejected] });
    expect(tags.some((e) => e.start < 10)).toBe(false); // the transition's lead stops at the analyst's tag
    expect(tags.some((e) => e.start >= 20)).toBe(false);
    expect(tags.length).toBeGreaterThan(0);
  });
});

describe("phases from the shape of the team", () => {
  /**
   * Home keeps the ball in its own third (x 20) for 24 s. The away players stand at the given x
   * (away defends the goal at x 105, so its line height is 105 - x).
   */
  function holding(awayX: number[], ball = 20): AnalysisData {
    const samples: AnalysisSample[] = [];
    for (let i = 0; i <= 120; i++) {
      const t = i * 0.2;
      // The ball moves a little (3 m/s at most): a still ball with still players would be a stoppage.
      const bx = ball + 4 * Math.sin(t * 0.8);
      const objs: AnalysisObject[] = [[1, 0, 0, 0, 0, 0, 0, [bx + 0.5, 34]]];
      awayX.forEach((x, k) => objs.push([10 + k, 0, 1, 0, 0, 0, 0, [x, 8 + k * 7]]));
      samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: [0.5, 0.5, 0.9, [bx, 34]] });
    }
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }
  const phase = (awayX: number[], extra: Record<string, unknown> = {}, ball = 20) => {
    const tags = propose({ data: holding(awayX, ball), map, videoId: "v1", names, ...extra }).filter((e) => e.moment === "possesso");
    expect(tags).toHaveLength(1);
    return tags[0];
  };
  const low = [85, 85, 85, 85, 70, 70, 70, 70]; // line 20 m
  const mid = [67, 67, 67, 67, 55, 55, 55, 55]; // line 38 m
  const highPressing = [55, 55, 55, 55, 30, 30, 30, 30]; // line 50 m, four players in the first 40 m of home's half
  const highNoPress = [55, 55, 55, 55, 50, 50, 50, 50]; // line 50 m, nobody that far forward

  it("reads the block from the line of the defenders, not from where the ball is", () => {
    // The ball is in home's own third in all of them: the old rule always said blocco medio here.
    expect(phase(low).defense_phase).toBe("blocco_basso");
    expect(phase(mid).defense_phase).toBe("blocco_medio");
    expect(phase(highPressing).defense_phase).toBe("pressing_alto");
    expect(phase(highNoPress).defense_phase).toBe("blocco_medio");
  });

  it("says why, with the numbers", () => {
    const reason = phase(low).ai_reason;
    expect(reason).toContain("linea di Ospiti a 20 m");
    expect(reason).toContain("giocatori nei primi 40 m");
  });

  it("follows the club's own rules", () => {
    expect(phase(low, { rules: { lineLowM: 15 } }).defense_phase).toBe("blocco_medio");
    expect(phase(mid, { rules: { lineLowM: 40, lineHighM: 60 } }).defense_phase).toBe("blocco_basso");
    expect(phase(highPressing, { rules: { pressPlayers: 5 } }).defense_phase).toBe("blocco_medio");
    expect(phase(low, { rules: { buildUpEndM: 15, finalThirdStartM: 60 } }).attack_phase).toBe("sviluppo_medio");
    expect(propose({ data: holding(low), map, videoId: "v1", names, rules: { minClipS: 30 } })).toHaveLength(0);
  });

  it("falls back on the ball's zone when too few players are seen to measure the line", () => {
    const few = phase([85, 85, 70]);
    expect(few.defense_phase).toBe("blocco_medio");
    expect(few.ai_reason).toContain("non misurabile");
  });

  it("fills in the pressure on the ball carrier, if the club wants it", () => {
    expect(phase(low).labels).toEqual({ pressione_avv: "libera" });
    expect(phase([85, 85, 85, 24, 24, 85, 70, 70]).labels).toEqual({ pressione_avv: "contrastata" });
    expect(phase(low, { rules: { fillLabels: false } }).labels).toEqual({});
    expect(phase(low, { rules: { pressureM: 4, pressurePlayers: 1 } }).labels).toEqual({ pressione_avv: "libera" });
  });

  it("says when the line is right on a threshold, and trusts the phase less", () => {
    const edge = phase([76, 76, 76, 76, 60, 60, 60, 60]); // line 29 m: a metre above the low block
    expect(edge.defense_phase).toBe("blocco_medio");
    expect(edge.ai_reason).toContain("al limite tra blocco medio e blocco basso: linea a 29 m, soglia 28 m");
    expect(phaseEdges(edge.ai_reason)).toEqual([{ what: "linea", between: ["blocco medio", "blocco basso"], measured: 29, threshold: 28 }]);
    // The same picture well clear of the thresholds scores higher; the closer to the threshold, the lower.
    const clear = phase(mid);
    expect(phaseEdges(clear.ai_reason)).toEqual([]);
    expect(edge.ai_score!).toBeLessThan(clear.ai_score!);
    expect(phase([77, 77, 77, 77, 60, 60, 60, 60]).ai_score!).toBeLessThan(edge.ai_score!);
    const below = phase([78.5, 78.5, 78.5, 78.5, 60, 60, 60, 60]); // 26.5 m: low block, but only just
    expect(below.defense_phase).toBe("blocco_basso");
    expect(below.ai_reason).toContain("al limite tra blocco basso e blocco medio: linea a 26,5 m, soglia 28 m");
  });

  it("the high threshold is a limit only where it splits pressing alto from blocco medio", () => {
    // Line 46 m, a metre above the threshold: with four players forward it is a high press that could be a mid block…
    const press = phase([59, 59, 59, 59, 30, 30, 30, 30]);
    expect(press.defense_phase).toBe("pressing_alto");
    expect(phaseEdges(press.ai_reason)).toEqual([{ what: "linea", between: ["pressing alto", "blocco medio"], measured: 46, threshold: 45 }]);
    // …with nobody forward it is a mid block on both sides of the threshold: nothing to say.
    expect(phaseEdges(phase([59, 59, 59, 59, 50, 50, 50, 50]).ai_reason)).toEqual([]);
  });

  it("the margin is a rule: wider, narrower, or off; the doubt never hides a proposal", () => {
    const line29 = [76, 76, 76, 76, 60, 60, 60, 60];
    const off = phase(line29, { rules: { edgeMarginM: 0 } });
    expect(off.ai_reason).not.toContain("al limite");
    expect(off.ai_score).toBe(phase(mid).ai_score);
    expect(phase(line29, { rules: { edgeMarginM: 1 } }).ai_reason).not.toContain("al limite");
    const line34 = [71, 71, 71, 71, 55, 55, 55, 55];
    expect(phase(line34).ai_reason).not.toContain("al limite");
    expect(phase(line34, { rules: { edgeMarginM: 8 } }).ai_reason).toContain("al limite tra blocco medio e blocco basso: linea a 34 m, soglia 28 m");
    // A threshold of reliability just under the full score: the lowered score stops at it, the proposal stays.
    const kept = phase(line29, { rules: { minScore: 0.95 } });
    expect(kept.ai_score).toBe(0.95);
  });

  it("does not fill in the pressure where the phase has no such descriptor", () => {
    // Ball at x 80: home's final third (sviluppo alto).
    expect(phase([95, 95, 95, 95, 90, 90, 90, 90], {}, 80).labels).toEqual({});
  });
});

describe("events from the ball's path", () => {
  const map = { "0": "home", "1": "away", home_attacks: "right" } as const;
  /** Home attacks right; the ball follows `path(t)` for 6 s, a home player always on it. */
  function play(path: (t: number) => [number, number]): AnalysisData {
    const samples: AnalysisSample[] = [];
    for (let i = 0; i <= 30; i++) {
      const t = i * 0.2;
      const [x, y] = path(t);
      samples.push({
        t, shot: "campo_largo", cut: i === 0, q: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        objs: [[1, 0, 0, 0, 0, 0, 0, [x - 0.5, y]], [2, 0, 1, 0, 0, 0, 0, [x - 20, y + 10]]], ball: [0.5, 0.5, 0.9, [x, y]],
      });
    }
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }
  const events = (data: AnalysisData) => {
    const ctx = { data, map, videoId: "v1", names };
    return ballEvents(ctx, { home: "right", away: "left" }, possessions(ctx)).map((e) => [e.code, e.owner, Math.round(e.at!)]);
  };

  it("finds a shot heading for the goal mouth", () => {
    // Dribbles up to x 80, then shoots at 25 m/s towards the centre of the right goal.
    const shot = play((t) => (t < 3 ? [65 + t * 5, 34] : [80 + (t - 3) * 25, 34]));
    expect(events(shot)).toContainEqual(["tiro", "home", 3]);
  });

  it("finds a cross from the wing into the box, and the ball entering the box", () => {
    // Along the right wing (y 62) to x 95, then crossed to the penalty spot.
    const cross = play((t) => (t < 3 ? [80 + t * 5, 62] : t < 4 ? [95 - (t - 3) * 1, 62 - (t - 3) * 26] : [94, 36]));
    const found = events(cross);
    expect(found).toContainEqual(["cross", "home", 3]);
    expect(found.some(([code]) => code === "ingresso_area")).toBe(true);
    expect(found.some(([code]) => code === "tiro")).toBe(false);
  });

  /** The same play with the ball not seen in (from, to), and its proposals of one code under the given rules. */
  const hidden = (data: AnalysisData, from: number, to: number): AnalysisData => ({ ...data, samples: data.samples.map((s) => (s.t > from && s.t < to ? { ...s, ball: null } : s)) });
  const found = (data: AnalysisData, code: string, rules: Record<string, number> = {}) => {
    const ctx = { data, map, videoId: "v1", names, rules };
    return ballEvents(ctx, { home: "right", away: "left" }, possessions(ctx)).filter((e) => e.code === code);
  };

  it("finds a cross that is not yet 8 m across at its first step inside the box", () => {
    // From 4 m outside the box (y 58), 20 m/s across: the first sample in the box is only 4 m from the kick.
    const cross = play((t) => (t < 3 ? [80 + t * 5, 58] : t < 4 ? [95, 58 - (t - 3) * 20] : [95, 38]));
    expect(found(cross, "cross").map((e) => Math.round(e.at!))).toEqual([3]);
  });

  it("finds a cross whose flight is not seen, if the club wants it", () => {
    // Along the wing to x 95, then the ball is lost for 1.2 s and is next seen by the penalty spot.
    const cross = hidden(play((t) => (t <= 3 ? [80 + t * 5, 62] : [94, 36])), 3, 4.2);
    const [e] = found(cross, "cross");
    expect(Math.round(e.at!)).toBe(3);
    expect(e.owner).toBe("home");
    expect(e.ai_reason).toContain("senza vederne il volo");
    expect(found(cross, "cross", { crossGapS: 0 })).toHaveLength(0);
    // Out of sight for longer than the setting: no longer a cross.
    expect(found(cross, "cross", { crossGapS: 1 })).toHaveLength(0);
    // Slower than a pass (the same 26 m in 4 s): carried or passed along, not crossed.
    const slow = hidden(play((t) => (t <= 1 ? [90 + t * 5, 62] : [94, 36])), 1, 5);
    expect(found(slow, "cross", { crossGapS: 5 })).toHaveLength(0);
  });

  it("measures where a cross starts with the club's own rules", () => {
    // From 16 m off the middle (inside the width of the box): a cross only if the club says so.
    const inside = play((t) => (t < 3 ? [80 + t * 5, 50] : t < 4 ? [95, 50 - (t - 3) * 20] : [95, 30]));
    expect(found(inside, "cross")).toHaveLength(0);
    expect(found(inside, "cross", { crossWideM: 15 })).toHaveLength(1);
  });

  it("finds a shot whose flight is not seen: from an attacker's feet to the goal mouth", () => {
    // Dribbles to x 80 (25 m out), then the ball is lost for a second and is next seen in the keeper's hands.
    const shot = hidden(play((t) => (t <= 3 ? [65 + t * 5, 34] : [101, 35])), 3, 4);
    const [e] = found(shot, "tiro");
    expect([e.owner, Math.round(e.at!)]).toEqual(["home", 3]);
    expect(e.ai_reason).toContain("non vista");
    expect(found(shot, "tiro", { shotGapS: 0, shotOutS: 0 })).toHaveLength(0);
    // From too far out it is a long pass to the keeper.
    expect(found(shot, "tiro", { shotRangeM: 20 })).toHaveLength(0);
  });

  it("finds a shot never seen again until the ball lies for the goal kick", () => {
    const shot = hidden(play((t) => (t <= 3 ? [65 + t * 5, 34] : [99.5, 30])), 3, 5.6);
    const [e] = found(shot, "tiro");
    expect([e.owner, Math.round(e.at!)]).toEqual(["home", 3]);
    expect(e.ai_reason).toContain("rimessa dal fondo");
    expect(found(shot, "tiro", { shotOutS: 0 })).toHaveLength(0);
  });

  /**
   * Home attacks right: dribbles to x 80, shoots at t 3 wide of the post (heading 18 m off the middle), the ball seen
   * by the goal line until 8 s, then lying for the goal kick at the edge of the goal area from 11 s to 17 s, an away
   * player by it. `elsewhere`: the ball seen at midfield in that time instead, play going on.
   */
  function wide(elsewhere = false): AnalysisData {
    const samples: AnalysisSample[] = [];
    for (let i = 0; i <= 85; i++) {
      const t = i * 0.2;
      let ball: [number, number] | null;
      if (t <= 3) ball = [65 + t * 5, 34];
      else if (t < 3.8) ball = [80 + (t - 3) * 25, 34 + (t - 3) * 18];
      else if (t < 8) ball = [102, 49];
      else if (t < 11) ball = elsewhere ? [50, 34] : null;
      else ball = [99.5, 30];
      const home: [number, number] = t <= 3 && ball ? [ball[0] - 0.5, ball[1]] : [80, 34];
      const away: [number, number] = t >= 11 ? [99, 30] : [95, 34];
      samples.push({
        t, shot: "campo_largo", cut: i === 0, q: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        objs: [[1, 0, 0, 0, 0, 0, 0, home], [2, 0, 1, 0, 0, 0, 0, away]], ball: ball ? [0.5, 0.5, 0.9, ball] : null,
      });
    }
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }

  it("finds a shot wide or over from the goal kick after it, the ball seen meanwhile", () => {
    const shots = found(wide(), "tiro");
    expect(shots.map((e) => [e.owner, Math.round(e.at!)])).toEqual([["home", 3]]);
    expect(shots[0].ai_reason).toContain("ferma davanti alla porta dopo 8 s");
    expect(found(wide(), "tiro", { shotOutS: 0 })).toHaveLength(0);
  });

  it("finds no shot from a goal kick when play went on elsewhere since the kick", () => {
    expect(found(wide(true), "tiro")).toHaveLength(0);
  });

  it("proposes one shot, not two, when the same shot is also seen flying into the goal mouth", () => {
    // The shot seen flying into the goal mouth, then the goal kick: one shot.
    const data = wide();
    data.samples = data.samples.map((s) => (s.t > 3 && s.t < 3.8 ? { ...s, ball: [0.5, 0.5, 0.9, [80 + (s.t - 3) * 25, 34]] } : s));
    expect(found(data, "tiro").map((e) => Math.round(e.at!))).toEqual([3]);
  });

  it("finds the ball entering the box across a stretch where it is not seen", () => {
    // Carried towards the box at 3 m/s; lost from sight 0.7 m outside it and seen again, at the player's feet, 3 m inside.
    const carry = play((t) => [80 + t * 3, 40]);
    expect(found(carry, "ingresso_area").map((e) => Math.round(e.at!))).toEqual([3]);
    const gap = hidden(carry, 2.6, 3.8);
    const [e] = found(gap, "ingresso_area");
    expect([e.owner, e.at]).toEqual(["home", 3.8]);
    expect(e.ai_reason).toContain("non vista per 1,2 s prima");
    // What it was scored on says so (the score itself is the same for every entry: eventScore.ts).
    expect(scoreInputs(e)!.x.gap).toBe(1);
    expect(scoreInputs(e)!.x.wait).toBeCloseTo(1.2, 5);
    expect(scoreInputs(found(carry, "ingresso_area")[0])!.x.gap).toBe(0);
    expect(scoreInputs(e)!.visibility).toBeLessThan(scoreInputs(found(carry, "ingresso_area")[0])!.visibility);
    expect(found(gap, "ingresso_area", { entryGapS: 0 })).toHaveLength(0);
    // Out of sight for longer than the rule allows: not read.
    expect(found(gap, "ingresso_area", { entryGapS: 1 })).toHaveLength(0);
    // Found in the box from the other half in a moment: no ball flies like that, a wrong detection.
    const jump = hidden(play((t) => (t <= 2.6 ? [50 + t, 40] : [95, 40])), 2.6, 3.4);
    expect(found(jump, "ingresso_area")).toHaveLength(0);
  });

  it("does not take a back-pass of the team that has the ball for a shot at its own goal", () => {
    // The same picture as the shot above, but the ball is the defenders': away holds it for 3 s 25 m from the goal
    // it defends and plays it back hard to the keeper.
    const shot = play((t) => (t < 3 ? [65 + t * 5, 34] : [80 + (t - 3) * 25, 34]));
    const back: AnalysisData = { ...shot, samples: shot.samples.map((s) => ({ ...s, objs: s.objs.map((o): AnalysisObject => [o[0], o[1], o[2] === 0 ? 1 : 0, o[3], o[4], o[5], o[6], o[7]]) })) };
    expect(found(shot, "tiro")).toHaveLength(1);
    expect(found(back, "tiro")).toHaveLength(0);
    // Switched off, it is read as before: a shot of the team attacking that goal.
    expect(found(back, "tiro", { shotHolderS: 0 }).map((e) => e.owner)).toEqual(["home"]);
    // Only once the defenders have had it for as long as the rule says.
    expect(found(back, "tiro", { shotHolderS: 5 })).toHaveLength(1);
  });

  it("finds a header or first-time finish from close in, slower than a shot", () => {
    // A cross flies in at 14 m/s to an attacker 8 m out, who turns it towards goal at 9 m/s.
    const header = play((t) => (t < 1 ? [97, 64] : t < 3 ? [97, 64 - (t - 1) * 14] : [97 + (t - 3) * 9, 36 - (t - 3) * 2]));
    for (const s of header.samples) if (s.ball && s.ball[3]![0] > 105) s.ball = null;
    const [e] = found(header, "tiro");
    expect([e.owner, Math.round(e.at!)]).toEqual(["home", 3]);
    expect(e.ai_reason).toContain("di prima o di testa");
    expect(found(header, "tiro", { shotCloseM: 0 })).toHaveLength(0);
  });
});

describe("direct play", () => {
  const map = { "0": "home", "1": "away", home_attacks: "right" } as const;
  /**
   * Home attacks right. 0-3 s a home defender has the ball around x 22; at 3 s he plays it long: 47 m in 2.6 s.
   * It lands at x 71 where an away defender takes it (or a home forward, with `won`) and keeps it.
   */
  function longBall(won = false, flightSeen = true): AnalysisData {
    const samples: AnalysisSample[] = [];
    for (let i = 0; i <= 80; i++) {
      const t = i * 0.2;
      const flying = t > 3 && t < 5.6;
      const x = t <= 3 ? 20 + t * 1.5 : flying ? 24.5 + (t - 3) * 18 : 71.3 + Math.sin(t) * 3;
      const objs: AnalysisObject[] = [
        [1, 0, 0, 0, 0, 0, 0, [t <= 3 ? x - 0.5 : 24, 34]], // the defender who plays it
        [2, 0, won ? 0 : 1, 0, 0, 0, 0, [flying || t <= 3 ? 71 : x + 0.4, 34.3]], // who gets it
        [3, 0, 1, 0, 0, 0, 0, [60, 20]],
        [4, 0, 0, 0, 0, 0, 0, [40, 50]],
      ];
      samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: flying && !flightSeen ? null : [0.5, 0.5, 0.9, [x, 34]] });
    }
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }
  const direct = (data: AnalysisData, rules: Record<string, number | boolean> = {}) =>
    propose({ data, map, videoId: "v1", names, rules }).filter((e) => e.attack_phase === "gioco_diretto");

  it("proposes the long ball for both teams: gioco diretto and difesa palla lunga", () => {
    const [e] = direct(longBall());
    expect([e.kind, e.moment, e.owner, e.defense_phase]).toEqual(["moment", "possesso", "home", "difesa_palla_lunga"]);
    // From 3 s before the kick (here the start of play) to the recovery of the other team.
    expect(e.start).toBe(0);
    expect(e.end).toBeGreaterThan(5.4);
    expect(e.ai_reason).toContain("Palla lunga di Casa");
    expect(e.ai_original).toMatchObject({ attack_phase: "gioco_diretto", start: e.start, end: e.end });
    // The duel as each team reads it: lost by who played the ball, won by who defended it.
    expect(e.labels).toMatchObject({ duello: "perso", duello_d: "vinto" });
  });

  it("gives room to the long ball: the phases around it do not overlap it", () => {
    const tags = propose({ data: longBall(true), map, videoId: "v1", names }).filter((e) => e.kind === "moment").sort((a, b) => a.start - b.start);
    const e = tags.find((x) => x.attack_phase === "gioco_diretto")!;
    expect(e.labels).toMatchObject({ duello: "vinto", duello_d: "perso", seconda_palla: "nostra", seconda_d: "loro" });
    // Kept by the same team: the clip runs on for the second ball (directTailS after it lands).
    expect(e.end).toBeCloseTo(5.6 + 6, 0);
    for (let i = 1; i < tags.length; i++) expect(tags[i].start).toBeGreaterThanOrEqual(tags[i - 1].end);
  });

  it("reads it from where the ball is found when its flight is not seen", () => {
    const [e] = direct(longBall(false, false));
    expect(e.owner).toBe("home");
    expect(e.ai_reason).toContain("senza vederne il volo");
  });

  it("follows the club's own rules, and can be switched off", () => {
    expect(direct(longBall(), { directS: 0 })).toHaveLength(0);
    expect(direct(longBall(), { directM: 50 })).toHaveLength(0);
    expect(direct(longBall(), { directToM: 80 })).toHaveLength(0);
    expect(direct(longBall(), { directFromM: 20 })).toHaveLength(0);
    expect(direct(longBall(), { directS: 1.5 })).toHaveLength(0);
    expect(direct(longBall(), { fillLabels: false })[0].labels).toEqual({});
  });
});

describe("play stopped", () => {
  /**
   * 12 players. 0-12 s home plays (everyone runs, ball moves); 12-22 s a foul:
   * everyone stands, ball still; 22-34 s away restarts and plays.
   */
  function stopped(): AnalysisData {
    const samples: AnalysisSample[] = [];
    for (let i = 0; i <= 170; i++) {
      const t = i * 0.2;
      const still = t >= 12 && t < 22;
      const run = still ? 12 * 3 : t * 3; // 3 m/s, frozen during the stoppage
      const holder = t < 12 ? 0 : 1;
      const bx = still ? 50 : 30 + ((run % 40) as number);
      const objs: AnalysisObject[] = Array.from({ length: 12 }, (_, k): AnalysisObject =>
        [k + 1, 0, k % 2, 0, 0, 0, 0, [10 + k * 7 + (k === holder ? 0 : (run % 10)), 10 + k * 4]]);
      objs[holder] = [holder + 1, 0, holder, 0, 0, 0, 0, [bx + 0.5, 34]];
      samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: [0.5, 0.5, 0.9, [bx, 34]] });
    }
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }

  it("finds the stoppage and proposes nothing in it, nor a transition at the restart", () => {
    const data = stopped();
    const [pause] = stoppages(data);
    expect(pause[0]).toBeGreaterThan(10);
    expect(pause[0]).toBeLessThan(14);
    expect(pause[1]).toBeGreaterThan(20);
    const ctx = { data, map, videoId: "v1", names };
    const p = possessions(ctx);
    expect(p.find((x) => x.side === "away")?.won).toBe(false);
    const tags = propose(ctx).filter((e) => e.kind === "moment");
    expect(tags.some((e) => e.start < 18 && e.end > 15)).toBe(false);
    expect(tags.some((e) => e.moment === "transizione")).toBe(false);
  });

  /**
   * 12 players who never stop running (3 m/s): by the players alone play is never stopped.
   * The ball follows `ball(t)`; null = not seen.
   */
  function running(ball: (t: number) => [number, number] | null): AnalysisData {
    const samples: AnalysisSample[] = [];
    for (let i = 0; i <= 150; i++) {
      const t = i * 0.2;
      const objs: AnalysisObject[] = Array.from({ length: 12 }, (_, k): AnalysisObject =>
        [k + 1, 0, k % 2, 0, 0, 0, 0, [10 + k * 7 + ((t * 3) % 10), 10 + k * 4]]);
      const b = ball(t);
      samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: b ? [0.5, 0.5, 0.9, b] : null });
    }
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }

  it("starts the stoppage when the ball goes out over a line, before anyone slows down", () => {
    // Rolls to the touchline (y 68 at 10 s), is not seen for 8 s (out, then in the hands), comes back in at 18 s.
    const out = running((t) => (t <= 10 ? [50, 34 + t * 3.4] : t < 18 ? null : [50 - (t - 18) * 3, 66 - (t - 18) * 2]));
    const [pause, ...others] = stoppages(out);
    expect(others).toHaveLength(0);
    expect(pause[0]).toBeCloseTo(10, 0);
    expect(pause[1]).toBeCloseTo(18, 0);
    expect(stoppages(out, { stopOutS: 0 })).toHaveLength(0);
    // Not seen for less than the setting: it may just be hidden.
    expect(stoppages(out, { stopOutS: 10 })).toHaveLength(0);
    // Lost from sight in the middle of the pitch, going nowhere near a line: that is not the ball going out.
    const lost = running((t) => (t <= 10 ? [50 + t, 34] : t < 18 ? null : [60, 34 + (t - 18) * 3]));
    expect(stoppages(lost)).toHaveLength(0);
  });

  it("takes a ball kicked towards a line and lost from sight for a ball gone out", () => {
    // Kicked from 12 m inside towards the touchline at 10 m/s and lost at once.
    const out = running((t) => (t <= 9.8 ? [50, 50] : t <= 10 ? [50, 52] : t < 18 ? null : [50 - (t - 18) * 3, 60]));
    const [pause] = stoppages(out, { stopStillS: 0 });
    expect(pause[0]).toBeCloseTo(10, 0);
  });

  it("calls a ball lying still for seconds a stoppage, whatever the players do", () => {
    // The ball waits at the spot of a free kick from 10 to 20 s while everybody keeps moving.
    const still = running((t) => (t < 10 ? [t * 5, 34] : t < 20 ? [50, 34] : [50 + (t - 20) * 5, 34]));
    const [pause, ...others] = stoppages(still);
    expect(others).toHaveLength(0);
    expect(pause[0]).toBeCloseTo(10, 0);
    expect(pause[1]).toBeCloseTo(20, 0);
    expect(stoppages(still, { stopStillS: 0 })).toHaveLength(0);
    expect(stoppages(still, { stopStillS: 12 })).toHaveLength(0);
  });

  it("measures each player's speed on a line fitted over two seconds, not on two positions", () => {
    // 12 players walking at 1 m/s, each position off by up to a metre as in a video (the same wobble every time).
    const wobble = (i: number, k: number) => {
      const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
      return (v - Math.floor(v)) * 2 - 1;
    };
    const samples: AnalysisSample[] = [];
    for (let i = 0; i <= 100; i++) {
      const t = i * 0.2;
      const objs: AnalysisObject[] = Array.from({ length: 12 }, (_, k): AnalysisObject =>
        [k + 1, 0, k % 2, 0, 0, 0, 0, [20 + t + wobble(i, k), 10 + k * 4 + wobble(i + 3, k)]]);
      samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: null });
    }
    const data: AnalysisData = { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
    const speeds = playerSpeeds(data).slice(10, 90) as number[];
    expect(Math.max(...speeds)).toBeLessThan(1.5);
    expect(Math.min(...speeds)).toBeGreaterThan(0.6);
    // Two positions a second apart, a metre off each, would say up to 3 m/s: walking players read as running.
    const twoPoints = samples.slice(10, 90).map((s, j) => {
      const prev = samples[10 + j - 5];
      const v = s.objs.map((o, k) => Math.hypot(o[7]![0] - prev.objs[k][7]![0], o[7]![1] - prev.objs[k][7]![1])).sort((a, b) => a - b);
      return v[6];
    });
    expect(Math.max(...twoPoints)).toBeGreaterThan(1.5);
    // Without the wobble the fit is exact; fewer than 6 players measured, or a track seen for a moment only: no speed.
    const exact: AnalysisData = { ...data, samples: samples.map((s, i) => ({ ...s, objs: s.objs.map((o, k): AnalysisObject => [o[0], 0, o[2], 0, 0, 0, 0, [20 + s.t * 2, 10 + k * 4 + i * 0]]) })) };
    expect(playerSpeeds(exact)[50]).toBeCloseTo(2, 6);
    const few: AnalysisData = { ...data, samples: samples.map((s) => ({ ...s, objs: s.objs.slice(0, 5) })) };
    expect(playerSpeeds(few)[50]).toBeNull();
    const broken: AnalysisData = { ...data, samples: samples.map((s, i) => ({ ...s, objs: s.objs.map((o): AnalysisObject => [o[0] + i * 100, 0, o[2], 0, 0, 0, 0, o[7]]) })) };
    expect(playerSpeeds(broken)[50]).toBeNull();
  });

  it("measures the players' pace with the club's own rules", () => {
    const data = stopped();
    expect(stoppages(data, { stopStillS: 0, stopOutS: 0 })).toHaveLength(1);
    expect(stoppages(data, { stopStillS: 0, stopOutS: 0, stopMinS: 12 })).toHaveLength(0);
    // The same document under other rules is computed again, not read from the first answer.
    expect(stoppages(data, { stopStillS: 0, stopOutS: 0 })).toHaveLength(1);
  });
});

describe("passaggi dai cambi di velocità del pallone (non ancora usati per le proposte)", () => {
  /** A ball carried at 2 m/s by a home player, passed at `pace` m/s along the pitch at 2 s, received 20 m on by `receiver`. */
  function passing(pace: number, receiver: 0 | 1, hideFrom?: number): AnalysisData {
    const samples: AnalysisSample[] = [];
    const arrive = 2 + 20 / pace;
    for (let i = 0; i <= 40; i++) {
      const t = Math.round(i * 0.2 * 10) / 10;
      const bx = t <= 2 ? 30 + t * 2 : t <= arrive ? 34 + (t - 2) * pace : 54 + (t - arrive) * 1.5;
      const objs: AnalysisObject[] = [
        [1, 0, 0, 0, 0, 0, 0, [Math.min(34, 30 + t * 2) + 0.4, 34]], // the passer stays where he kicked
        [2, 0, receiver, 0, 0, 0, 0, [t <= arrive ? 54.5 : bx + 0.4, 34.5]], // the receiver waits, then carries it
        [3, 0, 1, 0, 0, 0, 0, [80, 10]],
      ];
      const hidden = hideFrom !== undefined && t >= hideFrom;
      samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: hidden ? null : [0.5, 0.5, 0.9, [bx, 34]] });
    }
    return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
  }
  const ctxOf = (data: AnalysisData) => ({ data, map, videoId: "v", names });

  it("legge il calcio, chi lo fa, dove arriva e se è riuscito", () => {
    const [p, ...rest] = passes(ctxOf(passing(15, 0)));
    expect(rest).toHaveLength(0);
    expect(p.side).toBe("home");
    expect(p.t).toBeCloseTo(2, 1);
    expect(p.from[0]).toBeCloseTo(34, 0);
    expect(p.complete).toBe(true);
    expect(p.receiver).toBe("home");
    expect(p.to![0]).toBeGreaterThan(50);
    expect(p.endT!).toBeGreaterThan(3);
    // The same ball received by an opponent: found, not complete.
    const [lost] = passes(ctxOf(passing(15, 1)));
    expect([lost.side, lost.receiver, lost.complete]).toEqual(["home", "away", false]);
  });

  it("portare palla non è un passaggio; col volo non visto il calcio resta ma l'arrivo non si sa", () => {
    expect(passes(ctxOf(passing(2, 0)))).toHaveLength(0);
    const [p] = passes(ctxOf(passing(15, 0, 2.6)));
    expect(p.side).toBe("home");
    expect([p.to, p.endT, p.receiver, p.complete]).toEqual([null, null, null, null]);
  });
});

/**
 * A penalty for home (cluster 0, attacking right: the spot is at x 94). From 0 to 12 s play is stopped: the ball lies on
 * the spot, the keeper (kind 1, away) stands on his line, the taker by the ball, the others still outside the box. At
 * 12 s the kick: the ball is next seen in the goal, and the players run into the box. With `playOn` nobody stops and the
 * spot's sightings alternate with the real ball's.
 */
function penaltyMatch(opts: { crowd?: boolean; keeperOff?: boolean; playOn?: boolean } = {}): AnalysisData {
  const samples: AnalysisSample[] = [];
  for (let i = 0; i <= 100; i++) {
    const t = i * 0.2;
    const after = t > 12;
    // Play going on elsewhere (the painted spot read as the ball): everybody running.
    const run = opts.playOn ? 4 * Math.sin(t * 1.3) : 0;
    const objs: AnalysisObject[] = [
      [1, 1, 1, 0, 0, 0, 0, [opts.keeperOff ? 96 : 104.5, 34]], // the keeper
      [2, 0, 0, 0, 0, 0, 0, [after ? 97 : 92.5, 35]], // the taker
    ];
    // Eight others on the edge of the box (x under 88.5), or inside it.
    for (let k = 0; k < 8; k++) {
      const x = after ? 95 : opts.crowd ? 92 + (k % 3) : 84 + run;
      objs.push([10 + k, 0, k % 2, 0, 0, 0, 0, [x, 20 + 4 * k]]);
    }
    // With play going on, the painted spot is read as the ball only now and then: the real ball is seen in midfield.
    const ball: [number, number] = after ? [104, 35] : opts.playOn && i % 2 ? [50 + 6 * t, 30] : [94 + 0.05 * Math.sin(t), 34];
    samples.push({ t, shot: "campo_largo", cut: i === 0, q: 0.9, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: [0.9, 0.5, 0.8, ball] });
  }
  return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
}

describe("Penalties", () => {
  const dir = { home: "right", away: "left" } as const;
  const ctxOf = (data: AnalysisData) => ({ data, map, videoId: "v1", names });

  it("proposes the codebook's «Rigore» for the team that takes it, around the kick", () => {
    const [p, ...rest] = penalties(ctxOf(penaltyMatch()), dir);
    expect(rest).toEqual([]);
    expect([p.kind, p.moment, p.owner, p.attack_phase, p.defense_phase]).toEqual(["moment", "palla_inattiva", "home", "rigore", ""]);
    // Kick at the last sighting on the spot (12 s); the clip is the button's 3 s before and 8 after.
    expect(p.start).toBeCloseTo(9, 0);
    expect(p.end).toBeCloseTo(20, 0);
    expect(p.ai_original).toMatchObject({ moment: "palla_inattiva", attack_phase: "rigore" });
    expect(p.ai_reason).toContain("dischetto");
  });

  it("is among the proposals of the match", () => {
    const all = propose(ctxOf(penaltyMatch()));
    expect(all.filter((e) => e.attack_phase === "rigore").length).toBe(1);
  });

  it("is not a penalty with the box full of players (a corner, play in the box)", () => {
    expect(penalties(ctxOf(penaltyMatch({ crowd: true })), dir)).toEqual([]);
  });

  it("is not a penalty without the keeper on his line", () => {
    expect(penalties(ctxOf(penaltyMatch({ keeperOff: true })), dir)).toEqual([]);
  });

  it("is not a penalty while play goes on (the painted spot read as the ball)", () => {
    expect(penalties(ctxOf(penaltyMatch({ playOn: true })), dir)).toEqual([]);
  });
});
