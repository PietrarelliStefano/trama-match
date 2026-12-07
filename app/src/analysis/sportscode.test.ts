import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Player, Project, SportscodeFile, SportscodeInstance, TagEvent } from "../api/types";
import { buildCodebook, type EventCode, type MomentCode } from "./codebook";
import { toSportscodeXml } from "./exporters";
import {
  actorOf, codeRows, coincidentTags, fileShape, findOffset, importOps, instanceTag, instanceTags, labelKey, labelOptions, labelRows, labelTags,
  looksLikeName, mergedPhases, normalize, phasesOf, playersToAdd, proposeTarget, savedLabelMapping, savedMapping, SC_REASON, shotMarks, sideRows,
  type ImportContext, type LabelRow,
} from "./sportscode";
import { readEvent } from "./perspective";
import { applyOps, pressEvent, pressMoment, toggleLabel } from "./tagging";

const continuous = Object.fromEntries(buildCodebook().moments.map((m) => [m.id, { oneTouch: false }]));
const book = buildCodebook({ codes: continuous });
const names = { home: "Atalanta", away: "Bologna" };
const project = { id: "p", ...{ home_name: names.home, away_name: names.away }, videos: [{ id: "v1", part: "1T", kickoff_offset: 10, fps: 25 }] } as unknown as Project;
const players: Player[] = [
  { id: "p10", team: "home", number: 10, name: "Rossi", role: "A", starter: true, position: 0 },
  { id: "b10", team: "away", number: 10, name: "Orsolini", role: "A", starter: true, position: 0 },
  { id: "b7", team: "away", number: 7, name: "Ndoye", role: "A", starter: true, position: 1 },
];
const ctx: ImportContext = { videoId: "v1", offset: 0, duration: 2700, analysed: "home", book, players, names };

/** Minimal reader of our own XML (the engine does it for real; here only the round trip matters). */
function readXml(xml: string): SportscodeFile {
  const un = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const instances: SportscodeInstance[] = [...xml.matchAll(/<instance>([\s\S]*?)<\/instance>/g)].map((m) => {
    const body = m[1];
    const one = (tag: string) => un(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(body)?.[1] ?? "");
    return {
      id: one("ID"), start: Number(one("start")), end: Number(one("end")), code: one("code"), note: "",
      labels: [...body.matchAll(/<label><group>(.*?)<\/group><text>(.*?)<\/text><\/label>/g)].map((l) => ({ group: un(l[1]), text: un(l[2]) })),
    };
  });
  const rows = [...xml.matchAll(/<row><code>(.*?)<\/code>/g)].map((r) => ({ code: un(r[1]), color: "" }));
  return { instances, rows, skipped: 0, file: "x.xml" };
}

function tagged(): TagEvent[] {
  let events: TagEvent[] = [];
  const press = (t: number, id: string, shift = false) => {
    const c = book.byId.get(id)!;
    const c2 = { videoId: "v1", events, t, duration: 2700, team: "home" as const };
    const res = c.kind === "moment" ? pressMoment(c2, c as MomentCode, shift) : pressEvent(c2, c as EventCode, shift);
    events = applyOps(events, res.ops);
    return res.select!;
  };
  press(70, "costruzione_bassa");
  const shot = press(75, "tiro");
  press(80, "riaggressione");
  press(95, "pressing_alto");
  press(110, "contropiede");
  const against = press(112, "tiro", true);
  press(120, "corner", true);
  press(140, "gioco_fermo");
  press(145, "gioco_fermo");
  events = events.map((e) => {
    if (e.id === shot) return { ...toggleLabel(e, "tiro_esito", "fuori", true), players: ["p10"], note: "tiro debole" };
    if (e.id === against) return { ...toggleLabel(toggleLabel(e, "corpo", "testa", true), "flag", "chiave", false), players: ["b10"] };
    if (e.attack_phase === "costruzione_bassa") return { ...toggleLabel(e, "pressione_avv", "contrastata", true), labels: { ...toggleLabel(e, "pressione_avv", "contrastata", true).labels, zona: "1-2" } };
    return e;
  });
  return events;
}

