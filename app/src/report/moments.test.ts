import { describe, expect, it } from "vitest";
import type { ReportBlock, ReportDoc, ReportMoment } from "../api/types";
import { blocks, IMPLICATION_PLACEHOLDER, momentBlocks, momentHeading, OBSERVATION_PLACEHOLDER, printedSections } from "./compose";
import { panelKey, panelOf, sectionBlocks } from "./blockPanel";
import { normalizeDoc, normalizeMoment } from "./model";
import { moveMoment, patchMoment } from "./moments";
import { targetOf } from "./pageMap";
import { sectionStatus } from "./sections";

const moment = (id: string, over: Partial<ReportMoment> = {}): ReportMoment => ({
  id, project_id: "p1", video_id: "v1", t: 100, match: "Blackburn – Derby 1–2", date: "2026-12-20", minute: "30'", score: "0–0",
  title: "Costruzione bassa", observation: "", implication: "", still: `moment-${id}-fermo.jpg`, field: `moment-${id}-campo.jpg`, ...over,
});

const doc = (over: Partial<ReportDoc> = {}): ReportDoc => normalizeDoc({
  id: "r1", name: "Derby", team: "Derby", league: "", season: 0, source_team: "", warnings: [], sources: [], summary: null, summary_at: null,
  notes: "", matches: [], ...over,
} as ReportDoc);

const input = (d: ReportDoc) => ({ doc: d, computed: null, images: {}, setPieces: null, today: "2026-12-28" });
const flat = (bs: ReportBlock[]): ReportBlock[] => bs.flatMap((b) => (b.type === "columns" ? [b, ...b.items.flatMap(flat)] : b.type === "box" ? [b, ...flat(b.items)] : [b]));

