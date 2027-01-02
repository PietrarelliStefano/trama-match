import { describe, expect, it } from "vitest";
import type { ReportDoc } from "../api/types";
import { blocks, reportLook } from "./compose";
import { lookFrom } from "../editor/theme";
import { montageLook, withLogo, withLook } from "./look";
import { normalizeDoc } from "./model";

const project = { analysis_team: "home" as const, home_color: "#87d8f7", away_color: "#5a2d82", home_logo: "espn-110.png", away_logo: "espn-109.png" };
const report = (over: Partial<ReportDoc> = {}): ReportDoc => normalizeDoc({
  id: "r1", name: "R", team: "Lazio", league: "", season: 0, source_team: "", warnings: [], sources: [], summary: null, summary_at: null, notes: "", matches: [],
  cover: { season: "", coach: "", color: "#123456" }, ...over,
} as ReportDoc);

describe("the report follows the linked montage (R3)", () => {
  it("takes the montage's colour, background and crest as its banner draws them", () => {
    expect(montageLook("M", undefined, project)).toMatchObject({ name: "M", accent: "#87d8f7", logo: "espn-110.png" });
    const chosen = montageLook("M", { accent: "#ff0000", background: "#101010", logo: "data:image/png;base64,AA" }, project);
    expect(chosen).toEqual({ name: "M", accent: "#ff0000", background: "#101010", logo: "data:image/png;base64,AA" });
    // The away team, brightened as the banner brightens a dark colour; no crest.
    const away = montageLook("M", { side: "away", noLogo: true }, project);
    expect(away.logo).toBeNull();
    expect(away.accent).toBe(lookFrom("away", "#5a2d82", undefined, null).accent);
  });

  it("the montage's colour wins over the cover's, only while one is linked", () => {
    const look = montageLook("M", { accent: "#ff0000", background: "#101010" }, project);
    expect(withLook(report(), look).cover?.color).toBe("#ff0000");
    expect(withLook(report(), null).cover?.color).toBe("#123456");
    expect(reportLook(withLook(report(), look), look)).toMatchObject({ accent: "#ff0000", background: "#101010" });
  });

  it("header and cover carry the montage's colours and crest", () => {
    const look = montageLook("M", { accent: "#ff0000", background: "#101010" }, project);
    const doc = withLook(report(), look);
    const out = blocks({ doc, computed: null, images: withLogo({}, doc, "data:logo"), setPieces: null, today: "2027-01-02", look });
    const header = out.find((b) => b.type === "header") as { accent?: string; background?: string; logo?: string };
    expect(header).toMatchObject({ accent: "#ff0000", background: "#101010", logo: "data:logo" });
    expect(out.find((b) => b.type === "cover")).toMatchObject({ color: "#ff0000", logo: "data:logo" });
  });

  it("the crest goes on the team's side of the next match; no crest takes away ESPN's", () => {
    const next = { team_is_home: false } as ReportDoc["next"];
    expect(withLogo({ logo: "espn", home_logo: "h", away_logo: "a" }, { next }, "data:x")).toEqual({ logo: "data:x", home_logo: "h", away_logo: "data:x" });
    expect(withLogo({ logo: "espn" }, { next: null }, null).logo).toBeUndefined();
  });
});
