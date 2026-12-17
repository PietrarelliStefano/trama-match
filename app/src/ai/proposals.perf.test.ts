import { describe, expect, it } from "vitest";
import { possessions, propose } from "./proposals";
import { syntheticMatch } from "./synthetic";

const map = { "0": "home", "1": "away", home_attacks: "right" } as const;
const names = { home: "Casa", away: "Ospiti" };
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
};
const withoutIds = (list: ReturnType<typeof propose>) => list.map(({ id: _id, ...rest }) => rest);

describe("proposte su una partita intera sintetica (28k campioni)", () => {
  it("danno esattamente le proposte attese (impronta aggiornata di proposito quando cambiano le regole)", () => {
    // The first fingerprint (318 proposals, d64b9008) was taken from the linear-scan implementation, before binary
    // searches and bounded scans. November 2026, changed on purpose with the rules tuned on open tracking
    // (docs/STATO.md): the ball out and the ball lying still stop play, shots and crosses whose flight is not seen,
    // first-time finishes, direct play (321 proposals, 9b5b9c63). 15 November 2026, changed on purpose again
    // (measured on open tracking, scripts/eval/metrica_rules.ts): the players' speed from a line fitted over ±1 s
    // moves the stoppages (3 phases and 1 consolidation fewer), 5 entries into the box read across a stretch
    // without the ball, 13 phases marked «al limite» with a lower score; no shot is of a team holding the ball here.
    // Same names as then: moments, events, times, scores and reasons.
    const started = performance.now();
    const out = withoutIds(propose({ data: syntheticMatch(), map, videoId: "v", names: { home: "A", away: "B" } }));
    const ms = performance.now() - started;
    // 16 November 2026, changed on purpose (measured on open tracking: scripts/eval/poss_eval.ts, metrica_rules.ts,
    // score_fit.ts): possession is the most likely sequence given how close each team is to the ball
    // (possessionReachM; here 2 proposals fewer), and the score of shots, crosses, entries, long balls and
    // transitions is the chance of being right (eventScore.ts) instead of how well the ball was seen.
    // Before: 322 proposals, 59aea3f8.
    // 6 December 2026, changed on purpose (measured on the reference set, scripts/eval/banco.ts): shots wide or over
    // read from the ball then lying in front of goal (goalKickShots), 13 more here. Before: 320 proposals, b85f4f14.
    // 7 December 2026, changed on purpose (docs/PULSANTIERA.md §3.0): the sub-phases only from the ball. The same
    // clips at the same times as before (checked: 96 possessions in the high zone, 44 in the middle one, 23 in the
    // low one, 46 transitions, 1 long ball), each with the zone of the ball as a label; the block of the team
    // without the ball is the opposite of the zone (never the height of its line); 21 of the low-zone possessions
    // start from the own box after a stoppage here (rinvio / pressione sul rinvio); the team that lost the ball
    // reads «Transizione negativa» without a sub-phase. Before: 333 proposals, 81a6b2b7.
    expect(out).toHaveLength(333);
    expect(fnv(JSON.stringify(out))).toBe("6a470053");
    // About half a second on a developer's machine (0.3 s before the fitted speeds): far slower than this,
    // something went quadratic again.
    expect(ms).toBeLessThan(5000);
  }, 30_000);

  it("con le regole nuove spente restano quelle di prima, più i cross tagliati al primo passo in area", () => {
    // What cannot be switched off: a cross is no longer dropped when its first sample inside the box is under 8 m
    // from the kick, and without a settled possession the ball is of the team that last had it at its feet.
    // On this match: one more proposal than the 318 of before, nothing else (319, 5654d4de).
    // 15 November 2026: the players' speed is measured on a fitted line and cannot be switched off either. Still
    // 319 proposals, but the stoppages moved: 2 consolidations more, 2 phases fewer (274d85c1).
    const rules = { stopStillS: 0, stopOutS: 0, shotGapS: 0, shotOutS: 0, shotCloseM: 0, crossGapS: 0, directS: 0, entryGapS: 0, shotHolderS: 0 };
    const out = withoutIds(propose({ data: syntheticMatch(), map, videoId: "v", names: { home: "A", away: "B" }, rules }));
    // 16 November 2026: with the possession of before too (possessionReachM 0) the proposals are those of
    // 274d85c1, moment for moment and time for time (checked against that version); only the scores of the
    // events and of the transitions differ, which cannot be switched off (319, c3794acc).
    const old = withoutIds(propose({ data: syntheticMatch(), map, videoId: "v", names: { home: "A", away: "B" }, rules: { ...rules, possessionReachM: 0 } }));
    // 7 December 2026 (sub-phases only from the ball): the same clips, with the new names (before c3794acc, 900753b0).
    expect(old).toHaveLength(319);
    expect(fnv(JSON.stringify(old))).toBe("1111e6dd");
    // And with the new possession, the default: one proposal fewer.
    expect(out).toHaveLength(318);
    expect(fnv(JSON.stringify(out))).toBe("9affe586");
  }, 30_000);

  it("sono deterministiche e restano tra i tratti di gioco", () => {
    const data = syntheticMatch(6000, 3);
    const a = withoutIds(propose({ data, map, videoId: "v", names }));
    const b = withoutIds(propose({ data: syntheticMatch(6000, 3), map, videoId: "v", names }));
    expect(a).toEqual(b);
    const kinds = new Set(a.map((e) => (e.kind === "event" ? e.code : e.moment)));
    expect(kinds.has("possesso")).toBe(true);
    expect(kinds.has("transizione")).toBe(true);
    expect(possessions({ data, map, videoId: "v", names }).length).toBeGreaterThan(10);
  });
});