describe("key moments in the report (F10b)", () => {
  it("are kept by normalizeDoc as the engine keeps them", () => {
    const d = doc({ moments: [moment("a1"), { ...moment("a1") }, { id: "../x" } as ReportMoment, moment("b2", { still: "altro.jpg" }), moment("c3", { field: "moment-zz-campo.jpg", score: "" })] });
    expect(d.moments!.map((m) => m.id)).toEqual(["a1", "c3"]);
    expect(d.moments![1].field).toBeNull();
    expect(d.moments![1].score).toBeNull();
    expect(d.sections!.momenti).toBe(true);
    expect(doc().moments).toEqual([]);
    expect(normalizeMoment({ ...moment("x1"), t: "x" })!.t).toBe(0);
  });

  it("make a section printed last, only when there are some", () => {
    expect(printedSections({ doc: doc(), computed: null, setPieces: null })).not.toContain("momenti");
    const d = doc({ moments: [moment("a1")] });
    const printed = printedSections({ doc: d, computed: null, setPieces: null });
    expect(printed[printed.length - 1]).toBe("momenti");
    expect(printedSections({ doc: { ...d, sections: { ...d.sections!, momenti: false } }, computed: null, setPieces: null })).not.toContain("momenti");
    const out = blocks(input(d));
    const title = out.find((b) => b.type === "section" && b.ref === "section:momenti") as Extract<ReportBlock, { type: "section" }>;
    expect(title.text).toBe(`${printed.length} - MOMENTI CHIAVE`);
    // The cover lists it too.
    const cover = out.find((b) => b.type === "cover") as Extract<ReportBlock, { type: "cover" }>;
    expect(cover.sections[cover.sections.length - 1].label).toContain("MOMENTI CHIAVE");
  });

  it("each moment: one block that never splits, heading, freeze 60% and top-down 40%, the words in a box", () => {
    const [b] = momentBlocks([moment("a1", { observation: "Il terzino esce largo.", implication: "Pressare il terzino." })]);
    expect(b).toMatchObject({ type: "box", keep: true, border: false, ref: "moment:a1" });
    const items = (b as Extract<ReportBlock, { type: "box" }>).items;
    expect(items[0]).toEqual({ type: "band", text: "Blackburn – Derby 1–2 · 20/12/2026" });
    expect(items[1]).toEqual({ type: "subheading", text: "Costruzione bassa · 30' · 0–0" });
    expect(items[2]).toMatchObject({ type: "columns", widths: [0.6, 0.4], items: [[{ type: "image", report_file: "moment-a1-fermo.jpg" }], [{ type: "image", report_file: "moment-a1-campo.jpg" }]] });
    const pics = flat([items[2]]).filter((x) => x.type === "image") as Extract<ReportBlock, { type: "image" }>[];
    expect(pics[0].max_height).toBe(pics[1].max_height);
    expect(items[3]).toEqual({ type: "box", items: [{ type: "paragraph", text: "Il terzino esce largo." }, { type: "paragraph", text: "Pressare il terzino.", bold: true }] });
  });

  it("without the top-down view the freeze is full width; a header row for each match", () => {
    const out = momentBlocks([moment("a1", { field: null }), moment("a2", { t: 200 }), moment("b1", { project_id: "p2", date: "2026-12-27", match: "Derby – Leeds 0–0" })]);
    const inner = (k: number) => (out[k] as Extract<ReportBlock, { type: "box" }>).items;
    expect(inner(0)[2]).toMatchObject({ type: "image", report_file: "moment-a1-fermo.jpg" });
    expect(inner(0)[0].type).toBe("band");
    expect(inner(1)[0].type).toBe("subheading");   // same match: no second header row
    expect(inner(2)[0]).toEqual({ type: "band", text: "Derby – Leeds 0–0 · 27/12/2026" });
    expect(momentHeading(moment("x", { title: "", minute: "", score: null }))).toBe("Momento");
  });

  it("empty words: placeholders in the preview only, nothing in the PDF", () => {
    const d = doc({ moments: [moment("a1")] });
    const exported = flat(blocks(input(d)));
    expect(exported.some((b) => b.type === "comment" && (b.text === OBSERVATION_PLACEHOLDER || b.text === IMPLICATION_PLACEHOLDER))).toBe(false);
    const box = exported.find((b) => b.ref === "moment:a1") as Extract<ReportBlock, { type: "box" }>;
    expect(box.items.some((b) => b.type === "box")).toBe(false);
    const preview = flat(blocks(input(d), { placeholders: true }));
    expect(preview.filter((b) => b.type === "comment" && b.placeholder).map((b) => (b as { text: string }).text)).toEqual(
      expect.arrayContaining([OBSERVATION_PLACEHOLDER, IMPLICATION_PLACEHOLDER]));
  });

  it("a click on a moment opens its panel; the section lists them", () => {
    const t = targetOf("moment:a1")!;
    expect(t).toEqual({ section: "momenti", field: "moment-a1", label: "Momento chiave" });
    const p = panelOf(t);
    expect(p).toEqual({ kind: "moment", section: "momenti", id: "a1", label: "Momento chiave" });
    expect(panelKey(p)).toBe("moment:a1");
    const d = doc({ moments: [moment("a1"), moment("a2", { title: "Pressing alto", minute: "", score: null })] });
    expect(sectionBlocks("momenti", d, null).map((b) => b.label)).toEqual(["Costruzione bassa · 30' · 0–0", "Pressing alto"]);
  });

  it("are edited, moved and counted", () => {
    const list = [moment("a1"), moment("a2"), moment("a3")];
    expect(moveMoment(list, "a2", -1).map((m) => m.id)).toEqual(["a2", "a1", "a3"]);
    expect(moveMoment(list, "a3", 1)).toBe(list);
    expect(patchMoment(list, "a2", { observation: "x" })[1].observation).toBe("x");
    expect(sectionStatus("momenti", { doc: doc(), computed: null, setPieces: null })).toEqual({ state: "none", text: "dal Montaggio" });
    expect(sectionStatus("momenti", { doc: doc({ moments: list }), computed: null, setPieces: null }).state).toBe("todo");
    const written = list.map((m) => ({ ...m, observation: "visto" }));
    expect(sectionStatus("momenti", { doc: doc({ moments: written }), computed: null, setPieces: null })).toEqual({ state: "ok", text: "3 momenti" });
  });
});
