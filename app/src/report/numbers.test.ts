import { describe, expect, it } from "vitest";
import type { MatchSheet, ReportMatch } from "../api/types";
import { bandOf, figure, minuteOf, teamNumbers } from "./numbers";

const sheet = (goals: MatchSheet["goals"], side: "home" | "away" = "home", source?: "rosa" | "mano"): MatchSheet => ({
  home: "Lazio", away: "Roma", side, formation: "4-3-3", opp_formation: "4-2-3-1", players: [], opponents: [], subs: [], goals, ...(source ? { source } : {}),
});
const goal = (minute: string, side: "home" | "away", extra: Partial<MatchSheet["goals"][number]> = {}) =>
  ({ minute, player: extra.player ?? `P${minute}`, side, own: false, penalty: false, ...extra });

const match = (over: Partial<ReportMatch>): ReportMatch => ({
  date: "2026-12-01", opponent: "Roma", venue: "casa", goals_for: 0, goals_against: 0, result: "N", ...over,
});

describe("Risultati e numeri (R1)", () => {
  it("minuti e fasce: il recupero resta nella fascia del suo tempo", () => {
    expect(minuteOf("45'+6'")).toBe(45);
    expect(minuteOf("x")).toBeNull();
    expect([1, 15, 16, 45, 46, 90, 94].map(bandOf)).toEqual([0, 0, 1, 2, 3, 5, 5]);
  });

  it("forma in ordine di data, punti, medie contro gli avversari e percentuali sui totali", () => {
    const n = teamNumbers([
      match({ date: "2026-12-13", goals_for: 2, goals_against: 1, result: "V", box_for: { possesso: 46, tiri: 6, passaggi: 300, passaggi_riusciti: 204 }, box_against: { possesso: 54, tiri: 18, passaggi: 400, passaggi_riusciti: 320 } }),
      match({ date: "2026-12-06", goals_for: 2, goals_against: 2, result: "N", box_for: { possesso: 57, tiri: 15, passaggi: 491, passaggi_riusciti: 411 }, box_against: { possesso: 43, tiri: 14, passaggi: 350, passaggi_riusciti: 260 } }),
      match({ date: "2026-12-20", goals_for: null, goals_against: null, result: "" }),
    ]);
    expect(n.form.map((f) => f.date)).toEqual(["2026-12-06", "2026-12-13"]);
    expect([n.points, n.goalsFor, n.goalsAgainst]).toEqual([4, 4, 3]);
    const by = Object.fromEntries(n.comparisons.map((c) => [c.key, c]));
    expect(by.gol.team).toBe(2);
    expect(by.tiri).toMatchObject({ team: 10.5, opponents: 16, matches: 2 });
    // Passes: 615 of 791, not the average of the two percentages.
    expect(by.passaggi_pct.team).toBeCloseTo((100 * 615) / 791, 6);
    // A figure ESPN did not give is not a row.
    expect(by.corner).toBeUndefined();
    expect(figure(by.tiri.team, 1)).toBe("10,5");
  });

  it("fasce, tipi di gol e marcatori solo dalle partite con tutti i gol nella distinta ESPN", () => {
    const n = teamNumbers([
      match({ goals_for: 3, goals_against: 1, result: "V", sheet: sheet([
        goal("4'", "home", { player: "Zaccagni" }), goal("45'+2'", "home", { player: "Zaccagni", how: "testa" }),
        goal("63'", "home", { player: "Rossi", own: true }), goal("88'", "away", { penalty: true }),
      ]) }),
      // Away: the team is «away» in the sheet.
      match({ date: "2026-12-08", venue: "trasferta", goals_for: 1, goals_against: 0, result: "V", sheet: sheet([goal("70'", "away", { player: "Noslin", penalty: true })], "away") }),
      // A sheet missing a goal of the score: left out of the bands.
      match({ date: "2026-12-15", goals_for: 2, goals_against: 0, result: "V", sheet: sheet([goal("10'", "home")]) }),
      // A line-up written by hand has no goals to read.
      match({ date: "2026-12-22", goals_for: 1, goals_against: 1, result: "N", sheet: sheet([], "home", "mano") }),
    ]);
    expect(n.bandMatches).toBe(2);
    expect(n.bands.map((b) => b.scored)).toEqual([1, 0, 1, 0, 2, 0]);
    expect(n.bands.map((b) => b.conceded)).toEqual([0, 0, 0, 0, 0, 1]);
    expect(n.how).toEqual([
      { how: "azione", label: "Su azione", count: 1 }, { how: "testa", label: "Di testa", count: 1 },
      { how: "rigore", label: "Su rigore", count: 1 }, { how: "autogol", label: "Autogol a favore", count: 1 },
    ]);
    // An own goal is nobody's of the team.
    expect(n.scorers).toEqual([{ name: "Zaccagni", goals: 2 }, { name: "Noslin", goals: 1 }]);
  });

  it("nessuna partita giocata: niente da stampare", () => {
    const n = teamNumbers([match({ goals_for: null, goals_against: null })]);
    expect(n.form).toEqual([]);
    expect(n.comparisons).toEqual([]);
  });
});
