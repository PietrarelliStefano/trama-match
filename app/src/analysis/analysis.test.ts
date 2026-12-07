import { describe, expect, it } from "vitest";
import type { TagEvent, Video } from "../api/types";
import { buildCodebook, keyConflicts, type EventCode, type MomentCode } from "./codebook";
import { autoOutcome, matchMinute, numbersState, possessionNumbers, scoreState, situationAt, startTime, periodStart, placeMatchEvents, teamMatchEvents } from "./derive";
import { cellToZone, readEvent, valueName, zoneName, zoneToCell } from "./perspective";
import {
  applyOps, clearOverlaps, invertOps, keyForCode, openMoment, pressEvent, pressMoment, resize, toggleLabel, type TagContext,
} from "./tagging";

// These tests follow the continuous chain: every moment closes the previous one.
const continuous = Object.fromEntries(buildCodebook().moments.map((m) => [m.id, { oneTouch: false }]));
const book = buildCodebook({ codes: continuous });
const code = (id: string) => book.byId.get(id) as MomentCode;
const evc = (id: string) => book.byId.get(id) as EventCode;

/** Simulates an analyst pressing buttons at given times (analysing home). */
function session(steps: [number, string, boolean?][], team: "home" | "away" = "home") {
  let events: TagEvent[] = [];
  for (const [t, id, shift] of steps) {
    const c = book.byId.get(id)!;
    const ctx: TagContext = { videoId: "v1", events, t, duration: 2700, team };
    const res = c.kind === "moment" ? pressMoment(ctx, c, shift) : pressEvent(ctx, c as EventCode, shift);
    events = applyOps(events, res.ops);
  }
  return events;
}

const moments = (events: TagEvent[]) => events.filter((e) => e.kind === "moment");

describe("tagging moments", () => {
  it("segments the match continuously and exclusively", () => {
    const events = session([
      [10, "costruzione_bassa"],
      [18, "sviluppo_medio"],
      [25, "riaggressione"],
      [29, "blocco_medio"],
    ]);
    const ms = moments(events);
    expect(ms.map((e) => [e.start, e.end])).toEqual([[10, 18], [18, 25], [25, 29], [29, 29]]);
    expect(openMoment(events)?.defense_phase).toBe("blocco_medio");
  });

  it("stores moments in neutral form", () => {
    const [fp, tn, fnp] = moments(session([[0, "sviluppo_alto"], [5, "riaggressione"], [9, "blocco_basso"], [12, "gioco_fermo"]]));
    expect([fp.owner, fp.attack_phase, fp.defense_phase]).toEqual(["home", "sviluppo_alto", ""]);
    expect([tn.moment, tn.owner, tn.defense_phase]).toEqual(["transizione", "away", "riaggressione"]);
    expect([fnp.owner, fnp.defense_phase]).toEqual(["away", "blocco_basso"]);
  });

  it("set pieces use shift for the opponent", () => {
    const [ours, theirs] = moments(session([[0, "corner"], [10, "corner", true], [20, "gioco_fermo"]]));
    expect(ours.owner).toBe("home");
    expect(theirs.owner).toBe("away");
    expect(theirs.attack_phase).toBe("corner");
  });

  it("pressing the open moment again closes it", () => {
    const events = session([[10, "pressing_alto"], [16, "pressing_alto"]]);
    expect(moments(events)).toHaveLength(1);
    expect(moments(events)[0].end).toBe(16);
    expect(openMoment(events)).toBeNull();
  });

  it("drops moments shorter than the minimum", () => {
    const events = session([[10, "costruzione_bassa"], [10.1, "sviluppo_medio"]]);
    expect(moments(events)).toHaveLength(1);
    expect(moments(events)[0].attack_phase).toBe("sviluppo_medio");
  });

  it("re-tagging over a tagged stretch replaces it", () => {
    let events = session([[0, "costruzione_bassa"], [20, "sviluppo_medio"], [40, "gioco_fermo"], [45, "gioco_fermo"]]);
    // Rewind to 10s and tag a transition until 15s.
    const ctx = (t: number): TagContext => ({ videoId: "v1", events, t, duration: 2700, team: "home" });
    events = applyOps(events, pressMoment(ctx(10), code("contropiede")).ops);
    events = applyOps(events, pressMoment(ctx(15), code("contropiede")).ops);
    const ms = moments(events).map((e) => [e.attack_phase || e.moment, e.start, e.end]);
    expect(ms).toEqual([
      ["costruzione_bassa", 0, 10],
      ["contropiede", 10, 15],
      ["costruzione_bassa", 15, 20],
      ["sviluppo_medio", 20, 40],
      ["gioco_fermo", 40, 45],
    ]);
  });

  it("resizing a moment pushes its neighbour", () => {
    let events = session([[0, "costruzione_bassa"], [10, "sviluppo_medio"], [20, "gioco_fermo"], [21, "gioco_fermo"]]);
    const first = moments(events)[0];
    events = applyOps(events, resize({ videoId: "v1", events, t: 0, duration: 2700, team: "home" }, first, "end", 14));
    expect(moments(events).map((e) => [e.start, e.end])).toEqual([[0, 14], [14, 20], [20, 21]]);
  });

  it("clearOverlaps splits a moment that contains the new one", () => {
    const base = session([[0, "blocco_medio"], [30, "gioco_fermo"], [31, "gioco_fermo"]]);
    const inner = { ...moments(base)[0], id: "x", start: 10, end: 12 };
    const ops = clearOverlaps(base, inner);
    const after = applyOps(base, ops);
    expect(after.filter((e) => e.defense_phase === "blocco_medio").map((e) => [e.start, e.end])).toEqual([[0, 10], [12, 30]]);
  });
});

