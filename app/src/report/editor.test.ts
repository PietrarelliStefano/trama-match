import { describe, expect, it } from "vitest";
import type { ReportDoc, ReportMark, SetPieceItem } from "../api/types";
import { blocks } from "./compose";
import type { Computed } from "./compute";
import { gridStep } from "./gridKeys";
import { DEFAULT_SPLIT, formWidth, MIN_FORM, MIN_PREVIEW, splitAt } from "./layout";
import { autoName, copyName, displayName, fixtureText, isAutoName, shortTeam, visibleReports, withAutoName } from "./listing";
import { emptyRow, normalizeDoc } from "./model";
import { normalise, sameTeam } from "./names";
import { HEADER_BAND, hit, pick, sectionAt, sectionStarts, targetOf } from "./pageMap";
import { EDITOR_SECTIONS, missingAdvice, neighbour, sectionStatus, sectionStatuses } from "./sections";
import { cellValue } from "./SquadEditor";

const doc = (p: Partial<ReportDoc> = {}): ReportDoc =>
  normalizeDoc({ id: "r1", name: "AS Roma · Team Report", team: "AS Roma", league: "Serie A", season: 0, source_team: "", matches: [], warnings: [], sources: [], summary: null, summary_at: null, notes: "", created_at: "", updated_at: "", ...p } as ReportDoc);
const next = { date: "2026-11-22", time: "18:00", home: "Parma", away: "AS Roma", team_is_home: false, stadium: "Tardini", city: "Parma", matchday: 12, competition: "Serie A" };
const match = (p: Record<string, unknown> = {}) => ({ date: "2026-11-07", opponent: "Sassuolo", venue: "casa", goals_for: 2, goals_against: 0, result: "V", ...p }) as ReportDoc["matches"][number];
const sheet = { home: "AS Roma", away: "Sassuolo", side: "home", formation: "3-4-2-1", opp_formation: "4-3-3", players: [], opponents: [], subs: [], goals: [] };
const table: SetPieceItem = { kind: "table", id: "corners", title: "Corner", columns: ["N."], rows: [{ label: "In area", cells: ["5"] }] };
const maps = (n: number) => Object.fromEntries(["buildUp", "entries", "crosses", "recoveries", "progression"].map((k) => [k, { items: Array(n).fill({ x: 60, y: 30, from: { x: 60, y: 30 } }), tag: 0, ai: 0 }]));
const computed = (matches: number) => ({ zones: { matches, analysed: matches, team: maps(1), conceded: maps(0) }, shapes: {}, setPlays: { plays: [], tags: [] } }) as unknown as Computed;

