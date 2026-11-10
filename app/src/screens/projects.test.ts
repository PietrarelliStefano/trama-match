import { describe, expect, it } from "vitest";
import type { ProjectSummary, ProjectWork } from "../api/types";
import { visibleProjects } from "./ProjectsScreen";
import { isUntouched, thousands, workChips, workStage } from "./workStatus";

const p = (id: string, name: string, match_date: string, updated_at: string, competition = ""): ProjectSummary =>
  ({ id, name, match_date, updated_at, competition, venue: "", home_name: name.split(" - ")[0], away_name: name.split(" - ")[1] ?? "" }) as ProjectSummary;

const all = [
  p("a", "Roma - Lazio", "2026-03-01", "2026-04-01T10:00:00", "Serie A"),
  p("b", "Atalanta - Inter", "2026-05-01", "2026-03-01T10:00:00", "Serie A"),
  p("c", "Bari - Como", "", "2026-05-01T10:00:00", "Serie B"),
];

describe("visibleProjects", () => {
  it("sorts by last change, match date or name", () => {
    expect(visibleProjects(all, "", "recent").map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(visibleProjects(all, "", "date").map((x) => x.id)).toEqual(["b", "a", "c"]);
    expect(visibleProjects(all, "", "name").map((x) => x.id)).toEqual(["b", "c", "a"]);
  });

  it("keeps the projects that contain every word, ignoring case", () => {
    expect(visibleProjects(all, "inter serie", "name").map((x) => x.id)).toEqual(["b"]);
    expect(visibleProjects(all, "LAZIO", "recent").map((x) => x.id)).toEqual(["a"]);
    expect(visibleProjects(all, "serie b como", "recent").map((x) => x.id)).toEqual(["c"]);
    expect(visibleProjects(all, "juve", "recent")).toEqual([]);
  });
});

const work = (over: Partial<ProjectWork> = {}): ProjectWork => ({
  tags: 0, proposals: 0, sequences: 0, exports: 0, reports: 0, analysis: "none", analysis_progress: 0, analysed: 0, videos: 1, ...over,
});

describe("work status", () => {
  it("says a match is to start when nothing has been done, also without the summary", () => {
    expect(workChips(undefined).map((c) => c.label)).toEqual(["Da iniziare"]);
    expect(workChips(work()).map((c) => c.label)).toEqual(["Da iniziare"]);
    expect(isUntouched(work({ analysis: "error" }))).toBe(false);
  });

  it("lists tags, proposals, pre-analysis, montages, exports and reports", () => {
    const chips = workChips(work({ tags: 1284, proposals: 1, analysis: "done", analysis_progress: 1, sequences: 2, exports: 3, reports: 1 }));
    expect(chips.map((c) => c.label)).toEqual(["1284 tag", "1 proposta", "Pre-analisi fatta", "2 montaggi", "Esportata", "1 report"]);
    expect(chips.map((c) => c.key)).toEqual(["tags", "proposals", "analysis", "sequences", "exports", "reports"]);
    expect(chips[0].title).toBe("1284 tag confermati");
    expect(chips[1].title).toBe("1 proposta in attesa di revisione");
    expect(chips[4].title).toBe("3 export completati");
    expect(chips.every((c) => c.title.length > c.label.length)).toBe(true);
    expect([999, 1284, 12840, 1234567].map(thousands)).toEqual(["999", "1284", "12.840", "1.234.567"]);
  });

  it("tells the state of the pre-analysis", () => {
    const label = (over: Partial<ProjectWork>) => workChips(work({ tags: 1, ...over })).find((c) => c.key === "analysis")!.label;
    expect(label({})).toBe("Pre-analisi non fatta");
    expect(label({ analysis: "running", analysis_progress: 0.416 })).toBe("Pre-analisi 42%");
    expect(label({ analysis: "partial", analysed: 1, videos: 2, analysis_progress: 0.5 })).toBe("Pre-analisi 1 di 2");
    expect(label({ analysis: "error" })).toBe("Pre-analisi fallita");
    expect(workChips(work({ analysis: "running", analysis_progress: 0 })).map((c) => c.label)).toEqual(["Pre-analisi 0%"]);
  });

  it("orders by how far the work has gone, the least advanced first", () => {
    expect([work(), work({ analysis: "done" }), work({ proposals: 3 }), work({ tags: 3, proposals: 3 }), work({ sequences: 1 }), work({ exports: 1 }), work({ reports: 1 })].map(workStage))
      .toEqual([0, 1, 2, 3, 4, 5, 6]);
    const list = [
      { ...all[0], work: work({ tags: 5 }) },
      { ...all[1], work: work() },
      { ...all[2], work: work({ tags: 5, exports: 1 }) },
    ];
    expect(visibleProjects(list, "", "work").map((x) => x.id)).toEqual(["b", "a", "c"]);
  });
});