describe("one-touch moments", () => {
  const touchBook = buildCodebook();
  const press = (events: TagEvent[], t: number, id: string) =>
    applyOps(events, pressMoment({ videoId: "v1", events, t, duration: 2700, team: "home" }, touchBook.byId.get(id) as MomentCode).ops);

  it("tags a fixed clip around the press and closes the open moment at its start", () => {
    expect(code("contropiede").oneTouch).toBe(false); // the test book is continuous
    expect(touchBook.byId.get("contropiede")).toMatchObject({ oneTouch: true, lead: 2, lag: 8 });
    let events = press([], 0, "costruzione_bassa");
    events = press(events, 30, "contropiede");
    expect(moments(events).map((e) => [e.attack_phase, e.start, e.end])).toEqual([
      ["costruzione_bassa", 0, 28],
      ["contropiede", 28, 38],
    ]);
    expect(openMoment(events)).toBeNull();
  });

  it("cuts into a tagged stretch and stays within the video", () => {
    let events = press([], 0, "costruzione_bassa");
    events = press(events, 20, "gioco_fermo");
    events = press(events, 21, "gioco_fermo");
    events = press(events, 10, "contropiede");
    expect(moments(events).map((e) => [e.attack_phase || e.moment, e.start, e.end])).toEqual([
      ["costruzione_bassa", 0, 8],
      ["contropiede", 8, 18],
      ["costruzione_bassa", 18, 20],
      ["gioco_fermo", 20, 21],
    ]);
    const end = press([], 2699, "contropiede");
    expect(moments(end).map((e) => [e.start, e.end])).toEqual([[2697, 2700]]);
  });
});

describe("tagging events", () => {
  it("uses lead and lag, and shift for the opponent", () => {
    const events = session([[100, "tiro"], [200, "tiro", true]]);
    expect(events.map((e) => [e.owner, e.start, e.end, e.at])).toEqual([["home", 92, 103, 100], ["away", 192, 203, 200]]);
  });
  it("clamps to the start of the video", () => {
    const [ev] = session([[2, "gol"]]);
    expect(ev.start).toBe(0);
  });
});

describe("undo", () => {
  it("inverts any step", () => {
    const before = session([[0, "costruzione_bassa"], [10, "sviluppo_medio"]]);
    const ctx: TagContext = { videoId: "v1", events: before, t: 5, duration: 2700, team: "home" };
    const { ops } = pressMoment(ctx, code("contropiede"));
    const after = applyOps(before, ops);
    const restored = applyOps(after, invertOps(before, ops));
    expect(restored).toEqual(before);
  });
});