describe("section status", () => {
  const empty = { doc: doc(), computed: null, setPieces: null };
  it("says what is missing on an empty report", () => {
    const s = sectionStatuses(empty);
    expect(s.setup).toEqual({ state: "missing", text: "nessuna partita" });
    expect(s.cover.state).toBe("missing");
    expect(s.rosa).toEqual({ state: "missing", text: "rosa non caricata" });
    expect(s.overview.state).toBe("missing");
    expect(s.dati.state).toBe("missing");
    expect(s.formazioni.state).toBe("missing");
    expect(s.inattive.state).toBe("missing");
    expect(s.note).toEqual({ state: "none", text: "facoltative" });
    expect(Object.keys(s)).toEqual(EDITOR_SECTIONS.map((x) => x.id));
  });
  it("data present but the analyst's part missing: to be completed", () => {
    const d = doc({ matches: [match({ sheet, project_id: "p1", side: "home" })], squad: [emptyRow("Svilar"), { ...emptyRow("Dybala"), hidden: true }], next: { ...next, time: "", stadium: "" } });
    const input = { doc: d, computed: computed(1), setPieces: { for: [table], against: [] } };
    expect(sectionStatus("setup", input)).toEqual({ state: "ok", text: "1 partita, 1 con video" });
    expect(sectionStatus("cover", input)).toEqual({ state: "todo", text: "manca: ora, stadio, stagione, allenatore" });
    expect(sectionStatus("rosa", input)).toEqual({ state: "todo", text: "manca il commento" });
    expect(sectionStatus("dati", input)).toEqual({ state: "todo", text: "0 commenti su 8" });
    expect(sectionStatus("inattive", input)).toEqual({ state: "todo", text: "0 commenti su 2" });
    expect(sectionStatus("formazioni", input).state).toBe("todo");
  });
  it("complete with data and comments; a section left out of the PDF says so", () => {
    const comments = Object.fromEntries(["rosa", "overview", "numeri", "costruzione", "ingressi_area", "cross", "recuperi", "assetto", "progressione_concessa", "ingressi_concessi", "cross_concessi", "formazioni", "inattive_favore", "inattive_contro"].map((k) => [k, "x"]));
    const d = doc({ matches: [match({ sheet })], squad: [emptyRow("Svilar")], next, comments, cover: { season: "2026-27", coach: "Gasperini", color: "" }, notes: "nota" });
    const input = { doc: d, computed: computed(1), setPieces: { for: [table], against: [] } };
    const s = sectionStatuses(input);
    expect(Object.values(s).map((x) => x.state)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", "ok", "ok", "none", "none", "ok"]);
    expect(s.rosa.text).toBe("1 giocatore");
    expect(sectionStatus("dati", { ...input, doc: { ...d, sections: { ...d.sections!, dati: false } } })).toEqual({ state: "off", text: "non nel PDF" });
    expect(sectionStatus("dati", { ...input, doc: { ...d, comments: { ...comments, cross: " " } } }).text).toBe("7 commenti su 8");
  });
  it("set pieces with empty tables count as no data", () => {
    const blank: SetPieceItem = { ...table, rows: [{ label: "In area", cells: [" "] }] } as SetPieceItem;
    expect(sectionStatus("inattive", { doc: doc(), computed: null, setPieces: { for: [blank], against: [{ kind: "text", id: "j", title: "S", text: "" }] } }).state).toBe("missing");
  });
  it("a linked match with nothing read: the section is missing, and the panel says what to do", () => {
    const c = computed(1);
    const nothing = { ...c, zones: { ...c.zones, analysed: 0, team: maps(0) } } as unknown as Computed;
    const input = { doc: doc({ matches: [match({ project_id: "p1", side: "home" })] }), computed: nothing, setPieces: null };
    expect(sectionStatus("dati", input)).toEqual({ state: "missing", text: "mancano tag e pre-analisi" });
    expect(missingAdvice("dati", input)).toContain("avvia la pre-analisi");
    expect(missingAdvice("inattive", input)).toContain("tag delle palle inattive");
    expect(missingAdvice("dati", { ...input, doc: doc() })).toContain("Collega almeno una partita");
    expect(missingAdvice("dati", { ...input, computed: c })).toBe("");
    expect(missingAdvice("rosa", input)).toBe("");
  });
  it("neighbours follow the index", () => {
    expect(neighbour("setup", -1)).toBeNull();
    expect(neighbour("cover", 1)).toBe("rosa");
    expect(neighbour("note", 1)).toBeNull();
  });
});

describe("page map", () => {
  const m = (ref: string, page: number, y: number, h = 0.03, x = 0.06, w = 0.88): ReportMark => ({ ref, page, x, y, w, h });
  const marks = [
    m("section:cover", 1, 0, 1, 0, 1),
    m("section:rosa", 2, 0.11), m("field:rosa:squad", 2, 0.14, 0.7), m("comment:rosa", 2, 0.86, 0.05),
    m("section:overview", 3, 0.11), m("field:overview:formation", 3, 0.15, 0.1, 0.06, 0.28), m("comment:overview", 3, 0.16, 0.05, 0.36, 0.5),
    m("section:dati", 4, 0.11), m("comment:costruzione", 4, 0.6, 0.05, 0.06, 0.38),
    m("section:formazioni", 6, 0.11),
    m("section:inattive", 8, 0.11), m("field:inattive:sp-for-corners", 8, 0.3, 0.2, 0.06, 0.43), m("field:note:notes", 8, 0.8, 0.05),
  ];
  it("refs lead to a part of the form and a field", () => {
    expect(targetOf("section:dati")).toEqual({ section: "dati", label: "Analisi dati" });
    expect(targetOf("comment:cross")).toEqual({ section: "dati", field: "comment:cross", label: "Commento: Cross" });
    expect(targetOf("field:rosa:squad")).toEqual({ section: "rosa", field: "squad", label: "Tabella della rosa" });
    expect(targetOf("field:inattive:sp-for-corners")?.field).toBe("sp-for-corners");
    expect(targetOf("comment:boh")).toBeNull();
    expect(targetOf("section:boh")).toBeNull();
    expect(targetOf("altro")).toBeNull();
  });
  it("finds where each section starts", () => {
    const s = sectionStarts(marks);
    expect(s.cover).toEqual({ page: 1, y: 0 });
    expect(s.dati?.page).toBe(4);
    expect(s.note).toEqual({ page: 8, y: 0.8 });
    expect(s.setup).toBeUndefined();
    // A section over several pages (one title per match) starts at the first.
    expect(sectionStarts([...marks, m("section:formazioni", 7, 0.11)]).formazioni?.page).toBe(6);
  });
  it("a page without a title belongs to the section before it", () => {
    expect(sectionAt(marks, 1)).toBe("cover");
    expect(sectionAt(marks, 5)).toBe("dati");
    expect(sectionAt(marks, 7)).toBe("formazioni");
    expect(sectionAt(marks, 8, 0.5)).toBe("inattive");
    expect(sectionAt(marks, 8, 0.9)).toBe("note");
    expect(sectionAt(marks, 2, 0.05)).toBe("cover");
    expect(sectionAt([], 3)).toBeNull();
  });
  it("a click picks the smallest area under it, the header band, else the section", () => {
    expect(hit(marks, 2, 0.5, 0.5)?.ref).toBe("field:rosa:squad");
    expect(hit(marks, 3, 0.5, 0.18)?.ref).toBe("comment:overview");
    expect(hit(marks, 3, 0.9, 0.9)).toBeNull();
    expect(pick(marks, 3, 0.5, 0.18)).toMatchObject({ section: "overview", field: "comment:overview" });
    expect(pick(marks, 4, 0.5, HEADER_BAND / 2)).toMatchObject({ section: "cover", field: "next" });
    expect(pick(marks, 1, 0.5, 0.02)).toMatchObject({ section: "cover", area: null });
    expect(pick(marks, 5, 0.5, 0.5)).toMatchObject({ section: "dati", area: null });
    expect(pick([], 1, 0.5, 0.5)).toBeNull();
  });
  it("the blocks carry the refs the map reads", () => {
    const d = doc({ squad: [emptyRow("Svilar")], next, comments: { rosa: "Bene", cross: "Molti", inattive_favore: "Ok" }, overview: { ...doc().overview!, injured: "Dybala" }, notes: "Nota" });
    const out = blocks({ doc: d, computed: null, images: {}, setPieces: { for: [table], against: [] }, today: "2026-11-16" });
    const refs: string[] = [];
    const walk = (list: typeof out) => list.forEach((b) => { if (b.ref) refs.push(b.ref); if (b.type === "columns") b.items.forEach(walk); if (b.type === "box") walk(b.items); });
    walk(out);
    for (const r of ["section:cover", "section:rosa", "field:rosa:squad", "comment:rosa", "section:overview", "field:overview:absences", "section:dati", "section:formazioni", "section:inattive", "field:inattive:sp-for-corners", "comment:inattive_favore", "field:note:notes"]) expect(refs).toContain(r);
    for (const r of refs) expect(targetOf(r), r).not.toBeNull();
  });
});

describe("list of reports", () => {
  it("names a report after the match it prepares", () => {
    expect(shortTeam("AS Roma")).toBe("Roma");
    expect(shortTeam("Hellas Verona")).toBe("Hellas Verona");
    expect(shortTeam("FC")).toBe("FC");
    expect(fixtureText(next)).toBe("verso Parma–Roma, 12ª giornata");
    expect(fixtureText({ ...next, matchday: null })).toBe("verso Parma–Roma");
    expect(fixtureText(null)).toBe("");
    expect(autoName("AS Roma", next)).toBe("AS Roma · verso Parma–Roma, 12ª giornata");
    expect(autoName("AS Roma", null)).toBe("AS Roma · Team Report");
  });
  it("the automatic name follows team and next match, a name written by the analyst stays", () => {
    const a = doc();
    expect(isAutoName(a.name, a.team, a.next)).toBe(true);
    expect(withAutoName(a, { ...a, next }).name).toBe("AS Roma · verso Parma–Roma, 12ª giornata");
    const b = withAutoName(a, { ...a, next });
    expect(withAutoName(b, { ...b, team: "Napoli" }).name).toBe("Napoli · verso Parma–Roma, 12ª giornata");
    const mine = { ...a, name: "Roma per sabato" };
    expect(withAutoName(mine, { ...mine, next }).name).toBe("Roma per sabato");
    // Typing the name itself is never overruled.
    expect(withAutoName(a, { ...a, name: "AS Roma · Team Repor" }).name).toBe("AS Roma · Team Repor");
  });
  it("shows the reports of the match's team, all on request", () => {
    const list = [{ team: "AS Roma" }, { team: "Team A" }, { team: "Roma" }];
    expect(visibleReports(list, "AS Roma", false)).toEqual([{ team: "AS Roma" }, { team: "Roma" }]);
    expect(visibleReports(list, "AS Roma", true)).toHaveLength(3);
    expect(visibleReports(list, "", false)).toHaveLength(3);
    expect(visibleReports(list, "Napoli", false)).toEqual([]);
  });
  it("old names read like the new ones in the list", () => {
    expect(displayName({ name: "AS Roma · Team Report", team: "AS Roma", next })).toBe("AS Roma · verso Parma–Roma, 12ª giornata");
    expect(displayName({ name: "AS Roma · Team Report", team: "AS Roma", next: null })).toBe("AS Roma · Team Report");
    expect(displayName({ name: "Mio", team: "AS Roma", next })).toBe("Mio");
  });
  it("reports saved without name or team do not break the list (A0)", () => {
    const broken = [{ team: null }, { team: undefined }, { team: "AS Roma" }] as unknown as { team: string }[];
    expect(visibleReports(broken, "AS Roma", false)).toEqual([{ team: "AS Roma" }]);
    expect(visibleReports(broken, "AS Roma", true)).toHaveLength(3);
    const missing = { name: null, team: null, next: null } as unknown as Parameters<typeof displayName>[0];
    expect(displayName(missing)).toBe("Team Report");
    expect(displayName({ ...missing, next })).toBe("verso Parma–Roma, 12ª giornata");
    expect(autoName("", null)).toBe("Team Report");
    expect(normalise(null)).toBe("");
    expect(sameTeam(null, "AS Roma")).toBe(false);
    expect(sameTeam("AS Roma", undefined)).toBe(false);
    const doc = normalizeDoc({ id: "x" } as unknown as ReportDoc);
    expect(doc.name).toBe("");
    expect(doc.team).toBe("");
  });
  it("copies are numbered", () => {
    expect(copyName("X", ["X"])).toBe("X (copia)");
    expect(copyName("X (copia)", ["X", "X (copia)"])).toBe("X (copia 2)");
    expect(copyName("X (copia 2)", ["X", "X (copia)", "X (copia 2)"])).toBe("X (copia 3)");
  });
});

describe("cells and divider", () => {
  const none = { shift: false, alt: false, meta: false, ctrl: false };
  const text = (start: number, end: number, length: number) => ({ kind: "text" as const, start, end, length });
  it("Enter and the vertical arrows change row", () => {
    expect(gridStep("Enter", none, text(1, 1, 3))).toEqual({ dr: 1, dc: 0 });
    expect(gridStep("Enter", { ...none, shift: true }, text(1, 1, 3))).toEqual({ dr: -1, dc: 0 });
    expect(gridStep("ArrowDown", none, text(1, 1, 3))).toEqual({ dr: 1, dc: 0 });
    expect(gridStep("ArrowUp", none, text(0, 0, 3))).toEqual({ dr: -1, dc: 0 });
  });
  it("the horizontal arrows leave the cell only at the edge of its text", () => {
    expect(gridStep("ArrowLeft", none, text(0, 0, 3))).toEqual({ dr: 0, dc: -1 });
    expect(gridStep("ArrowLeft", none, text(1, 1, 3))).toBeNull();
    expect(gridStep("ArrowLeft", none, text(0, 3, 3))).toBeNull();
    expect(gridStep("ArrowRight", none, text(3, 3, 3))).toEqual({ dr: 0, dc: 1 });
    expect(gridStep("ArrowRight", none, text(2, 2, 3))).toBeNull();
    expect(gridStep("ArrowRight", { ...none, shift: true }, text(3, 3, 3))).toBeNull();
  });
  it("menus keep ↑ ↓, multi-line text keeps Enter, shortcuts are left alone", () => {
    const select = { kind: "select" as const, start: 0, end: 0, length: 0 };
    expect(gridStep("ArrowDown", none, select)).toBeNull();
    expect(gridStep("ArrowRight", none, select)).toEqual({ dr: 0, dc: 1 });
    expect(gridStep("Enter", none, select)).toEqual({ dr: 1, dc: 0 });
    expect(gridStep("Enter", none, { kind: "area", start: 0, end: 0, length: 0 })).toBeNull();
    expect(gridStep("ArrowDown", { ...none, meta: true }, text(0, 0, 0))).toBeNull();
    expect(gridStep("a", none, text(0, 0, 0))).toBeNull();
    expect(gridStep("Tab", none, text(0, 0, 0))).toBeNull();
  });
  it("squad cells: numbers with a comma, empty number and height are «none», the rest 0", () => {
    expect(cellValue("name", "Svilar")).toBe("Svilar");
    expect(cellValue("height", "", true)).toBeNull();
    expect(cellValue("goals", "", true)).toBe(0);
    expect(cellValue("minutes", "1,5", true)).toBe(1.5);
    expect(cellValue("minutes", "abc", true)).toBeUndefined();
  });
  it("the divider leaves both columns usable", () => {
    expect(formWidth(0.6, 1200)).toBe(720);
    expect(formWidth(DEFAULT_SPLIT, 1238)).toBeGreaterThanOrEqual(790);
    expect(formWidth(0.05, 1200)).toBe(MIN_FORM);
    expect(formWidth(0.99, 1200)).toBe(1200 - MIN_PREVIEW);
    expect(formWidth(NaN, 1000)).toBe(Math.round(1000 * DEFAULT_SPLIT));
    expect(formWidth(0.5, 300)).toBe(300);
    expect(splitAt(600, 1200)).toBe(0.5);
    expect(splitAt(10, 1200)).toBeCloseTo(MIN_FORM / 1200, 3);
    expect(splitAt(100, 0)).toBe(DEFAULT_SPLIT);
  });
});
