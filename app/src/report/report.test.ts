import { describe, expect, it } from "vitest";
import type { MatchSheet, ReportBlock, ReportDoc, SheetPlayer, SquadRow, TagEvent } from "../api/types";
import { syntheticMatch } from "../ai/synthetic";
import { blocks, facts, scorersLine, squadTable, ageOn, birthIt, longDay, headerLines } from "./compose";
import { computeReport, setPlaysOf, type LoadedMatch } from "./compute";
import { changes, formationOf, matchShapes, probableXI, playerLine, videoRanges } from "./formations";
import { emptyRow, mergeSquad, normalizeDoc, seasonOf } from "./model";
import { defaultSetPieces, deliveries, jumpers, type SetPlay } from "./setPieces";
import { grid, zones, BUILD_GRID, ATTACK_GRID } from "./zones";

const MAP = { "0": "home", "1": "away" } as const;

function sp(name: string, number: number, pos: string, starter = true, extra: Partial<SheetPlayer> = {}): SheetPlayer {
  const role = pos === "G" ? "P" : /^(CD|LB|RB)/.test(pos) ? "D" : /^(F|CF)/.test(pos) ? "A" : "C";
  return { name, number, role, pos, starter, sub_in: null, sub_out: null, ...extra };
}

/** A 4-3-3 with one substitution at the 60th minute (seconds 900 of the 2nd half) and one goal each. */
function sheet(side: "home" | "away" = "home", formation = "4-3-3"): MatchSheet {
  const players = [
    sp("Mile Svilar", 99, "G"), sp("Zeki Çelik", 19, "RB"), sp("Gianluca Mancini", 23, "CD-R"), sp("Evan Ndicka", 5, "CD-L"), sp("Angeliño", 3, "LB"),
    sp("Manu Koné", 17, "CM-R"), sp("Bryan Cristante", 4, "DM"), sp("Niccolò Pisilli", 61, "CM-L"),
    sp("Paulo Dybala", 21, "RW"), sp("Artem Dovbyk", 11, "F"), sp("Stephan El Shaarawy", 92, "LW"),
    sp("Eldor Shomurodov", 14, "SUB", false, { pos: "", sub_in: 60 }), sp("Lorenzo Pellegrini", 7, "", false),
  ];
  const opponents = Array.from({ length: 11 }, (_, k) => sp(`Avversario ${k}`, k + 1, k === 0 ? "G" : k < 5 ? "CD" : k < 9 ? "CM" : "F"));
  return {
    home: side === "home" ? "AS Roma" : "Genoa", away: side === "home" ? "Genoa" : "AS Roma", side, formation, opp_formation: "4-4-2",
    players, opponents,
    subs: [
      { minute: "60'", period: 2, side, in: "Eldor Shomurodov", out: "Artem Dovbyk", seconds: 900 },
      { minute: "62'", period: 2, side, in: "Lorenzo Pellegrini", out: "Paulo Dybala", seconds: 1020 },
      { minute: "70'", period: 2, side: side === "home" ? "away" : "home", in: "X", out: "Y", seconds: 1500 },
    ],
    goals: [
      { minute: "25'", player: "Artem Dovbyk", side, own: false, penalty: false },
      { minute: "33'", player: "Avversario 9", side: side === "home" ? "away" : "home", own: false, penalty: false },
      { minute: "60'", player: "Paulo Dybala", side, own: false, penalty: true },
    ],
  };
}

const row = (name: string, extra: Partial<SquadRow> = {}): SquadRow => ({ ...emptyRow(name), ...extra });

function doc(over: Partial<ReportDoc> = {}): ReportDoc {
  return normalizeDoc({
    id: "r1", name: "Roma", team: "AS Roma", league: "Serie A", season: 0, source_team: "", warnings: [], sources: ["ESPN"],
    summary: null, summary_at: null, notes: "", until: "2026-11-14",
    matches: [{ date: "2026-11-07", opponent: "Genoa", venue: "casa", goals_for: 2, goals_against: 1, result: "V", sheet: sheet(), matchday: 11 }],
    squad: [row("Mile Svilar", { number: 99, position: "G", role: "Portiere", birth: "1999-08-27", height: 188, foot: "destro", apps: 10, minutes: 900, goals: 0 }),
      row("Artem Dovbyk", { number: 11, position: "F", role: "Punta centrale", birth: "1997-06-21", height: 189, foot: "sinistro", apps: 9, minutes: 700, goals: 5, shots: 21, assists: 1, fouls_won: 7 })],
    next: { date: "2026-11-21", time: "18:00", home: "Parma", away: "AS Roma", team_is_home: false, stadium: "Ennio Tardini", city: "Parma", matchday: 12, competition: "Serie A" },
    ...over,
  } as ReportDoc);
}