describe("labels", () => {
  it("toggles exclusive and multi values", () => {
    const [ev] = session([[0, "tiro"]]);
    let x = toggleLabel(ev, "tiro_esito", "fuori", true);
    x = toggleLabel(x, "tiro_esito", "in_porta", true);
    expect(x.labels.tiro_esito).toBe("in_porta");
    x = toggleLabel(x, "tiro_esito", "in_porta", true);
    expect(x.labels.tiro_esito).toBeUndefined();
    x = toggleLabel(x, "flag", "chiave", false);
    x = toggleLabel(x, "flag", "staff", false);
    expect(x.labels.flag).toEqual(["chiave", "staff"]);
  });
});

describe("double perspective", () => {
  const events = session([[0, "costruzione_bassa"], [10, "blocco_medio"], [20, "contropiede"], [25, "riaggressione"], [30, "gioco_fermo"]]);
  const tiro = session([[5, "tiro", true]])[0];

  it("reads the same facts from either team", () => {
    const names = (team: "home" | "away") => moments(events).map((e) => `${readEvent(e, team, book).momento} ${readEvent(e, team, book).name}`);
    expect(names("home")).toEqual([
      "FP Costruzione bassa", "FNP Blocco medio", "TP Contropiede", "TN Riaggressione", "GF Gioco fermo",
    ]);
    expect(names("away")).toEqual([
      "FNP Loro costruzione bassa", "FP Contro blocco medio", "TN Contropiede subito", "TP Riaggressione subita", "GF Gioco fermo",
    ]);
    expect(readEvent(tiro, "home", book).name).toBe("Tiro subito");
    expect(readEvent(tiro, "away", book).name).toBe("Tiro");
  });

  it("an analysed team's own slot wins when both are tagged", () => {
    const both = { ...moments(events)[0], defense_phase: "pressing_alto" };
    expect(readEvent(both, "home", book).name).toBe("Costruzione bassa");
    expect(readEvent(both, "away", book).name).toBe("Pressing alto");
  });

  it("mirrors descriptor values", () => {
    const fp = moments(events)[0];
    const esito = book.groups.get("esito")!;
    expect(valueName(esito, "palla_persa", fp, "home")).toBe("Palla persa");
    expect(valueName(esito, "palla_persa", fp, "away")).toBe("Recupero palla");
    const lato = book.groups.get("lato")!;
    expect(valueName(lato, "sx", fp, "away")).toBe("Destra");
  });

  it("mirrors zones", () => {
    const fp = moments(events)[0]; // owner home
    const zone = cellToZone({ col: 3, row: 1 }, fp.owner, "home");
    expect(zone).toBe("3-1");
    expect(zoneName(zone, fp.owner, "home")).toBe("Terzo offensivo · Fascia sinistra");
    // Seen by the away team, home's attacking third on their left is our defensive third on the right.
    expect(zoneToCell(zone, fp.owner, "away")).toEqual({ col: 1, row: 5 });
    expect(zoneName(zone, fp.owner, "away")).toBe("Terzo difensivo · Fascia destra");
    // Tagged from the away side, stored in home's frame.
    expect(cellToZone({ col: 1, row: 5 }, "home", "away")).toBe("3-1");
  });
});

