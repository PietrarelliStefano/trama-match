import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, ReportDoc, TagEvent } from "../api/types";
import { buildCodebook } from "../analysis/codebook";
import { aggregate, phaseShare } from "./aggregate";
import { averages, blocks, facts } from "./compose";

const book = buildCodebook();
let n = 0;
const ev = (fields: Partial<TagEvent>): TagEvent => ({
  id: `e${n++}`, video_id: "v1", kind: "moment", moment: "possesso", owner: "away", attack_phase: "", defense_phase: "",
  code: "", at: null, start: 0, end: 10, labels: {}, players: [], note: "", origin: "manual", status: "confirmed", ...fields,
});

// The opponent is "away" in this project.
const events: TagEvent[] = [
  ev({ owner: "away", attack_phase: "costruzione_bassa", start: 0, end: 20, labels: { esito: "palla_persa" } }),
  ev({ owner: "away", attack_phase: "costruzione_bassa", start: 20, end: 30 }),
  ev({ owner: "home", defense_phase: "pressing_alto", start: 30, end: 50 }), // home on the ball: opponent presses
  ev({ moment: "transizione", owner: "away", attack_phase: "contropiede", start: 50, end: 55 }),
  ev({ moment: "palla_inattiva", owner: "away", attack_phase: "corner", start: 60, end: 70 }),
  ev({ moment: "palla_inattiva", owner: "home", attack_phase: "corner", start: 70, end: 80 }),
  ev({ kind: "event", code: "tiro", owner: "away", at: 54, start: 50, end: 57, labels: { tiro_esito: "in_porta" } }),
  ev({ owner: "away", attack_phase: "sviluppo_alto", start: 80, end: 95, status: "proposed", origin: "ai" }), // not confirmed
];

function analysis(): AnalysisData {
  const objs: AnalysisObject[] = [[1, 0, 1, 0, 0, 0, 0, [30, 34]], [2, 0, 0, 0, 0, 0, 0, [70, 34]]];
  return {
    version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null },
    samples: Array.from({ length: 250 }, (_, i) => ({ t: i * 0.2, shot: "campo_largo" as const, cut: i === 0, q: 1, objs, ball: null })),
  };
}

describe("opponent report", () => {
  const agg = aggregate([{ events, side: "away", analyses: [{ videoId: "v1", data: analysis(), map: { "0": "home", "1": "away" } }] }], book);

  it("sums phases from the opponent's side", () => {
    expect(agg.matches).toBe(1);
    expect(agg.phases.FP.moments).toEqual([{ name: "Costruzione bassa", count: 2, seconds: 30, outcomes: { "Palla persa": 1 } }]);
    expect(agg.phases.FNP.moments[0]).toMatchObject({ name: "Pressing alto", count: 1, seconds: 20 });
    expect(agg.phases.TP.moments[0].name).toBe("Contropiede");
    expect(agg.setPieces.for[0].name).toBe("Corner a favore");
    expect(agg.setPieces.against[0].name).toBe("Corner contro");
    expect(agg.events.for[0]).toMatchObject({ name: "Tiro", count: 1, outcomes: { "In porta": 1 } });
    expect(phaseShare(agg, "FP")).toBeCloseTo(30 / 55);
  });

  it("builds heat maps of the opponent's players in its phases", () => {
    expect(agg.heat.matches).toBe(1);
    const fp = agg.heat.FP.reduce((a, b) => a + b, 0);
    expect(fp).toBeCloseTo(30, 0); // one opponent player, 30 s of FP
    expect(agg.heat.FNP.reduce((a, b) => a + b, 0)).toBeCloseTo(20, 0);
  });

  const doc: ReportDoc = {
    id: "r", name: "x", team: "Frosinone", league: "Serie A", season: 2026, source_team: "Frosinone",
    matches: [
      { date: "2026-10-04", opponent: "Lecce", venue: "trasferta", goals_for: 1, goals_against: 3, result: "P", xg: 0.8, xga: 2.1, ppda: 12.5,
        for: { tiri: 7, tiri_in_porta: 2, corner: 3, falli: 12, gialli: 2, rossi: 0 }, against: { tiri: 16, tiri_in_porta: 7, corner: 6, falli: 9, gialli: 1, rossi: 0 }, project_id: "p1", side: "away" },
      { date: "2026-09-27", opponent: "Roma", venue: "casa", goals_for: 1, goals_against: 1, result: "N" },
    ],
    warnings: [], sources: ["football-data.co.uk", "understat.com"], summary: null, summary_at: null, notes: "Bene sulle palle inattive",
  };

  it("averages, facts for Claude and report blocks", () => {
    const a = averages(doc.matches);
    expect(a.goals_for).toBe(1);
    expect(a.shots).toBe(7); // only matches with stats count
    expect(a.points).toBe(1);
    const f = facts(doc, agg) as { partite: { analizzata_in_matchmind: boolean }[]; analisi_video: { partite_analizzate: number } };
    expect(f.partite.map((p) => p.analizzata_in_matchmind)).toEqual([true, false]);
    expect(f.analisi_video.partite_analizzate).toBe(1);
    expect(JSON.stringify(facts(doc, null))).toContain("solo dati aperti");
    const b = blocks({ ...doc, summary: { sintesi: "S", fase_possesso: "P", fase_non_possesso: "NP", transizioni: "T", palle_inattive: "PI", punti_forza: ["f"], punti_deboli: ["d"], indicazioni: ["i"] } }, agg, { heatFP: "data:image/png;base64,AA" }, "2026-10-24");
    expect(b[0]).toMatchObject({ type: "title", text: "Frosinone" });
    expect(b.some((x) => x.type === "image")).toBe(true);
    expect(b.some((x) => x.type === "heading" && x.text === "Indicazioni per la partita")).toBe(true);
    expect(b.at(-1)).toMatchObject({ type: "note" });
  });
});

describe("linking matches to MatchMind projects", async () => {
  const { bestMatch, sameTeam } = await import("./names");
  const { findProject, matchesFromProjects } = await import("./inputs");
  const project = (id: string, home: string, away: string, date: string) =>
    ({ id, home_name: home, away_name: away, match_date: date, created_at: date + "T10:00:00" }) as never;

  it("matches team names across spellings", () => {
    expect(sameTeam("Bayern Monaco", "Bayern Munich")).toBe(true);
    expect(sameTeam("SSC Napoli", "Napoli")).toBe(true);
    expect(sameTeam("Inter", "Internazionale")).toBe(true);
    expect(sameTeam("Napoli", "Milan")).toBe(false);
    expect(bestMatch("Borussia Dortmund", ["Bayern Munich", "Dortmund"])).toBe("Dortmund");
  });

  it("finds the project of each match and the opponent's side", () => {
    const projects = [project("p1", "Napoli", "Frosinone", "2026-10-04"), project("p2", "Lecce", "SSC Napoli", "2026-09-27")];
    expect(findProject({ date: "2026-09-27", opponent: "Lecce" } as never, "Napoli", projects)).toEqual({ id: "p2", side: "away" });
    expect(findProject({ date: "2026-10-05", opponent: "Frosinone" } as never, "Napoli", projects)).toEqual({ id: "p1", side: "home" });
    expect(findProject({ date: "2026-10-04", opponent: "Roma" } as never, "Napoli", projects)).toBeNull();
    expect(matchesFromProjects("Napoli", projects).map((m) => [m.opponent, m.venue])).toEqual([["Frosinone", "casa"], ["Lecce", "trasferta"]]);
  });
});