const types = (bs: ReportBlock[]) => bs.map((b) => b.type);

describe("documento del report (versione 2)", () => {
  it("un report vecchio si apre: campi nuovi vuoti, la sintesi diventa commenti", () => {
    const old = normalizeDoc({
      id: "x", name: "Vecchio", team: "Napoli", league: "", season: 2026, source_team: "", matches: [], warnings: [], sources: [], notes: "n",
      summary: { sintesi: "s", fase_possesso: "costruiscono a 3", fase_non_possesso: "blocco medio", transizioni: "", palle_inattive: "zona", punti_forza: [], punti_deboli: [], indicazioni: [] },
      summary_at: null,
    } as ReportDoc);
    expect(old.version).toBe(2);
    expect(old.squad).toEqual([]);
    expect(old.overview).toEqual({ formation: "", slots: null, injured: "", suspended: "", doubts: "" });
    expect(old.comments).toEqual({ costruzione: "costruiscono a 3", progressione_concessa: "blocco medio", inattive_favore: "zona" });
    expect(Object.values(old.sections!).every(Boolean)).toBe(true);
    // A second reading changes nothing (comments emptied by the analyst stay empty).
    expect(normalizeDoc({ ...old, comments: {} }).comments).toEqual({});
  });

  it("ricaricando la rosa le celle cambiate a mano restano", () => {
    const mine = [row("Matías Soulé", { number: 18, foot: "sinistro", edited: ["foot"] }), row("Aggiunto a mano", { edited: ["name"] }), row("Partito")];
    const fresh = [row("Matias Soule", { number: 18, foot: "", height: 182 }), row("Nuovo")];
    const out = mergeSquad(mine, fresh);
    expect(out.map((r) => r.name)).toEqual(["Matias Soule", "Nuovo", "Aggiunto a mano"]);
    expect(out[0].foot).toBe("sinistro");
    expect(out[0].height).toBe(182);
    expect(seasonOf("2026-11-21")).toBe("2026-27");
    expect(seasonOf("2027-02-01")).toBe("2026-27");
  });
});