describe("sportscode import", () => {
  it("normalises names", () => {
    expect(normalize("Tiro – CASA")).toBe("tiro casa");
    expect(normalize("Calcio d'Inizio")).toBe("calcio d inizio");
    expect(normalize("Più  Già")).toBe("piu gia");
  });

  it("proposes codes and teams from the names", () => {
    expect(proposeTarget("FP · Costruzione bassa", book, names)).toEqual({ code: "costruzione_bassa", team: "us" });
    expect(proposeTarget("FNP · Loro costruzione bassa", book, names)).toEqual({ code: "costruzione_bassa", team: "them" });
    expect(proposeTarget("FNP · Pressing alto", book, names)).toEqual({ code: "pressing_alto", team: "us" });
    expect(proposeTarget("TN · Riaggressione", book, names)).toEqual({ code: "riaggressione", team: "us" });
    expect(proposeTarget("FNP Costruzione bassa", book, names)).toEqual({ code: "costruzione_bassa", team: "them" });
    expect(proposeTarget("Tiro subito", book, names)).toEqual({ code: "tiro", team: "them" });
    expect(proposeTarget("TIRO CASA", book, names)).toEqual({ code: "tiro", team: "home" });
    expect(proposeTarget("Tiro - Avv", book, names)).toEqual({ code: "tiro", team: "them" });
    expect(proposeTarget("Tiro Bologna", book, names)).toEqual({ code: "tiro", team: "auto" });
    expect(proposeTarget("corner", book, names)).toEqual({ code: "corner", team: "us" });
    expect(proposeTarget("Corner", book, names, true)).toEqual({ code: "corner", team: "auto" });
    expect(proposeTarget("Calcio d'angolo OSPITI", book, names)).toEqual({ code: "corner", team: "away" });
    expect(proposeTarget("Goal", book, names)?.code).toBe("gol");
    expect(proposeTarget("Costruzioni basse", book, names)?.code).toBe("costruzione_bassa");
    expect(proposeTarget("Gioco Fermo", book, names)).toEqual({ code: "gioco_fermo", team: "us" });
    expect(proposeTarget("Pressione alta", book, names)).toEqual({ code: "pressing_alto", team: "us" });
    expect(proposeTarget("Riscaldamento portieri", book, names)).toBeNull();
    expect(proposeTarget("XYZ", book, names)).toBeNull();
  });

  it("resolves the team per instance", () => {
    const inst = (code: string, team?: string): SportscodeInstance => ({
      id: "1", start: 0, end: 1, code, note: "", labels: team ? [{ group: "Squadra", text: team }] : [],
    });
    expect(actorOf(inst("Tiro Bologna"), "auto", "home", names)).toBe("away");
    expect(actorOf(inst("Corner", "Atalanta"), "auto", "away", names)).toBe("home");
    expect(actorOf(inst("Corner", "Ospite"), "auto", "home", names)).toBe("away");
    expect(actorOf(inst("Corner"), "auto", "away", names)).toBe("away");
    expect(actorOf(inst("Corner"), "them", "away", names)).toBe("home");
  });

  it("round-trips our own export: same codes, times and labels", () => {
    const events = tagged();
    for (const team of ["home", "away"] as const) {
      const xml = toSportscodeXml(project, project.videos[0], events, team, book, players);
      const file = readXml(xml);
      const rows = codeRows(file, book, {}, names);
      expect(rows.every((r) => r.source === "auto")).toBe(true);
      const { tags, unmapped, dropped } = instanceTags(file, rows, { ...ctx, analysed: team });
      expect(unmapped + dropped).toBe(0);
      expect(tags.every((t) => t.status === "proposed" && t.origin === "import" && t.ai_score === null)).toBe(true);
      expect(tags.every((t) => t.ai_reason!.startsWith(`${SC_REASON}: `))).toBe(true);
      const again = toSportscodeXml(project, project.videos[0], tags.map((t) => ({ ...t, status: "confirmed" as const })), team, book, players);
      expect(again).toBe(xml);
    }
    // The neutral fields come back too.
    const file = readXml(toSportscodeXml(project, project.videos[0], events, "home", book, players));
    const { tags } = instanceTags(file, codeRows(file, book, {}, names), ctx);
    const neutral = (e: TagEvent) => [e.kind, e.moment, e.owner, e.attack_phase, e.defense_phase, e.code, e.start, e.end].join("|");
    const confirmed = events.filter((e) => e.end > e.start);
    expect(tags.map(neutral).sort()).toEqual(confirmed.map(neutral).sort());
    const shot = tags.find((t) => t.code === "tiro" && t.owner === "away")!;
    expect(shot.players).toEqual(["b10"]);
    expect(shot.labels).toEqual({ corpo: "testa", flag: ["chiave"] });
    expect(tags.find((t) => t.code === "tiro" && t.owner === "home")!.note).toBe("tiro debole");
    expect(tags.find((t) => t.attack_phase === "costruzione_bassa")!.labels.zona).toBe("1-2");
  });

  it("keeps the overlaps and the exact times, and keeps unknown labels in the note", () => {
    const file: SportscodeFile = {
      file: "", skipped: 0, rows: [],
      instances: [
        { id: "1", start: 10, end: 40, code: "Costruzione bassa", note: "", labels: [{ group: "Esito", text: "Tiro" }, { group: "Tattica", text: "Rombo" }] },
        { id: "2", start: 20, end: 30, code: "Contropiede subito", note: "da rivedere", labels: [{ group: "", text: "7" }, { group: "", text: "sinistra" }] },
        { id: "3", start: 50, end: 50.1, code: "Costruzione bassa", note: "", labels: [] },
        { id: "4", start: 60, end: 60, code: "Tiro", note: "", labels: [{ group: "Giocatore", text: "10 Rossi" }] },
        { id: "5", start: 61, end: 65, code: "Riscaldamento", note: "", labels: [] },
      ],
    };
    const rows = codeRows(file, book, {}, names);
    const res = instanceTags(file, rows, ctx);
    expect(res.unmapped).toBe(1);
    expect(res.dropped).toBe(1); // too short for a moment
    const [build, counter, shot] = res.tags;
    expect([build.start, build.end, counter.start, counter.end]).toEqual([10, 40, 20, 30]);
    expect(build.labels).toEqual({ esito: "tiro" });
    expect(build.note).toBe("Tattica: Rombo");
    expect(counter.owner).toBe("away");
    expect(counter.players).toEqual(["b7"]);
    expect(counter.note).toBe("da rivedere\nsinistra");
    // An instant: the code's own clip around it.
    expect([shot.start, shot.end, shot.at]).toEqual([52, 63, 60]);
    expect(shot.players).toEqual(["p10"]);
    // Offset and the length of the video.
    const shifted = instanceTag(file.instances[0], { code: "costruzione_bassa", team: "us" }, { ...ctx, offset: -15, duration: 20 })!;
    expect([shifted.start, shifted.end]).toEqual([0, 20]);
  });

  it("uses the saved mapping and saves the confirmed one", () => {
    const file: SportscodeFile = { file: "", skipped: 0, rows: [{ code: "Ripartenza", color: "#ff0000" }], instances: [
      { id: "1", start: 1, end: 9, code: "Ripartenza", note: "", labels: [] },
      { id: "2", start: 11, end: 19, code: "Ripartenza", note: "", labels: [] },
      { id: "3", start: 1, end: 9, code: "Riscaldamento", note: "", labels: [] },
    ] };
    const saved = { codes: { ripartenza: { code: "consolidamento", team: "them" as const }, riscaldamento: { ignore: true } } };
    const rows = codeRows(file, book, saved, names);
    expect(rows).toEqual([
      { xml: "Ripartenza", key: "ripartenza", count: 2, color: "#ff0000", target: saved.codes.ripartenza, source: "saved" },
      { xml: "Riscaldamento", key: "riscaldamento", count: 1, color: "", target: { ignore: true }, source: "saved" },
    ]);
    const changed = [{ ...rows[0], target: { code: "contropiede", team: "us" as const } }, rows[1]];
    expect(savedMapping({ codes: { altro: { code: "tiro", team: "us" } } }, changed)).toEqual({
      codes: { altro: { code: "tiro", team: "us" }, ripartenza: { code: "contropiede", team: "us" }, riscaldamento: { ignore: true } },
    });
    // A saved code that no longer exists in the code window is proposed again.
    expect(codeRows(file, book, { codes: { ripartenza: { code: "sparito", team: "us" } } }, names)[0].source).toBe("auto");
  });

  it("replaces the previous import still to review, and does not propose again what was decided", () => {
    const file: SportscodeFile = { file: "", skipped: 0, rows: [], instances: [
      { id: "1", start: 1, end: 9, code: "Tiro", note: "", labels: [] },
      { id: "2", start: 20, end: 30, code: "Tiro", note: "", labels: [] },
    ] };
    const rows = codeRows(file, book, {}, names);
    const first = instanceTags(file, rows, ctx).tags;
    const accepted = { ...first[0], status: "confirmed" as const };
    const other = { ...first[1], id: "x", ai_reason: "Evento importato", origin: "import" as const };
    const events = [accepted, first[1], other];
    const second = instanceTags(file, rows, ctx).tags;
    const ops = importOps(events, "v1", second);
    expect(ops.delete).toEqual([first[1].id]);
    expect(ops.upsert.map((t) => t.start)).toEqual([20]);
    expect(ops.kept).toBe(1);
    expect(importOps(events, "v2", second).delete).toEqual([]);
    // Another file on the same video adds to it; the decided ones are still not proposed again.
    const named = instanceTags(file, rows, { ...ctx, file: "secondo.xml" }).tags;
    expect(named[0].ai_reason).toBe("Da Sportscode (secondo.xml): Tiro");
    const ops2 = importOps(events, "v1", named, "secondo.xml");
    expect(ops2.delete).toEqual([]);
    expect(ops2.upsert.length).toBe(1);
  });

  it("counts the clips that coincide with tags already confirmed", () => {
    const file: SportscodeFile = { file: "x.xml", skipped: 0, rows: [], instances: [
      { id: "1", start: 92, end: 103, code: "Tiro", note: "", labels: [] },
      { id: "2", start: 300, end: 311, code: "Tiro", note: "", labels: [] },
      { id: "3", start: 5, end: 30, code: "Costruzione bassa", note: "", labels: [] },
    ] };
    const tags = instanceTags(file, codeRows(file, book, {}, names), ctx).tags;
    expect(tags).toHaveLength(3);
    const mine = (t: TagEvent, patch: Partial<TagEvent> = {}): TagEvent => ({ ...t, id: `mine-${t.id}`, origin: "manual", status: "confirmed", ai_reason: "", ...patch } as TagEvent);
    // Tagged by hand with the same cuts, and one with other cuts, one on another video, one only proposed.
    const events = [mine(tags[0]), mine(tags[1], { start: tags[1].start + 2 }), mine(tags[2], { video_id: "v2" }), mine(tags[2], { status: "proposed" })];
    expect(coincidentTags(events, "v1", tags).map((t) => t.id)).toEqual([tags[0].id]);
    expect(coincidentTags([], "v1", tags)).toEqual([]);
    // Accepted from Sportscode before: importOps already keeps those out, they are not counted twice.
    const accepted = { ...tags[2], status: "confirmed" as const };
    expect(coincidentTags([accepted], "v1", tags)).toEqual([]);
    expect(importOps([accepted], "v1", tags).kept).toBe(1);
  });

  it("finds the offset from goals and shots", () => {
    const espn = [
      { t: 300, kind: "tiro_fuori" as const }, { t: 900, kind: "gol" as const }, { t: 1500, kind: "tiro_porta" as const }, { t: 2000, kind: "corner" as const },
    ];
    const marks = [
      { t: 180.5, kind: "tiro" as const }, { t: 781, kind: "gol" as const }, { t: 1379, kind: "tiro" as const }, { t: 50, kind: "tiro" as const },
    ];
    expect(findOffset(marks, espn)).toEqual({ offset: 119.5, matched: 3, total: 4 });
    expect(findOffset(marks.slice(0, 1), espn)).toBeNull();
    expect(findOffset(marks, espn, 60)).toBeNull();
    const file: SportscodeFile = { file: "", skipped: 0, rows: [], instances: [
      { id: "1", start: 92, end: 103, code: "Tiro", note: "", labels: [] },
      { id: "2", start: 200, end: 200, code: "Gol", note: "", labels: [] },
      { id: "3", start: 5, end: 30, code: "Costruzione bassa", note: "", labels: [] },
    ] };
    expect(shotMarks(file, codeRows(file, book, {}, names), book)).toEqual([{ t: 100, kind: "tiro" }, { t: 200, kind: "gol" }]);
  });
});

