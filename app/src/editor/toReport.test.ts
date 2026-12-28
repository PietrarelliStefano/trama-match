import { describe, expect, it } from "vitest";
import { buildCodebook } from "../analysis/codebook";
import { placeMatchEvents } from "../analysis/derive";
import type { AnalysisData, AnalysisObject, MatchEvent, ReportListItem, TagEvent, Video } from "../api/types";
import { buildMoment, eligibleReports, fieldView, matchLine, newMomentId, proposedTitle, scoreAt } from "./toReport";

const project = { id: "p1", home_name: "Blackburn Rovers", away_name: "Derby County", match_date: "2026-12-20", created_at: "2026-12-21T10:00:00" };
const report = (id: string, team: string, updated_at = "2026-12-01"): ReportListItem => ({ id, name: `R ${id}`, team, updated_at });

const tag = (over: Partial<TagEvent>): TagEvent => ({
  id: "t", video_id: "v1", kind: "moment", moment: "possesso", owner: "away", attack_phase: "", defense_phase: "", code: "",
  at: 0, start: 90, end: 110, labels: {}, players: [], note: "", origin: "manual", status: "confirmed", ...over,
});

const video = (id: string, part: Video["part"], position: number, kickoff_offset: number | null = 0): Pick<Video, "id" | "part" | "position" | "kickoff_offset" | "second_half"> =>
  ({ id, part, position, kickoff_offset, second_half: null });

const goal = (period: number, seconds: number, side: "home" | "away"): MatchEvent =>
  ({ source: "key", kind: "gol", period, seconds, minute: "", side, text: "", players: [] });

describe("«Aggiungi al report…» (F10b)", () => {
  it("offers only the reports whose team plays in this match", () => {
    const list = [report("a", "Leeds"), report("b", "Derby", "2026-12-02"), report("c", "Blackburn", "2026-12-10"), report("d", "")];
    const ok = eligibleReports(list, project);
    expect(ok.map((e) => [e.report.id, e.side])).toEqual([["c", "home"], ["b", "away"]]);
  });

  it("proposes the title from the confirmed tag under the freeze, read for the report's team", () => {
    const book = buildCodebook();
    const events = [
      tag({ id: "a", attack_phase: "costruzione_bassa", defense_phase: "pressing_alto" }),
      tag({ id: "b", start: 300, end: 320, attack_phase: "costruzione_bassa" }),
      tag({ id: "c", start: 95, end: 99, status: "proposed", attack_phase: "sviluppo_alto" }),
    ];
    const away = proposedTitle(events, book, "away", "v1", 100);
    const home = proposedTitle(events, book, "home", "v1", 100);
    expect(away).toBe(book.byId.get("costruzione_bassa")!.name);
    expect(home).toBe(book.byId.get("pressing_alto")!.name);
    expect(proposedTitle(events, book, "away", "v1", 200)).toBe("");
    expect(proposedTitle(events, book, "away", "v2", 100)).toBe("");
  });

  it("gives the score at the freeze from the ESPN goals, across the halves", () => {
    const videos = [video("v2", "2T", 1, 10), video("v1", "1T", 0, 5)];
    const placed = placeMatchEvents([goal(1, 600, "home"), goal(2, 60, "away"), goal(2, 900, "away")], videos);
    expect(scoreAt(placed, videos, "v1", 100)).toBe("0–0");
    expect(scoreAt(placed, videos, "v1", 700)).toBe("1–0");
    expect(scoreAt(placed, videos, "v2", 100)).toBe("1–1");
    expect(scoreAt(placed, videos, "v2", 2000)).toBe("1–2");
    expect(scoreAt(null, videos, "v1", 100)).toBeNull();
    expect(matchLine(project, [goal(1, 1, "home")])).toBe("Blackburn Rovers – Derby County 1–0");
    expect(matchLine(project, null)).toBe("Blackburn Rovers – Derby County");
  });

  it("builds the moment the engine keeps", () => {
    const id = newMomentId();
    expect(id).toMatch(/^[a-z0-9]{12}$/);
    const m = buildMoment({ id: "k1", project, video: video("v1", "1T", 0, 60), t: 1860.4444, title: " Costruzione bassa ", score: "0–0", match: "X", field: true });
    expect(m).toMatchObject({ id: "k1", project_id: "p1", video_id: "v1", t: 1860.444, date: "2026-12-20", minute: "31'", title: "Costruzione bassa",
      still: "moment-k1-fermo.jpg", field: "moment-k1-campo.jpg", observation: "", implication: "" });
    expect(buildMoment({ id: "k2", project: { ...project, match_date: "" }, video: video("v1", "1T", 0, null), t: 1, title: "", score: null, match: "X", field: false }))
      .toMatchObject({ date: "2026-12-21", minute: "", field: null });
  });
});

describe("the top-down view of a moment", () => {
  /** A whole match in one video: cluster 0 (home) deep on the left in the 1st half, on the right after 2700 s. */
  const whole = (): AnalysisData => {
    const player = (track: number, team: 0 | 1, x: number, y: number): AnalysisObject => [track, 0, team, 0.4, 0.4, 0.45, 0.5, [x, y]];
    const samples = [100, 200, 2800, 2900].map((t) => {
      const second = t >= 2700;
      const homeX = second ? 70 : 35;
      const awayX = second ? 35 : 70;
      return { t, objs: [0, 1, 2, 3].flatMap((k) => [player(k, 0, homeX + k, 10 + k * 12), player(10 + k, 1, awayX + k, 10 + k * 12)]), ball: null };
    });
    return { version: 1, fps: 25, width: 1280, height: 720, samples } as unknown as AnalysisData;
  };
  const map = { "0": "home" as const, "1": "away" as const };

  it("has the report's team attacking right in both halves", () => {
    const home = fieldView(whole(), 2700, map, "home");
    const away = fieldView(whole(), 2700, map, "away");
    expect(home.mirror).toBe(false);
    expect(away.mirror).toBe(true);
    // The second half was turned round: home stays on the left side, as in the first.
    const late = home.data.samples.find((s) => s.t === 2800)!;
    expect(late.objs.filter((o) => o[2] === 0).every((o) => o[7]![0] < 52.5)).toBe(true);
  });

  it("follows the direction the analyst confirmed", () => {
    expect(fieldView(whole(), 2700, { ...map, home_attacks: "left" }, "home").mirror).toBe(true);
  });
});