describe("formazioni", () => {
  it("linee dalla forma media", () => {
    expect(formationOf([10, 11, 10.5, 30, 31, 30, 29, 45, 46, 55])).toBe("3-4-2-1");
    expect(formationOf([10, 10, 10, 10, 30, 30, 30, 50, 50, 50])).toBe("4-3-3");
  });

  it("tratti tra i cambi (cambi vicini insieme) e intervalli nel video intero", () => {
    const ch = changes(sheet());
    expect(ch).toHaveLength(1);
    expect(ch[0].subs.map((s) => s.in)).toEqual(["Eldor Shomurodov", "Lorenzo Pellegrini"]);
    const r = videoRanges([{ id: "v", part: "ALTRO", kickoff_offset: 10, second_half: 3000 }], { period: 1, seconds: 0 }, { period: 2, seconds: 900 });
    expect(r).toEqual([{ videoId: "v", a: 10, b: 3000 }, { videoId: "v", a: 3000, b: 3900 }]);
  });

  it("posizioni medie per fase dalla pre-analisi, etichettate coi giocatori ESPN del tratto", () => {
    const data = syntheticMatch(8000, 3);
    const shapes = matchShapes(sheet(), [{ videoId: "v", data, map: MAP }], [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: 800 }]);
    expect(shapes.analysed).toBe(true);
    expect(shapes.stretches).toHaveLength(2);
    const [a, b] = shapes.stretches;
    expect(a.fp?.players).toHaveLength(11);
    expect(a.fp?.formation).toMatch(/^1-\d(-\d)+$/);
    expect(a.fp?.players.some((p) => p.name === "Artem Dovbyk")).toBe(true);
    expect(b.from).toBe("60'");
    const sub = b.lineup.find((p) => p.name === "Eldor Shomurodov");
    expect(sub?.changed).toBe(true);
    // Both substitutions of the change (60' and 62') are on, and only they are boxed.
    expect(b.lineup.find((p) => p.name === "Lorenzo Pellegrini")?.changed).toBe(true);
    expect(b.lineup.some((p) => p.name === "Paulo Dybala" || p.name === "Artem Dovbyk")).toBe(false);
    expect(b.lineup.filter((p) => p.changed)).toHaveLength(2);
    // In possession the team stands higher than out of possession.
    const mean = (ps: { y: number }[]) => ps.reduce((s, p) => s + p.y, 0) / ps.length;
    expect(mean(a.fp!.players.slice(1))).toBeGreaterThan(mean(a.fnp!.players.slice(1)));
    expect(a.fp!.opponents.length).toBeGreaterThan(5);
  });

  it("senza pre-analisi resta la formazione iniziale ESPN", () => {
    const shapes = matchShapes(sheet(), [], []);
    expect(shapes.analysed).toBe(false);
    expect(shapes.stretches[0].lineup).toHaveLength(11);
    expect(shapes.stretches[0].fp).toBeNull();
  });

  it("probabile formazione: titolare chi ha giocato di più in quel posto, alternative sotto", () => {
    const s1 = sheet();
    const s2 = sheet();
    s2.players = s2.players.map((p) => (p.name === "Artem Dovbyk" ? { ...p, starter: false } : p.name === "Eldor Shomurodov" ? { ...p, starter: true, pos: "F" } : p));
    const s3 = sheet();
    const squad = [row("Artem Dovbyk", { number: 11, height: 189, foot: "sinistro" }), row("Eldor Shomurodov", { number: 14, height: 190, foot: "destro" })];
    const xi = probableXI([s1, s2, s3], squad)!;
    expect(xi.formation).toBe("4-3-3");
    expect(xi.slots).toHaveLength(11);
    const nine = xi.slots.find((s) => s.starter === "Artem Dovbyk")!;
    expect(nine.alternatives).toContain("14 Shomurodov 190 Dx");
    expect(playerLine("Artem Dovbyk", squad, null, true)).toBe("11 DOVBYK 189 Sx");
  });
});

describe("analisi dati (zone)", () => {
  it("dalla pre-analisi quando mancano i tag, dai tag quando ci sono", () => {
    const data = syntheticMatch(6000, 5);
    const ai = zones([{ events: [], side: "home", analyses: [{ videoId: "v", data, map: MAP }] }]);
    expect(ai.analysed).toBe(1);
    expect(ai.team.crosses.items.length + ai.team.entries.items.length).toBeGreaterThan(0);
    expect(ai.team.buildUp.ai + ai.team.recoveries.ai).toBeGreaterThan(0);
    for (const p of ai.team.buildUp.items) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(105);
    }
    const tag = (start: number): TagEvent => ({
      id: `t${start}`, video_id: "v", kind: "moment", moment: "possesso", owner: "home", attack_phase: "costruzione_bassa", defense_phase: "",
      code: "", at: null, start, end: start + 12, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
    });
    const tagged = zones([{ events: [tag(100), tag(400), tag(700)], side: "home", analyses: [{ videoId: "v", data, map: MAP }] }]);
    expect(tagged.team.buildUp.tag).toBe(1);
    expect(tagged.team.buildUp.ai).toBe(0);
    const g = grid([{ x: 10, y: 5 }, { x: 60, y: 34 }, { x: 105, y: 68 }], BUILD_GRID);
    expect(g.total).toBe(3);
    expect(g.counts[0][0]).toBe(1);
    expect(g.counts[3][2]).toBe(1);
    expect(grid([{ x: 30, y: 30 }], ATTACK_GRID).total).toBe(0);
  });

  it("calcolo completo nel formato del worker", () => {
    const data = syntheticMatch(5000, 9);
    const m: LoadedMatch = { id: "p1", side: "home", events: [], analyses: [{ videoId: "v", data, map: MAP, secondHalf: null }], videos: [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: 600 }], sheet: sheet() };
    const c = computeReport([m]);
    expect(c.shapes.p1.analysed).toBe(true);
    expect(c.metrics?.values.in.line).toBeGreaterThan(0);
    expect(c.zones.matches).toBe(1);
    expect(JSON.parse(JSON.stringify(c)).zones.matches).toBe(1);   // plain data: crosses the worker boundary
    // Tracking without an ESPN sheet (open data, anonymous teams): shapes without names, formations from the data.
    const anon = computeReport([{ ...m, sheet: null }]).shapes.p1;
    expect(anon.anonymous).toBe(true);
    expect(anon.stretches[0].fp?.players.every((p) => p.name === "")).toBe(true);
    const d = doc({ matches: [{ date: "2026-11-14", opponent: "Team B", venue: "casa", goals_for: null, goals_against: null, result: "", project_id: "p1", side: "home" }] });
    const bs = blocks({ doc: d, computed: { ...c, shapes: { p1: anon } }, images: {}, setPieces: null, today: "2026-11-14" });
    expect(bs.some((b) => b.type === "section" && b.text.startsWith("AS Roma – Team B"))).toBe(true);
  });
});