describe("derived values", () => {
  it("places match events from an outside source on the videos by the kickoff marks", () => {
    const whole = [{ id: "v", part: "ALTRO" as const, kickoff_offset: 3, second_half: 2950 }];
    expect(periodStart(whole, 2)).toEqual({ videoId: "v", t: 2950 });
    expect(periodStart([{ ...whole[0], second_half: null }], 2)).toBeNull();
    const split = [{ id: "a", part: "1T" as const, kickoff_offset: 5, second_half: null }, { id: "b", part: "2T" as const, kickoff_offset: 12, second_half: null }];
    const goal = { source: "key" as const, kind: "gol" as const, period: 2, seconds: 680, minute: "57'", side: "home" as const, text: "", players: [] };
    expect(placeMatchEvents([goal], split)).toMatchObject([{ videoId: "b", t: 692 }]);
    expect(placeMatchEvents([goal], whole)[0].t).toBe(3630);
  });

  it("keeps only the goals, cards and substitutions of the analysed team", () => {
    const base = { source: "key" as const, period: 1, seconds: 60, minute: "2'", text: "", players: [] };
    const events = [
      { ...base, kind: "gol" as const, side: "home" as const },
      { ...base, kind: "gol" as const, side: "away" as const },
      { ...base, kind: "cambio" as const, side: "home" as const },
      { ...base, kind: "cambio" as const, side: "away" as const },
      { ...base, kind: "giallo" as const, side: "home" as const },
      { ...base, kind: "rosso" as const, side: "away" as const },
      { ...base, kind: "tiro_porta" as const, side: "home" as const },
      { ...base, kind: "gol" as const, side: "" as const },
    ];
    expect(teamMatchEvents(events, "home").map((e) => [e.kind, e.side])).toEqual([["gol", "home"], ["cambio", "home"], ["giallo", "home"]]);
    expect(teamMatchEvents(events, "away").map((e) => [e.kind, e.side])).toEqual([["gol", "away"], ["cambio", "away"], ["rosso", "away"]]);
  });

  it("counts the minute of a whole match in one video", () => {
    const whole = { part: "ALTRO" as const, kickoff_offset: 3, second_half: 2950 };
    expect(matchMinute(whole, 2243)).toBe("38'");
    expect(matchMinute(whole, 2900)).toBe("45+4'");
    expect(matchMinute(whole, 2955)).toBe("46'");
    expect(matchMinute({ ...whole, second_half: null }, 2243)).toBe("38'");
  });

  it("resumes after the last tag, else at kickoff", () => {
    const video = { id: "v1", kickoff_offset: 42 };
    expect(startTime(video, [])).toBe(42);
    expect(startTime({ id: "v1", kickoff_offset: null }, [])).toBe(0);
    expect(startTime(video, session([[60, "costruzione_bassa"], [75, "sviluppo_medio"]]))).toBe(75);
    expect(startTime({ id: "v2", kickoff_offset: 5 }, session([[60, "costruzione_bassa"]]))).toBe(5);
  });


  it("numbers possessions by change of owner", () => {
    const events = session([
      [0, "rinvio"], [5, "costruzione_bassa"], [12, "riaggressione"], [15, "blocco_medio"], [30, "gioco_fermo"],
      [35, "corner", true], [40, "contropiede"], [50, "gioco_fermo"], [51, "gioco_fermo"],
    ]);
    const nums = possessionNumbers(events);
    const seq = moments(events).filter((e) => e.moment !== "gioco_fermo").map((e) => nums.get(e.id));
    expect(seq).toEqual([1, 1, 2, 2, 2, 3]);
  });

  it("computes outcomes", () => {
    const events = session([
      [0, "costruzione_bassa"], [8, "sviluppo_medio"], [15, "costruzione_bassa"], [20, "riaggressione"],
      [24, "blocco_medio"], [40, "contropiede"], [44, "tiro"], [50, "gioco_fermo"], [55, "corner"], [60, "gioco_fermo"], [61, "gioco_fermo"],
    ]);
    const out = moments(events).map((e) => [e.attack_phase || e.defense_phase || e.moment, autoOutcome(events, e)]);
    expect(out).toEqual([
      ["costruzione_bassa", null], // advances
      ["sviluppo_medio", "ricomincia"],
      ["costruzione_bassa", "palla_persa"],
      ["riaggressione", "consolidato"], // they consolidate
      ["blocco_medio", "palla_persa"], // their possession lost = our recovery
      ["contropiede", "tiro"],
      ["gioco_fermo", null],
      ["corner", null],
      ["gioco_fermo", null],
    ]);
  });

  it("a generic development goes back only when it surely did", () => {
    const events = session([[0, "sviluppo"], [8, "costruzione_bassa"], [12, "sviluppo_alto"], [20, "sviluppo"], [28, "sviluppo_medio"], [35, "gioco_fermo"]]);
    const out = moments(events).map((e) => [e.attack_phase || e.moment, autoOutcome(events, e)]);
    expect(out.slice(0, 4)).toEqual([
      ["sviluppo", "ricomincia"], // medio or alto, back to the build-up either way
      ["costruzione_bassa", null],
      ["sviluppo_alto", null], // the generic one after it may be alto as well
      ["sviluppo", null], // medio after it may be the same zone
    ]);
  });

  it("formats minutes of play", () => {
    expect(matchMinute({ part: "1T", kickoff_offset: 30 }, 30)).toBe("1'");
    expect(matchMinute({ part: "1T", kickoff_offset: 30 }, 30 + 12 * 60 + 5)).toBe("13'");
    expect(matchMinute({ part: "2T", kickoff_offset: 0 }, 46 * 60 + 1)).toBe("90+2'");
    expect(matchMinute({ part: "1T", kickoff_offset: null }, 100)).toBeNull();
    expect(matchMinute({ part: "1T", kickoff_offset: 30 }, 10)).toBeNull();
  });

  it("tracks score and red cards across parts", () => {
    const videos = [{ id: "v1" }, { id: "v2" }] as Video[];
    const goal = (id: string, video: string, owner: "home" | "away", at: number): TagEvent => ({
      ...session([[at, "gol"]])[0], id, video_id: video, owner,
    });
    const red: TagEvent = { ...session([[0, "cartellino"]])[0], id: "r", video_id: "v1", owner: "away", at: 300, labels: { cartellino_colore: "rosso" } };
    const events = [goal("g1", "v1", "home", 100), goal("g2", "v2", "away", 50), red];
    expect(situationAt(events, videos, "v1", 200)).toEqual({ home: 1, away: 0, redHome: 0, redAway: 0 });
    const s = situationAt(events, videos, "v2", 60);
    expect(s).toEqual({ home: 1, away: 1, redHome: 0, redAway: 1 });
    expect(scoreState(s, "home")).toBe("In parità");
    expect(numbersState(s, "home")).toBe("Superiorità numerica (+1)");
    expect(numbersState(s, "away")).toBe("Inferiorità numerica (−1)");
  });
});

