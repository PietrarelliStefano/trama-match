import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, AnalysisSample, TagEvent } from "../api/types";
import { ballEvents, possessions, propose, stoppages } from "./proposals";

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
    if (t < 10) [bx, holder] = [20, 0];
    else if (t < 20) [bx, holder] = [60 - (t - 10) * 4, 1];
    else [bx, holder] = [20, 1];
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
    expect(p[1].start).toBeCloseTo(10, 0);
  });

  it("proposes phases by zone and the transition after a recovery", () => {
    const tags = propose(ctx);
    const brief = tags.map((e) => [e.moment, e.owner, e.attack_phase, e.defense_phase, Math.round(e.start), Math.round(e.end)]);
    // The transition clip starts 3 s before the recovery (how the ball was won): the possession before it ends there.
    expect(brief[0]).toEqual(["possesso", "home", "costruzione_bassa", expect.any(String), 0, 7]);
    // A counter-attack runs until 4 s after the ball reaches the final third (x 35 at 16 s).
    expect(brief[1]).toEqual(["transizione", "away", "contropiede", "riaggressione", 7, 20]);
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
      if (smp.t > 10.4 && smp.t < 20) smp.ball = null;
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
});
