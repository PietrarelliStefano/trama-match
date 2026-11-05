import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, ReportDoc, TagEvent } from "../api/types";
import { buildCodebook } from "../analysis/codebook";
import { aggregate, phaseShare } from "./aggregate";
import { averages, blocks, boxAverages, facts, formationsText } from "./compose";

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
    expect(b.some((x) => x.type === "images")).toBe(true);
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

describe("team report from ESPN", async () => {
  const { dayAfter, newDoc } = await import("./inputs");
  const doc: ReportDoc = {
    id: "r", name: "x", team: "Sassuolo", league: "Serie A", season: 0, source_team: "", espn_league: "serie_a", logo: "espn-3997.png",
    formation: "4-3-3", formations: ["4-3-3", "4-2-3-1", "4-3-3"],
    players: [{ name: "Berardi", number: 10, role: "A", starts: 3, apps: 3, minutes: 270, goals: 2 }],
    matches: [
      { date: "2026-10-12", opponent: "Lecce", venue: "casa", goals_for: 2, goals_against: 0, result: "V", formation: "4-3-3", scorers: ["Berardi", "Berardi"],
        box_for: { possesso: 60, tiri: 14, tiri_in_porta: 6, corner: 5, passaggi: 500, passaggi_riusciti: 450 },
        box_against: { possesso: 40, tiri: 6, tiri_in_porta: 1, corner: 2, passaggi: 300, passaggi_riusciti: 240 } },
      { date: "2026-10-05", opponent: "Roma", venue: "trasferta", goals_for: 0, goals_against: 1, result: "P", formation: "4-2-3-1",
        box_for: { possesso: 40, tiri: 8, passaggi: 300, passaggi_riusciti: 240 }, box_against: { possesso: 60, tiri: 12 } },
    ],
    warnings: [], sources: ["ESPN", "Understat"], summary: null, summary_at: null, notes: "",
  };

  it("defaults to the analysed team, its competition and the match day", () => {
    const p = { analysis_team: "away", home_name: "Frosinone", away_name: "Sassuolo", competition: "Serie A 2026/27", match_date: "2026-10-17" } as const;
    expect(newDoc(p)).toMatchObject({ team: "Sassuolo", espn_league: "serie_a", until: "2026-10-17" });
    expect(newDoc({ ...p, analysis_team: "" }).team).toBe("Frosinone");
    expect(dayAfter("2026-10-31")).toBe("2026-11-01");
    expect(dayAfter("")).toBe("");
  });

  it("reads ESPN box scores where football-data has none", () => {
    const a = averages(doc.matches);
    expect(a.shots).toBe(11);
    expect(a.possession).toBe(50);
    const box = boxAverages(doc.matches);
    expect(box.find((r) => r.label === "Precisione passaggi %")).toMatchObject({ team: 85, opponents: 80 });
    expect(formationsText(doc.formations!)).toBe("4-3-3 (2), 4-2-3-1 (1)");
    const f = facts(doc, null) as { modulo_piu_usato: string; rosa_per_minuti: unknown[]; partite: { tiri: string; marcatori?: string[] }[] };
    expect(f.modulo_piu_usato).toBe("4-3-3");
    expect(f.rosa_per_minuti).toHaveLength(1);
    expect(f.partite[0]).toMatchObject({ tiri: "14-6", marcatori: ["Berardi", "Berardi"] });
  });

  it("lays out the report in three pages, with the logo in the title", () => {
    const b = blocks({ ...doc, summary: { sintesi: "S", fase_possesso: "P", fase_non_possesso: "NP", transizioni: "T", palle_inattive: "", punti_forza: ["f"], punti_deboli: [], indicazioni: ["i"] } },
      null, { logo: "data:image/png;base64,AA" }, "2026-10-24");
    expect(b[0]).toMatchObject({ type: "title", text: "Sassuolo", logo: "data:image/png;base64,AA" });
    expect(b.filter((x) => x.type === "pagebreak")).toHaveLength(2);
    const table = b[1] as { columns: string[]; rows: string[][] };
    expect(table.columns).toContain("Poss.");
    expect(table.rows[0]).toContain("60%");
    expect(b.some((x) => x.type === "note" && x.text.startsWith("Marcatori: Berardi 2"))).toBe(true);
    expect(b.some((x) => x.type === "heading" && x.text.startsWith("Rosa · moduli"))).toBe(true);
    const figures = b.find((x) => x.type === "table" && x.columns[0] === "Media ESPN") as { rows: string[][] };
    expect(figures.rows[0]).toEqual(["Sassuolo", "400 (85%)"]);
    expect(figures.rows[1]).toEqual(["Avversari", "300 (80%)"]);
  });
});

describe("durate m:ss", async () => {
  const { mins } = await import("./compose");
  it("arrotonda prima di separare i minuti: mai «1:60»", () => {
    expect(mins(119.6)).toBe("2:00");
    expect(mins(59.5)).toBe("1:00");
    expect(mins(61.2)).toBe("1:01");
    expect(mins(0)).toBe("0:00");
  });
});