/** The analyst's real kind of file, anonymised: two rows (Possesso / NonPossesso), phases, players and outcomes as bare labels. */
function labelFile(): SportscodeFile {
  const xml = readFileSync(new URL("../../../engine/tests/fixtures/sportscode_labels.xml", import.meta.url), "utf8");
  const un = (x: string) => x.replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const instances: SportscodeInstance[] = [...xml.matchAll(/<instance>([\s\S]*?)<\/instance>/g)].map((m) => {
    const one = (tag: string) => un(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(m[1])?.[1] ?? "");
    return {
      id: one("ID"), start: Number(one("start")), end: Number(one("end")), code: one("code"), note: one("free_text"),
      labels: [...m[1].matchAll(/<label>\s*<text>(.*?)<\/text>\s*<\/label>/g)].map((l) => ({ group: "", text: un(l[1]) })),
    };
  });
  return { instances, rows: [{ code: "Possesso", color: "#3890e0" }, { code: "NonPossesso", color: "#fc2910" }], skipped: 0, file: "aurora.xml" };
}

describe("label-level Sportscode files", () => {
  const std = buildCodebook();
  const teams = { home: "Borgo", away: "Aurora" };
  const file = labelFile();
  const lctx: ImportContext = { videoId: "v1", offset: 0, duration: 5600, analysed: "away", book: std, players: [], names: teams, file: "aurora.xml" };
  const rows = () => labelRows(file, std, {}, teams, [], "away");
  const row = (list: LabelRow[], text: string) => list.find((r) => r.text === text)!;
  const at = (id: string) => file.instances.find((i) => i.id === id)!;
  const tagOf = (tags: TagEvent[], id: string) => tags.filter((t) => t.start === at(id).start && t.end === at(id).end);

  it("tells the shape of the file", () => {
    expect(file.instances).toHaveLength(75);
    expect(fileShape(file)).toBe("labels");
    // Our own export and the files where the codes are the phases stay code-level.
    expect(fileShape(readXml(toSportscodeXml(project, project.videos[0], tagged(), "home", book, players)))).toBe("codes");
    const plain: SportscodeFile = { file: "", skipped: 0, rows: [], instances: [
      { id: "1", start: 1, end: 9, code: "Possesso", note: "", labels: [] }, { id: "2", start: 11, end: 19, code: "Costruzione", note: "", labels: [{ group: "", text: "Rossi" }] },
    ] };
    expect(fileShape(plain)).toBe("codes");
    expect(labelKey("RimessaLaterale")).toBe("rimessa laterale");
    expect(labelKey("Transizione+")).not.toBe(labelKey("Transizione-"));
    expect(labelKey("D'amario")).toBe(labelKey("D’Amario"));
  });

  it("reads who has the ball from the row", () => {
    expect(sideRows(file, std, {}).map((s) => [s.xml, s.count, s.ball, s.fallback])).toEqual([
      ["Possesso", 47, "us", "fase_possesso"], ["NonPossesso", 28, "them", "fase_non_possesso"],
    ]);
    const swapped = sideRows(file, std, { sides: { possesso: { ball: "them", fallback: "" } } });
    expect(swapped[0]).toMatchObject({ ball: "them", fallback: "", source: "saved" });
  });

  it("classifies the labels: phases, players, outcomes, notes", () => {
    const list = rows();
    const kinds = (kind: string) => list.filter((r) => r.target.kind === kind).map((r) => r.text).sort();
    expect(kinds("phase")).toEqual([
      "AttaccoPorta", "Blocco Basso", "Blocco Medio", "Costruzione", "Costruzione alta", "DifesaReparto", "Pressione", "Prima Pressione", "Rifinitura",
      "RimessaLaterale", "Sviluppo", "Transizione+", "Transizione-",
    ]);
    expect(kinds("outcome")).toEqual(["GolFatto", "GolSubito", "Occ Aurora", "Occ Avversario", "RecuperoImmediato"]);
    expect(kinds("note")).toEqual(["Preventive DIF", "Seconde palle"]);
    expect(kinds("player")).toHaveLength(14);
    expect(kinds("player")).toEqual(expect.arrayContaining(["D'amario", "De Santis", "Belli"]));
    // Sure where the name is the code's own; a guess to confirm where the analyst's word is wider.
    expect(row(list, "Blocco Medio")).toMatchObject({ target: { kind: "phase", code: "blocco_medio" }, source: "auto", count: 3 });
    expect(row(list, "RimessaLaterale")).toMatchObject({ target: { code: "rimessa_laterale" }, source: "auto" });
    expect(row(list, "Costruzione alta")).toMatchObject({ target: { code: "sviluppo_medio" }, source: "auto", count: 12 });
    expect(row(list, "Costruzione")).toMatchObject({ target: { code: "costruzione_bassa" }, source: "auto" });
    expect(row(list, "Prima Pressione")).toMatchObject({ target: { code: "pressione_rinvio" }, source: "auto" });
    expect(row(list, "Pressione")).toMatchObject({ target: { code: "pressing_alto" }, source: "auto" });
    expect(row(list, "DifesaReparto")).toMatchObject({ target: { code: "blocco_medio" }, source: "auto" });
    // «Sviluppo» comes in without medio / alto, the transitions as the moment: the analyst adds the sub-phase if needed.
    expect(row(list, "Sviluppo")).toMatchObject({ target: { code: "sviluppo" }, source: "auto" });
    expect(row(list, "Rifinitura")).toMatchObject({ target: { code: "sviluppo_alto" }, source: "guess" });
    expect(row(list, "AttaccoPorta")).toMatchObject({ target: { code: "sviluppo_alto" }, source: "guess" });
    expect(row(list, "Transizione+")).toMatchObject({ target: { code: "transizione_pos" }, source: "auto" });
    expect(row(list, "Transizione-")).toMatchObject({ target: { code: "transizione_neg" }, source: "auto" });
    expect(row(list, "GolSubito").target).toEqual({ kind: "outcome", outcome: "gol", team: "them" });
    expect(row(list, "Occ Aurora").target).toEqual({ kind: "outcome", outcome: "tiro", team: "us" });
    expect(row(list, "Occ Avversario").target).toEqual({ kind: "outcome", outcome: "tiro", team: "them" });
    expect(row(list, "RecuperoImmediato").target).toEqual({ kind: "outcome", outcome: "persa", team: "them" });
    expect(row(list, "Belli").with.length).toBeGreaterThan(0);
    expect(row(list, "Transizione+").byCode).toEqual({ Possesso: 17, NonPossesso: 1 });
    expect(mergedPhases(list).map((m) => m.code).sort()).toEqual(["blocco_medio", "sviluppo_alto"]);
  });

  it("tells surnames from football words", () => {
    for (const name of ["Azzi", "Di Lauro", "D'effremo", "De Santis", "Müller"]) expect(looksLikeName(name), name).toBe(true);
    for (const text of ["GolFatto", "Preventive DIF", "Blocco Medio", "Seconde palle", "Occ Parma", "Transizione+", "uscita", "4-4-2"]) expect(looksLikeName(text), text).toBe(false);
  });

  it("matches players of the roster, apostrophes and capitals aside", () => {
    const roster: Player[] = [
      { id: "a1", team: "away", number: 8, name: "Luca D'Amario", role: "C", starter: true, position: 0 },
      { id: "a2", team: "away", number: 4, name: "DE SANTIS", role: "D", starter: true, position: 1 },
      { id: "h1", team: "home", number: 9, name: "Belli", role: "A", starter: true, position: 0 },
      { id: "a3", team: "away", number: 9, name: "Belli", role: "A", starter: true, position: 2 },
    ];
    const list = labelRows(file, std, {}, teams, roster, "away");
    expect(row(list, "D'amario")).toMatchObject({ target: { kind: "player" }, source: "auto", playerId: "a1" });
    expect(row(list, "De Santis").playerId).toBe("a2");
    expect(row(list, "Belli").playerId).toBe("a3");                    // same surname on both sides: the analysed team's
    expect(row(list, "Torvan")).toMatchObject({ target: { kind: "player" }, source: "guess" });
    const res = labelTags(file, sideRows(file, std, {}), list, labelOptions({}), { ...lctx, players: roster });
    const first = tagOf(res.tags, "6")[0];                               // Costruzione alta + Ghezzi + D'amario
    expect(first.players).toEqual(["a1"]);
    expect(first.note).toBe("Giocatori: Ghezzi");
    expect(res.playersFound.sort()).toEqual(["Belli", "D'amario", "De Santis"]);
    expect(res.playersMissing).toHaveLength(11);
    // The missing ones as roster entries (surname only), after the players already there.
    const add = playersToAdd(list, roster, "away");
    expect(add).toHaveLength(11);
    expect(add[0]).toMatchObject({ team: "away", number: null, position: 3 });
    const full = labelTags(file, sideRows(file, std, {}), list, labelOptions({}), { ...lctx, players: [...roster, ...add] });
    expect(full.playersMissing).toEqual([]);
    expect(tagOf(full.tags, "6")[0].players).toHaveLength(2);
    expect(tagOf(full.tags, "6")[0].note).toBe("");
  });

  it("makes one proposal per clip with the times of the file, the side from the row", () => {
    const res = labelTags(file, sideRows(file, std, {}), rows(), labelOptions({}), lctx);
    expect(res.tags).toHaveLength(75);
    expect(res).toMatchObject({ unmapped: 0, dropped: 0, noPhaseTagged: 0, noPhaseSkipped: 0, multi: 7, outcomes: 8, outcomesInNote: 0 });
    expect(res.tags.every((t) => t.origin === "import" && t.status === "proposed" && t.ai_reason!.startsWith(`${SC_REASON} (aurora.xml): `))).toBe(true);
    expect(res.tags.every((t) => file.instances.some((i) => i.start === t.start && i.end === t.end))).toBe(true);
    expect(res.byCode.reduce((n, c) => n + c.count, 0)).toBe(75);
    expect(res.byCode.map((c) => `${c.name} ${c.count}`)).toEqual([
      "Transizione positiva 16", "Transizione negativa 10", "Costruzione bassa 4", "Sviluppo 11", "Sviluppo medio 11", "Pressione sul rinvio 6",
      "Pressing alto 3", "Blocco medio 7", "Blocco basso 2", "Rimessa laterale a favore 5",
    ]);
    // Possesso: the analysed team (away) on the ball. NonPossesso: the opponent on the ball, read from our defense.
    expect(tagOf(res.tags, "1")[0]).toMatchObject({ kind: "moment", moment: "possesso", owner: "away", attack_phase: "sviluppo_medio", defense_phase: "" });
    expect(tagOf(res.tags, "2")[0]).toMatchObject({ moment: "possesso", owner: "home", defense_phase: "pressione_rinvio", attack_phase: "" });
    expect(tagOf(res.tags, "3")[0]).toMatchObject({ moment: "palla_inattiva", owner: "away", attack_phase: "rimessa_laterale" });
    expect(tagOf(res.tags, "12")[0]).toMatchObject({ moment: "transizione", owner: "home", defense_phase: "transizione_neg", attack_phase: "", note: "Seconde palle" });
    expect(tagOf(res.tags, "4")[0]).toMatchObject({ moment: "transizione", owner: "away", attack_phase: "transizione_pos", defense_phase: "" });
    expect(tagOf(res.tags, "1")[0].ai_reason).toBe("Da Sportscode (aurora.xml): Possesso › Costruzione alta");
    expect(tagOf(res.tags, "49")[0].note).toBe("da rivedere con la squadra\nGiocatori: Ghezzi");
    // The rows swapped by the analyst: the same clip is the opponent's build-up.
    const swapped = sideRows(file, std, {}).map((s) => ({ ...s, ball: s.ball === "us" ? "them" as const : "us" as const }));
    expect(tagOf(labelTags(file, swapped, rows(), labelOptions({}), lctx).tags, "1")[0]).toMatchObject({ owner: "home", attack_phase: "sviluppo_medio" });
  });

  it("takes the first phase label of the clip's side as the tag, the others in the note", () => {
    const list = rows();
    const map = new Map(list.map((r) => [r.key, r]));
    // 14: Costruzione alta + Transizione+ (both ours): the first. 35: DifesaReparto + Transizione+ on NonPossesso.
    expect(phasesOf(at("14"), map, "us", std).primary!.text).toBe("Costruzione alta");
    expect(phasesOf(at("35"), map, "them", std)).toMatchObject({ primary: { text: "DifesaReparto" }, all: [{ text: "DifesaReparto" }, { text: "Transizione+" }] });
    // A phase of the other side first: the one of the clip's side wins; with none of its side, the first.
    const mixed: SportscodeInstance = { id: "x", start: 1, end: 9, code: "NonPossesso", note: "", labels: [{ group: "", text: "Transizione+" }, { group: "", text: "Blocco Medio" }] };
    expect(phasesOf(mixed, map, "them", std).primary!.text).toBe("Blocco Medio");
    expect(phasesOf({ ...mixed, labels: mixed.labels.slice(0, 1) }, map, "them", std).primary!.text).toBe("Transizione+");
    const res = labelTags(file, sideRows(file, std, {}), list, labelOptions({}), lctx);
    expect(tagOf(res.tags, "14")[0]).toMatchObject({ attack_phase: "sviluppo_medio" });
    expect(tagOf(res.tags, "14")[0].note.split("\n")[0]).toBe("anche: Transizione+");
    // 19: Transizione-, RimessaLaterale, Transizione- again, RecuperoImmediato: one tag, the repeat counts once.
    const t19 = tagOf(res.tags, "19");
    expect(t19).toHaveLength(1);
    expect(t19[0]).toMatchObject({ defense_phase: "transizione_neg", owner: "home", labels: { esito_tr: "persa_subito" }, note: "anche: RimessaLaterale" });
    // One tag per phase, by choice: same times, no «anche».
    const each = labelTags(file, sideRows(file, std, {}), list, { multi: "each" }, lctx);
    expect(each.tags).toHaveLength(82);
    expect(tagOf(each.tags, "19").map((t) => t.defense_phase || t.attack_phase)).toEqual(["transizione_neg", "rimessa_laterale"]);
    expect(tagOf(each.tags, "19").every((t) => !t.note.includes("anche"))).toBe(true);
  });

  it("writes the outcome markers where the importance ranking reads them", () => {
    const res = labelTags(file, sideRows(file, std, {}), rows(), labelOptions({}), lctx);
    // patterns.ts reads labels.esito ?? esito_tr ?? esito_pi: "gol", "tiro", "persa_subito"…
    expect(tagOf(res.tags, "73")[0]).toMatchObject({ owner: "away", attack_phase: "transizione_pos", labels: { esito_tr: "gol" } });
    // "Gol" is a value of the outcome group: the descriptor says it, the note does not repeat it.
    expect(tagOf(res.tags, "73")[0].note).not.toContain("GolFatto");
    expect(std.groups.get("esito_tr")!.values.some((v) => v.id === "gol")).toBe(true);
    expect(tagOf(res.tags, "33")[0]).toMatchObject({ owner: "home", defense_phase: "transizione_neg", labels: { esito_tr: "gol" } });
    expect(tagOf(res.tags, "9")[0]).toMatchObject({ owner: "home", defense_phase: "blocco_medio", labels: { esito: "tiro" } });
    expect(tagOf(res.tags, "54")[0]).toMatchObject({ owner: "away", labels: { esito: "tiro" } });
    expect(tagOf(res.tags, "54")[0].note).toContain("Occ Aurora");
    // A marker of the team without the ball cannot be the clip's outcome: it stays in the note.
    const odd: SportscodeFile = { ...file, instances: [{ id: "1", start: 10, end: 30, code: "Possesso", note: "", labels: [{ group: "", text: "Sviluppo" }, { group: "", text: "GolSubito" }] }] };
    const out = labelTags(odd, sideRows(odd, std, {}), labelRows(odd, std, {}, teams, [], "away"), labelOptions({}), lctx);
    expect(out.tags[0]).toMatchObject({ labels: {}, note: "GolSubito" });
    expect(out).toMatchObject({ outcomes: 0, outcomesInNote: 1 });
  });

  it("clips without a phase label: the row's generic moment, or left out", () => {
    const bare: SportscodeFile = { ...file, instances: [
      ...file.instances.slice(0, 20),
      { id: "b1", start: 5000, end: 5020, code: "Possesso", note: "", labels: [{ group: "", text: "Belli" }] },
      { id: "b2", start: 5030, end: 5050, code: "NonPossesso", note: "", labels: [] },
    ] };
    const list = labelRows(bare, std, {}, teams, [], "away");
    const sides = sideRows(bare, std, {});
    const res = labelTags(bare, sides, list, labelOptions({}), lctx);
    expect(res).toMatchObject({ noPhaseTagged: 2, noPhaseSkipped: 0 });
    expect(res.tags).toHaveLength(22);
    expect(res.tags.find((t) => t.start === 5000)).toMatchObject({ owner: "away", attack_phase: "fase_possesso", note: "Senza fase in Sportscode\nGiocatori: Belli" });
    expect(res.tags.find((t) => t.start === 5030)).toMatchObject({ owner: "home", defense_phase: "fase_non_possesso" });
    const skipped = labelTags(bare, sides.map((s) => ({ ...s, fallback: "" })), list, labelOptions({}), lctx);
    expect(skipped).toMatchObject({ noPhaseTagged: 0, noPhaseSkipped: 2 });
    expect(skipped.tags).toHaveLength(20);
    // A phase label still to map holds its clips back, it is not "without phase".
    const pending = list.map((r) => (r.text === "Prima Pressione" ? { ...r, target: { kind: "phase" as const } } : r));
    expect(labelTags(bare, sides, pending, labelOptions({}), lctx)).toMatchObject({ unmapped: 2, noPhaseTagged: 2 });
  });

  it("saves the mapping for the next match and reads it back", () => {
    const list = rows().map((r) => (r.text === "Costruzione alta" ? { ...r, target: { kind: "phase" as const, code: "sviluppo_medio" } } : r.text === "Seconde palle" ? { ...r, target: { kind: "ignore" as const } } : r));
    const sides = sideRows(file, std, {});
    const saved = savedLabelMapping({ codes: { tiro: { code: "tiro", team: "us" } }, labels: { altra: { kind: "note" } } }, sides, list, { multi: "each" });
    expect(saved.codes).toEqual({ tiro: { code: "tiro", team: "us" } });
    expect(saved.labels!.altra).toEqual({ kind: "note" });
    expect(saved.labels!["costruzione alta"]).toEqual({ kind: "phase", code: "sviluppo_medio" });
    expect(saved.labels!["gol subito"]).toEqual({ kind: "outcome", outcome: "gol", team: "them" });
    expect(saved.labels!["d amario"]).toEqual({ kind: "player" });
    expect(saved.sides).toEqual({ possesso: { ball: "us", fallback: "fase_possesso" }, "non possesso": { ball: "them", fallback: "fase_non_possesso" } });
    expect(labelOptions(saved)).toEqual({ multi: "each" });
    // The values fit the settings route: flat objects of at most 4 strings.
    for (const v of Object.values(saved.labels!)) expect(Object.keys(v).length).toBeLessThanOrEqual(4);
    const again = labelRows(file, std, saved, teams, [], "away");
    expect(again.every((r) => r.source === "saved")).toBe(true);
    expect(row(again, "Costruzione alta").target.code).toBe("sviluppo_medio");
    expect(row(again, "Seconde palle").target.kind).toBe("ignore");
    expect(fileShape(file, saved)).toBe("labels");
    // The code-level mapping keeps what the label-level one saved.
    expect(savedMapping(saved, []).labels).toEqual(saved.labels);
    // A saved code that is gone from the code window is proposed again.
    const stale = labelRows(file, std, { labels: { sviluppo: { kind: "phase", code: "non_esiste" } } }, teams, [], "away");
    expect(row(stale, "Sviluppo")).toMatchObject({ target: { code: "sviluppo" }, source: "auto" });
  });

  it("generic transitions: read both ways, exported and read back, the same clip once refined", () => {
    const res = labelTags(file, sideRows(file, std, {}), rows(), labelOptions({}), lctx);
    const tp = tagOf(res.tags, "4")[0];
    const tn = tagOf(res.tags, "12")[0];
    expect(readEvent(tp, "away", std)).toMatchObject({ momento: "TP", name: "Transizione positiva" });
    expect(readEvent(tp, "home", std)).toMatchObject({ momento: "TN", name: "Loro transizione positiva" });
    expect(readEvent(tn, "away", std)).toMatchObject({ momento: "TN", name: "Transizione negativa" });
    expect(readEvent(tn, "home", std)).toMatchObject({ momento: "TP", name: "Loro transizione negativa" });
    // Our own XML export of the two, read back code-level: the same generic tags.
    const proj = { id: "p", home_name: teams.home, away_name: teams.away, videos: [{ id: "v1", part: "ALTRO", kickoff_offset: 0, fps: 25 }] } as unknown as Project;
    const confirmed = [tp, tn].map((t) => ({ ...t, status: "confirmed" as const }));
    const xml = toSportscodeXml(proj, proj.videos[0], confirmed, "away", std, []);
    expect(xml).toContain("TP · Transizione positiva");
    expect(xml).toContain("TN · Transizione negativa");
    const back = readXml(xml);
    expect(fileShape(back)).toBe("codes");
    const again = instanceTags(back, codeRows(back, std, {}, teams), { ...lctx, file: "x.xml" });
    const cut = (t: TagEvent) => [t.owner, t.attack_phase, t.defense_phase, t.start.toFixed(2), t.end.toFixed(2)];   // the export writes hundredths
    expect(again.tags.map(cut)).toEqual([tp, tn].map(cut));
    // A code written «Transizione+» / «Transizione-» in a code-level file is the generic transition too.
    expect(proposeTarget("Transizione+", std, teams)).toEqual({ code: "transizione_pos", team: "us" });
    expect(proposeTarget("Transizione-", std, teams)).toEqual({ code: "transizione_neg", team: "us" });
    // …and the two keep separate rows in the saved mapping.
    const signed: SportscodeFile = { file: "", skipped: 0, rows: [], instances: [
      { id: "1", start: 1, end: 9, code: "Transizione+", note: "", labels: [] }, { id: "2", start: 11, end: 19, code: "Transizione-", note: "", labels: [] },
    ] };
    const saved = savedMapping({}, codeRows(signed, std, {}, teams));
    expect(saved.codes).toEqual({ "transizione piu": { code: "transizione_pos", team: "us" }, "transizione meno": { code: "transizione_neg", team: "us" } });
    expect(codeRows(signed, std, saved, teams).map((r) => [r.target?.code, r.source])).toEqual([["transizione_pos", "saved"], ["transizione_neg", "saved"]]);
    // Accepted, and given its sub-phase by the analyst: the same file does not propose it again.
    const refined = [{ ...tp, status: "confirmed" as const, attack_phase: "contropiede" }, { ...tn, status: "confirmed" as const, defense_phase: "ripiegamento" }];
    expect(importOps(refined, "v1", res.tags, "aurora.xml").kept).toBe(2);
    expect(importOps([{ ...tp, status: "confirmed" as const, attack_phase: "costruzione_bassa" }], "v1", res.tags, "aurora.xml").kept).toBe(0);
  });

  it("generic development: «Sviluppo» proposed as generic, an earlier saved choice kept, exported and read back", () => {
    const res = labelTags(file, sideRows(file, std, {}), rows(), labelOptions({}), lctx);
    const dev = res.tags.filter((t) => t.attack_phase === "sviluppo");
    expect(dev).toHaveLength(11);
    expect(dev.every((t) => t.moment === "possesso" && t.defense_phase === "" && t.ai_reason!.endsWith("› Sviluppo"))).toBe(true);
    expect(readEvent(dev[0], dev[0].owner as "home" | "away", std)).toMatchObject({ momento: "FP", name: "Sviluppo" });
    // Saved before with the first default (Sviluppo → sviluppo medio): it stays saved, the analyst can switch it.
    const before = labelRows(file, std, { labels: { sviluppo: { kind: "phase", code: "sviluppo_medio" } } }, teams, [], "away");
    expect(row(before, "Sviluppo")).toMatchObject({ target: { code: "sviluppo_medio" }, source: "saved" });
    const switched = before.map((r) => (r.text === "Sviluppo" ? { ...r, target: { kind: "phase" as const, code: "sviluppo" }, source: "chosen" as const } : r));
    expect(savedLabelMapping({}, sideRows(file, std, {}), switched, labelOptions({})).labels!.sviluppo).toEqual({ kind: "phase", code: "sviluppo" });
    // Our XML export, read back code-level: the same generic tag; the code name «Sviluppo» is the generic one.
    const proj = { id: "p", home_name: teams.home, away_name: teams.away, videos: [{ id: "v1", part: "ALTRO", kickoff_offset: 0, fps: 25 }] } as unknown as Project;
    const xml = toSportscodeXml(proj, proj.videos[0], [{ ...dev[0], status: "confirmed" as const }], "away", std, []);
    expect(xml).toContain("FP · Sviluppo<");
    const back = readXml(xml);
    const again = instanceTags(back, codeRows(back, std, {}, teams), { ...lctx, file: "x.xml" });
    const cut = (t: TagEvent) => [t.owner, t.moment, t.attack_phase, t.defense_phase, t.start.toFixed(2), t.end.toFixed(2)];
    expect(again.tags.map(cut)).toEqual([cut(dev[0])]);
    expect(proposeTarget("Sviluppo", std, teams)).toEqual({ code: "sviluppo", team: "us" });
    // Accepted, and given medio / alto by the analyst: the same file does not propose it again.
    expect(importOps([{ ...dev[0], status: "confirmed" as const, attack_phase: "sviluppo_alto" }], "v1", res.tags, "aurora.xml").kept).toBe(1);
  });

  it("a second import of the same file changes nothing that was decided", () => {
    const run = () => labelTags(file, sideRows(file, std, {}), rows(), labelOptions({}), lctx).tags;
    const first = run();
    let events = applyOps([], importOps([], "v1", first, "aurora.xml"));
    expect(events).toHaveLength(75);
    // Untouched proposals are replaced one for one.
    const second = importOps(events, "v1", run(), "aurora.xml");
    expect(second).toMatchObject({ kept: 0, replaced: 75 });
    expect(second.upsert).toHaveLength(75);
    // 30 accepted, 5 rejected: only the other 40 come back.
    events = events.map((e, i) => (i < 30 ? { ...e, status: "confirmed" as const } : i < 35 ? { ...e, status: "rejected" as const } : e));
    const third = importOps(events, "v1", run(), "aurora.xml");
    expect(third).toMatchObject({ kept: 35, replaced: 40 });
    expect(applyOps(events, third)).toHaveLength(75);
    // Tags confirmed by hand with the same code, team and cuts are reported as doubles.
    const byHand = first.slice(0, 3).map((t) => ({ ...t, id: `m${t.id}`, origin: "manual" as const, status: "confirmed" as const, ai_reason: "" }));
    expect(coincidentTags(byHand, "v1", run())).toHaveLength(3);
  });
});