describe("palle inattive", () => {
  const plays: SetPlay[] = [
    { kind: "corner", own: true, side: 0, zone: "primo_palo", attBox: 5, attEdge: 3, defBox: 8, defEdge: 1, marking: "zona" },
    { kind: "corner", own: true, side: 0, zone: "corto", attBox: 5, attEdge: 2, defBox: 8, defEdge: 1, marking: "zona" },
    { kind: "corner", own: true, side: 2, zone: "centro", attBox: 6, attEdge: 2, defBox: 8, defEdge: 1, marking: null },
    { kind: "corner", own: false, side: 2, zone: "centro", attBox: 6, attEdge: 1, defBox: 9, defEdge: 1, marking: "uomo" },
    { kind: "punizione", own: false, side: 0, zone: "centro", attBox: 6, attEdge: 1, defBox: 9, defEdge: 2, marking: "zona" },
  ];

  it("tabelle del modello precompilate, battitori dai tag, saltatori dalle altezze, rigoristi dai gol", () => {
    const squad = [row("Artem Dovbyk", { number: 11, height: 189, minutes: 700, position: "F" }), row("Evan Ndicka", { number: 5, height: 192, minutes: 800, position: "D" }),
      row("Mile Svilar", { number: 99, height: 188, minutes: 900, position: "G" }), row("Paulo Dybala", { number: 21, foot: "sinistro", height: 177, minutes: 600, position: "F" })];
    const sp = defaultSetPieces({ plays, tags: [{ code: "corner", own: true, players: ["Paulo Dybala", "Paulo Dybala", "Artem Dovbyk"], labels: {} }] }, squad, [sheet()]);
    const corner = sp.for.find((i) => i.id === "corner");
    expect(corner?.kind === "table" && corner.rows.find((r) => r.label === "SALTATORI")?.cells).toEqual(["5", "6"]);
    expect(corner?.kind === "table" && corner.rows.find((r) => r.label === "COPERTURA")?.cells).toEqual(["2", "1"]);
    expect(sp.for.find((i) => i.id === "corner_takers")).toMatchObject({ text: "21 DYBALA (Sx) / 11 DOVBYK" });
    expect(sp.for.find((i) => i.id === "penalties")).toMatchObject({ text: "21 DYBALA (Sx)" });
    const against = sp.against.find((i) => i.id === "corner_against");
    expect(against?.kind === "table" && against.rows.find((r) => r.label === "A UOMO")?.cells).toEqual(["", "1"]);
    expect(jumpers(squad)).toEqual(["5 NDICKA (192)", "11 DOVBYK (189)", "21 DYBALA (177)"]);
    expect(deliveries(plays, true).left).toEqual({ total: 2, primo_palo: 1, corto: 1 });
    expect(setPlaysOf([]).plays).toEqual([]);
  });
});

