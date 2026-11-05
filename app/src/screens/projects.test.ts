import { describe, expect, it } from "vitest";
import type { ProjectSummary } from "../api/types";
import { visibleProjects } from "./ProjectsScreen";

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