describe("codebook", () => {
  it("has no key conflicts by default", () => {
    expect([...keyConflicts(book).keys()]).toEqual([]);
  });
  it("applies user overrides and custom events", () => {
    const custom = buildCodebook({
      codes: { tiro: { name: "Conclusione" }, cross: { key: "J" } },
      customEvents: [{ kind: "event", id: "c_duello", key: "N", name: "Duello", nameOpp: "Duello avv.", lead: 3, lag: 2, color: "#fff", groups: [] }],
    });
    expect(evc("tiro").name).toBe("Tiro");
    expect(custom.byId.get("tiro")!.name).toBe("Conclusione");
    expect(keyForCode(custom, "N", false)?.code.id).toBe("c_duello");
    expect([...keyConflicts(custom).keys()]).toEqual(["J"]);
  });
  it("maps keys", () => {
    // Only the four moments have a key; sub-phases are chosen in the clip.
    expect(keyForCode(book, "Q", false)?.code.id).toBe("fase_possesso");
    expect(keyForCode(book, "A", false)?.code.id).toBe("fase_non_possesso");
    expect(keyForCode(book, "Z", false)?.code.id).toBe("transizione_pos");
    expect(keyForCode(book, "X", false)?.code.id).toBe("transizione_neg");
    expect(keyForCode(book, "Q", true)).toBeNull();
    expect(keyForCode(book, "W", false)).toBeNull();
    expect(keyForCode(book, "Y", true)).toEqual({ code: book.byId.get("corner"), shift: true });
    expect(keyForCode(book, "1", true)?.code.id).toBe("tiro");
    expect(keyForCode(book, "M", false)?.code.id).toBe("segnaposto");
  });
});
