import { describe, expect, it } from "vitest";
import type { Video } from "../../api/types";
import { isReady, matchSource, prepareItems, primaryItem, summaryParts, type PrepareExtras } from "./prepareList";

const video = (id: string, patch: Partial<Video> = {}) => ({
  id, part: "1T" as Video["part"], ready: true, missing: false, proxy_status: "none" as Video["proxy_status"], proxy_progress: 0,
  kickoff_offset: 2.5 as number | null, second_half: null as number | null, fps: 25, ...patch,
});
const project = (videos: ReturnType<typeof video>[], patch = {}) => ({
  espn_event: "", fotmob_event: "", home_logo: "", away_logo: "", home_name: "Frosinone", away_name: "Sassuolo", videos, ...patch,
});
const none: PrepareExtras = { imports: [], trama: null };
const full = { home: 25, away: 23 };
const byId = (items: ReturnType<typeof prepareItems>) => Object.fromEntries(items.map((i) => [i.id, i]));

describe("lista di preparazione (A2)", () => {
  it("le voci sono sempre sei, in ordine; bloccano solo video e calcio d'inizio", () => {
    const items = prepareItems(project([]), null, none);
    expect(items.map((i) => i.id)).toEqual(["video", "kickoff", "match", "look", "rules", "extra"]);
    expect(items.filter((i) => i.blocking).map((i) => i.id)).toEqual(["video", "kickoff"]);
  });

  it("senza video: una sola azione principale, «Aggiungi video»", () => {
    const items = prepareItems(project([]), null, none);
    expect(isReady(items)).toBe(false);
    expect(primaryItem(items)?.action).toMatchObject({ kind: "add-video", label: "Aggiungi video" });
  });

  it("gara importata con il video da ritrovare: «Trova il file…» viene prima di tutto", () => {
    const items = prepareItems(project([video("a", { missing: true, ready: false, kickoff_offset: null })]), null, none);
    expect(byId(items).video).toMatchObject({ state: "todo", line: "1 video da ritrovare" });
    expect(primaryItem(items)?.action).toMatchObject({ kind: "find-video", label: "Trova il file…", videoId: "a" });
    expect(byId(items).kickoff.line).toContain("prima ritrova il video");
  });

  it("video in preparazione: in corso, il calcio d'inizio aspetta", () => {
    const items = prepareItems(project([video("a", { ready: false, proxy_status: "running", proxy_progress: 0.4, kickoff_offset: null })]), null, none);
    expect(byId(items).video).toMatchObject({ state: "running", line: "In preparazione 40%" });
    expect(byId(items).kickoff.action).toBeUndefined();
    expect(byId(items).kickoff.line).toContain("ancora in preparazione");
  });

  it("calcio d'inizio: «Imposta qui» sul video aperto, «Apri il video» su un altro; il 2° tempo della partita intera blocca", () => {
    const two = [video("a"), video("b", { part: "2T", kickoff_offset: null })];
    expect(byId(prepareItems(project(two), null, none, "b")).kickoff).toMatchObject({ line: "Manca nel video 2° tempo", action: { kind: "set-kickoff", videoId: "b", field: "kickoff_offset" } });
    expect(byId(prepareItems(project(two), null, none, "a")).kickoff.action).toMatchObject({ kind: "open-video", videoId: "b" });
    const whole = [video("w", { part: "ALTRO" })];
    const items = prepareItems(project(whole), null, none, "w");
    expect(byId(items).kickoff).toMatchObject({ state: "todo", line: "Manca l'inizio del 2° tempo", action: { field: "second_half" } });
    expect(isReady(items)).toBe(false);
    expect(isReady(prepareItems(project([video("w", { part: "ALTRO", second_half: 2900 })]), null, none))).toBe(true);
  });

  it("le rose vuote sono un avviso e non bloccano «Pronta»", () => {
    const items = prepareItems(project([video("a")]), { home: 0, away: 0 }, none);
    expect(byId(items).match).toMatchObject({ state: "warn", line: "Nessuna fonte · rose vuote", action: { kind: "find-match" } });
    expect(isReady(items)).toBe(true);
    expect(primaryItem(items)).toBeNull();
    expect(summaryParts(project([video("a")]), { home: 0, away: 0 }, none).warn).not.toBe("");
  });

  it("la fonte della partita: ESPN, FotMob, dati esterni, nessuna", () => {
    expect(matchSource({ espn_event: "123", fotmob_event: "9" }, full, none)).toBe("ESPN");
    expect(matchSource({ espn_event: "", fotmob_event: "9" }, full, none)).toBe("FotMob (posti)");
    expect(matchSource({ espn_event: "", fotmob_event: "none" }, full, none)).toBe("Nessuna fonte");
    expect(matchSource({ espn_event: "", fotmob_event: "" }, full, { imports: ["Metrica"] })).toBe("Dati esterni");
    expect(matchSource({ espn_event: "", fotmob_event: "" }, { home: 0, away: 0 }, { imports: ["Metrica"] })).toBe("Nessuna fonte");
    expect(byId(prepareItems(project([video("a")], { espn_event: "1" }), full, none)).match).toMatchObject({ state: "done", line: "ESPN · rose 25 + 23" });
  });

  it("loghi e colori e i facoltativi informano soltanto", () => {
    const items = byId(prepareItems(project([video("a")], { home_logo: "a.png", away_logo: "b.png" }), full, { imports: ["Metrica"], trama: true }));
    expect(items.look).toMatchObject({ state: "info", blocking: false, line: "Loghi da ESPN e colori delle maglie" });
    expect(items.extra).toMatchObject({ state: "info", line: "Dati esterni: Metrica · Trama collegata" });
  });

  it("gara pronta: il riepilogo dice video, calcio d'inizio, rose e fonte", () => {
    const p = project([video("a"), video("b", { part: "2T", kickoff_offset: 1 })], { espn_event: "1" });
    expect(isReady(prepareItems(p, full, none))).toBe(true);
    expect(summaryParts(p, full, none)).toEqual({ text: "2 video · calcio d'inizio 00:02.12 · rose 25 + 23 · ESPN", warn: "" });
  });

  it("«Regole dell'AI» dice il profilo della gara e non blocca (A4)", () => {
    const item = byId(prepareItems(project([]), null, { ...none, rules: "Femminile · 2 valori di questa gara" })).rules;
    expect(item).toMatchObject({ title: "Regole dell'AI", state: "info", blocking: false, tab: "regole", line: "Profilo: Femminile · 2 valori di questa gara" });
    expect(byId(prepareItems(project([]), null, none)).rules.line).toBe("Profilo: …");
  });
});
