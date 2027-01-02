import { describe, expect, it } from "vitest";
import type { ReportBlock, ReportDoc } from "../api/types";
import type { ClipItem, FreezeItem, Item, SequenceDoc } from "../editor/model";
import { panelOf } from "./blockPanel";
import { clipBlocks, clipCards, clipKey, EXPLANATION_PLACEHOLDER, orphanKeys, pictureOf, unexplained, type LoadedMontage } from "./clips";
import { blocks, printedSections } from "./compose";
import { normalizeDoc } from "./model";
import { targetOf } from "./pageMap";
import { sectionStatus } from "./sections";

const base = { transition: "cut" as const, transition_duration: 0, graphics: [] };
const clip = (id: string, src_in: number, src_out: number, over: Partial<ClipItem> = {}): ClipItem =>
  ({ ...base, id, kind: "clip", video_id: "v1", label: `Clip ${id}`, src_in, src_out, speed: 1, ...over });
const freeze = (id: string, at: number, over: Partial<FreezeItem> = {}): FreezeItem =>
  ({ ...base, id, kind: "freeze", video_id: "v1", label: `Fermo ${id}`, at, duration: 3, ...over });
const card = (id: string): Item => ({ ...base, id, kind: "card", video_id: "", label: "Titolo", duration: 2.5 } as unknown as Item);

// Two actions: a clip cut in two around a freeze, then a clip of another tag.
const seq: SequenceDoc = {
  version: 1,
  items: [card("c0"), clip("a1", 100, 104, { event_id: "e1", banner_title: "Uscita dal basso" }), freeze("a2", 104), clip("a3", 104, 108, { event_id: "e1" }),
    clip("b1", 1900, 1910, { event_id: "e2", banner_text: "Palla persa in mezzo" })],
};
const montage = (over: Partial<LoadedMontage> = {}): LoadedMontage => ({
  projectId: "p1", sequenceId: "s1", name: "Costruzione", doc: seq,
  videos: [{ id: "v1", part: "ALTRO", kickoff_offset: 10, second_half: 1800, position: 0 }],
  placed: [{ kind: "gol", side: "home", videoId: "v1", t: 500, id: "espn-0", period: 1, seconds: 490, minute: "8'" } as never],
  match: "Casa – Ospiti 1–0", date: "2026-12-20", ...over,
});
const report = (over: Partial<ReportDoc> = {}): ReportDoc => normalizeDoc({
  id: "r1", name: "R", team: "Casa", league: "", season: 0, source_team: "", warnings: [], sources: [], summary: null, summary_at: null, notes: "", matches: [], ...over,
} as ReportDoc);

describe("clip cards (R2)", () => {
  it("are the banner's numbers: an action cut around a freeze is one card, cards do not count", () => {
    const cards = clipCards(montage(), report());
    expect(cards.map((c) => [c.number, c.itemIds, c.key])).toEqual([[1, ["a1", "a2", "a3"], "s1:a1"], [2, ["b1"], "s1:b1"]]);
    expect(cards.map((c) => c.total)).toEqual([2, 2]);
  });

  it("carry the banner's words, the start in the video, the match minute and the score", () => {
    const [a, b] = clipCards(montage(), report());
    expect([a.title, b.title, b.text]).toEqual(["Uscita dal basso", "Clip b1", "Palla persa in mezzo"]);
    expect(a.at).toBeCloseTo(2.5);
    expect(a.minute).toBe("2'");
    expect(a.score).toBe("0–0");
    expect(b.minute).toBe("47'");
    expect(b.score).toBe("1–0");
  });

  it("also with the banner off, and without the match's events", () => {
    const [a] = clipCards(montage({ doc: { ...seq, banner: { on: false, team: "home" } } as SequenceDoc, placed: null }), report());
    expect(a.number).toBe(1);
    expect(a.score).toBeNull();
  });

  it("find a note saved under another item of the same number (the first one cut away)", () => {
    const doc = report({ clip_notes: { "s1:a2": { explanation: "Esce col portiere", lesson: "" } } });
    const [a, b] = clipCards(montage(), doc);
    expect(a.key).toBe("s1:a2");
    expect(unexplained(doc, [a, b]).map((c) => c.number)).toEqual([2]);
  });

  it("list what no card has any more, never what belongs to a montage that did not load", () => {
    const doc = report({
      clip_links: [{ project_id: "p1", sequence_id: "s1" }, { project_id: "p2", sequence_id: "s2" }],
      clip_notes: { "s1:a1": { explanation: "x", lesson: "" }, "s1:zz": { explanation: "tolta", lesson: "" }, "s2:q": { explanation: "?", lesson: "" }, "s9:q": { explanation: "scollegata", lesson: "" } },
      clip_images: { "s1:yy": "clip-0123456789ab.jpg" },
    });
    expect(orphanKeys(doc, clipCards(montage(), doc), ["s1"])).toEqual(["s1:yy", "s1:zz", "s9:q"]);
  });
});