describe("composizione dei blocchi", () => {
  it("copertina, intestazione e le cinque sezioni del modello", () => {
    const d = doc();
    const bs = blocks({ doc: d, computed: null, images: { logo: "data:image/png;base64,AA" }, setPieces: defaultSetPieces({ plays: [], tags: [] }, d.squad!, []), today: "2026-11-14" });
    expect(types(bs).slice(0, 3)).toEqual(["header", "cover", "section"]);
    const cover = bs[1] as Extract<ReportBlock, { type: "cover" }>;
    expect(cover).toMatchObject({ matchday: "12ª Giornata", season: "Stagione 2026-27", team: "AS Roma", competition: "Serie A" });
    expect(cover.when).toBe("Sabato 21 novembre 2026 – h.18.00");
    expect(cover.sections.map((s) => s.label)).toEqual(["1 – ROSA E STATISTICHE", "2 – TEAM OVERVIEW", "3 – ANALISI DATI", "4 – FORMAZIONI SCHIERATE", "5 – PALLE INATTIVE"]);
    const sections = bs.filter((b): b is Extract<ReportBlock, { type: "section" }> => b.type === "section").map((b) => b.text);
    expect(sections[0]).toBe("1 - LA ROSA – 2026-27");
    expect(sections).toContain("4 - FORMAZIONI SCHIERATE");
    expect(sections).toContain("AS Roma – Genoa 2-1");
    expect(bs.some((b) => b.type === "fields" && b.items.some((f) => f.label === "Marcatori" && f.text.includes("Dovbyk")))).toBe(true);
    const header = bs[0] as Extract<ReportBlock, { type: "header" }>;
    expect(header.home).toBe("Parma");
    expect(header.lines[0]).toBe("Stagione 2026-27 · Serie A – 12ª giornata");
    // Without pre-analysis: the ESPN formation, said so.
    expect(bs.some((b) => b.type === "columns" && JSON.stringify(b).includes("formazione iniziale ESPN"))).toBe(true);
  });

  it("le sezioni tolte non entrano; commenti sotto i blocchi", () => {
    const d = doc({ sections: { rosa: true, overview: false, dati: false, formazioni: false, inattive: false }, comments: { rosa: "Rosa giovane." } });
    const bs = blocks({ doc: d, computed: null, images: {}, setPieces: null, today: "2026-11-14" });
    const sections = bs.filter((b) => b.type === "section");
    expect(sections).toHaveLength(1);
    expect(bs).toContainEqual({ type: "comment", text: "Rosa giovane." });
    expect((bs[1] as Extract<ReportBlock, { type: "cover" }>).sections).toHaveLength(1);
  });

  it("tabella della rosa come nel modello: età al giorno della partita, per 90' solo da 90 minuti", () => {
    const t = squadTable([row("Artem Dovbyk", { number: 11, role: "Punta centrale", birth: "1997-06-21", country: "UKR", height: 189, foot: "sinistro", apps: 9, goals: 5, minutes: 700, shots: 21, assists: 1, fouls_won: 7 }),
      row("Giovane", { minutes: 45, shots: 2, apps: 1 }), row("Nascosto", { hidden: true })], "2026-11-21") as Extract<ReportBlock, { type: "table" }>;
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0]).toEqual(["11", "Artem Dovbyk\nPunta centrale", "21/giu/1997\n(29)", "UKR", "1,89m", "sinistro", "9", "5", "700", "2,70", "0,13", "0,90"]);
    expect(t.rows[1][9]).toBe("");
    expect(t.numbered).toBe(true);
    expect(birthIt("1999-08-27")).toBe("27/ago/1999");
    expect(ageOn("1999-08-27", "2026-08-26")).toBe(26);
    expect(longDay("2026-11-22")).toBe("Domenica 22 novembre 2026");
  });

  it("marcatori con autogol e rigori; intestazione senza prossima partita", () => {
    const s = sheet();
    s.goals.push({ minute: "80'", player: "Avversario 3", side: "away", own: true, penalty: false });
    expect(scorersLine(s)).toBe("25° Dovbyk (R), 33° 9 (G), 60° Dybala [r] (R), 80° a.g. 3 (R)");
    expect(headerLines(doc({ next: null }))[0]).toBe("Stagione 2026-27");
  });

  it("a Claude solo conteggi e numeri", () => {
    const d = doc();
    const data = syntheticMatch(4000, 11);
    const c = computeReport([{ id: "p1", side: "home", events: [], analyses: [{ videoId: "v", data, map: MAP, secondHalf: null }], videos: [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: 500 }], sheet: sheet() }]);
    const f = facts({ ...d, matches: [{ ...d.matches[0], project_id: "p1", side: "home" }] }, c) as Record<string, unknown>;
    expect(f.squadra).toBe("AS Roma");
    expect(JSON.stringify(f)).not.toContain("data:image");
    expect((f.analisi_dati as Record<string, unknown>).con_pre_analisi).toBe(1);
  });
});
