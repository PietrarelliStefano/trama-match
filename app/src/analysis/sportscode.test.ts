import { describe, expect, it } from "vitest";
import type { Player, Project, SportscodeFile, SportscodeInstance, TagEvent } from "../api/types";
import { buildCodebook, type EventCode, type MomentCode } from "./codebook";
import { toSportscodeXml } from "./exporters";
import {
  actorOf, codeRows, coincidentTags, findOffset, importOps, instanceTag, instanceTags, normalize, proposeTarget, savedMapping, SC_REASON, shotMarks,
  type ImportContext,
} from "./sportscode";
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