describe("the picture of a card", () => {
  it("is the action's freeze in its middle, with its graphics", () => {
    expect(pictureOf(seq, { itemIds: ["a1", "a2", "a3"] })).toEqual({ item: seq.items[2], stillAt: 1.5 });
  });

  it("without a freeze, a frame in the middle of the clip with no graphics", () => {
    const withGraphics = { ...seq, items: seq.items.map((it) => (it.id === "b1" ? { ...it, graphics: [{ id: "g" }] } : it)) } as SequenceDoc;
    const p = pictureOf(withGraphics, { itemIds: ["b1"] })!;
    expect(p.item).toMatchObject({ kind: "freeze", video_id: "v1", at: 1905, graphics: [] });
    expect(p.stillAt).toBe(0);
  });
});

describe("«Le clip del video» in the report", () => {
  const sections = (doc: ReportDoc) => [{ montage: montage(), cards: clipCards(montage(), doc) }];

  it("a card never split: the video's banner, the frame, the explanation and what it means", () => {
    const doc = report({ clip_notes: { "s1:a1": { explanation: "Il portiere esce.", lesson: "Pressare il centrale." } }, clip_images: { "s1:a1": "clip-0123456789ab.jpg" } });
    const out = clipBlocks(doc, sections(doc));
    expect(out[0]).toEqual({ type: "band", text: "Costruzione · Casa – Ospiti 1–0 · 20/12/2026" });
    const first = out[1] as Extract<ReportBlock, { type: "box" }>;
    expect(first).toMatchObject({ type: "box", keep: true, ref: "clip:s1:a1" });
    expect(first.items[0]).toEqual({ type: "clipbar", number: "01", title: "Uscita dal basso", text: "", meta: "2' · 0–0 · video 00:02" });
    expect(first.items[1]).toMatchObject({ type: "image", report_file: "clip-0123456789ab.jpg" });
    expect(JSON.stringify(first.items[2])).toContain("Pressare il centrale.");
  });

  it("an empty explanation is a line to click only in the preview", () => {
    const doc = report();
    expect(JSON.stringify(clipBlocks(doc, sections(doc), true))).toContain(EXPLANATION_PLACEHOLDER);
    expect(JSON.stringify(clipBlocks(doc, sections(doc)))).not.toContain(EXPLANATION_PLACEHOLDER);
  });

  it("is printed, numbered before the key moments, only with clips", () => {
    const doc = report();
    const input = { doc, computed: null, images: {}, setPieces: null, today: "2027-01-02" };
    expect(printedSections(input)).not.toContain("clip");
    expect(printedSections({ ...input, clips: sections(doc) })).toContain("clip");
    const titles = blocks({ ...input, clips: sections(doc) }).filter((b) => b.type === "section");
    expect(titles.map((b) => (b as { text: string }).text).some((t) => t.includes("LE CLIP DEL VIDEO"))).toBe(true);
  });

  it("a click on a card opens its explanation", () => {
    const t = targetOf(`clip:${clipKey("s1", "a1")}`)!;
    expect(t.section).toBe("clip");
    expect(panelOf(t)).toEqual({ kind: "clip", section: "clip", key: "s1:a1", label: "Clip del video" });
  });

  it("the index says how many clips lack an explanation", () => {
    const doc = report({ clip_links: [{ project_id: "p1", sequence_id: "s1" }], clip_notes: { "s1:a1": { explanation: "x", lesson: "" } } });
    const cards = clipCards(montage(), doc);
    const status = (d: ReportDoc, c: typeof cards | null) => sectionStatus("clip", { doc: d, computed: null, setPieces: null, clips: c });
    expect(status(report(), [])).toEqual({ state: "none", text: "collega un montaggio" });
    expect(status(doc, null).state).toBe("none");
    expect(status(doc, cards)).toEqual({ state: "todo", text: "1 clip senza spiegazione" });
  });
});

describe("normalizeDoc (as reports.normalize)", () => {
  it("keeps valid links, notes and pictures only", () => {
    const d = report({
      clip_links: [{ project_id: "p1", sequence_id: "s1" }, { project_id: "p1", sequence_id: "s1" }, { project_id: "../x", sequence_id: "s" }] as never,
      clip_notes: { "s1:a1": { explanation: "x", lesson: "" }, "bad key": { explanation: "x", lesson: "" }, "s1:b1": { explanation: " ", lesson: "" } } as never,
      clip_images: { "s1:a1": "clip-0123456789ab.jpg", "s1:b1": "../report.json" },
    });
    expect(d.clip_links).toEqual([{ project_id: "p1", sequence_id: "s1" }]);
    expect(Object.keys(d.clip_notes!)).toEqual(["s1:a1"]);
    expect(d.clip_images).toEqual({ "s1:a1": "clip-0123456789ab.jpg" });
  });
});
