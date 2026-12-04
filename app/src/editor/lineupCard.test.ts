import { describe, expect, it } from "vitest";
import type { Player, TagEvent } from "../api/types";
import { BANNER_SAFE_BOTTOM, drawCard, lineupHit, lineupPitch, lineupPlace, lineupPoint, lineupShape, shapeOfFormat, type LineupShape } from "./graphics";
import {
  addToBench, editPlayer, emptyLineup, fitName, lineupFromRoster, lineupLabel, movePlayer, normalizeLineup, removeFromBench, setFormation, swapPlayers, toBench, toEleven,
  type LineupCard,
} from "./lineupCard";
import { addItems, applyTheme, bannerInfos, clipFromEvent, emptyDoc, itemLength, layout, newLineupCard, normalizeDoc, setLineup, updateItem, type CardItem } from "./model";
import { buildRequest } from "./plan";
import { lookFrom, luminance } from "./theme";
import { field } from "../../../vendor/trama/tokens";

const player = (n: number, name: string, role: string, pos: string, starter = true, team: "home" | "away" = "home"): Player => ({
  id: `${team}${n}`, team, number: n, name, role, starter, position: n, pos,
});

/** A 4-2-3-1 as ESPN writes it, a bench of three, and one opponent. */
const roster: Player[] = [
  player(94, "Ivan Provedel", "P", "G"),
  player(77, "Adam Marusic", "D", "RB"),
  player(34, "Mario Gila", "D", "CD-R"),
  player(13, "Alessio Romagnoli", "D", "CD-L"),
  player(30, "Nuno Tavares", "D", "LB"),
  player(8, "Matteo Guendouzi", "C", "RM"),
  player(6, "Nicolo Rovella", "C", "LM"),
  player(18, "Gustav Isaksen", "A", "AM-R"),
  player(19, "Boulaye Dia", "A", "AM"),
  player(10, "Mattia Zaccagni", "A", "AM-L"),
  player(11, "Taty Castellanos", "A", "F"),
  player(35, "Christos Mandas", "P", "", false),
  player(26, "Toma Basic", "C", "", false),
  player(29, "Manuel Lazzari", "D", "", false),
  player(1, "Avversario Uno", "P", "G", true, "away"),
];

const made = (): LineupCard => lineupFromRoster({ side: "home", team: "Lazio", players: roster, formation: "4-2-3-1" });
const named = (c: LineupCard, name: string) => [...c.starters, ...c.bench].find((p) => p.name === name)!;
const spot = (c: LineupCard, name: string) => c.starters.find((p) => p.name === name)!;

const tag = (id: string, start: number, end: number): TagEvent => ({
  id, video_id: "v1", kind: "event", moment: "", owner: "home", attack_phase: "", defense_phase: "", code: "tiro",
  at: start + 1, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
});

describe("line-up card from the roster", () => {
  it("takes the starters with numbers and surnames, the others on the bench", () => {
    const c = made();
    expect(c).toMatchObject({ side: "home", team: "Lazio", label: "Formazione", formation: "4-2-3-1", coach: "", showBench: true });
    expect(c.starters).toHaveLength(11);
    expect(c.starters.map((p) => p.name)).toContain("Castellanos");
    expect(named(c, "Provedel").number).toBe(94);
    expect(c.bench.map((p) => [p.number, p.name])).toEqual([[26, "Basic"], [29, "Lazzari"], [35, "Mandas"]]);
    expect([...c.starters, ...c.bench].some((p) => p.name === "Uno")).toBe(false);
  });

  it("spreads the team over the whole pitch, attacking to the right, left side on top", () => {
    const c = made();
    expect(spot(c, "Provedel")).toMatchObject({ x: 0.07, y: 0.48 });
    expect(spot(c, "Castellanos").x).toBeCloseTo(0.87, 2);
    // Lines in order from the back.
    expect(spot(c, "Gila").x).toBeLessThan(spot(c, "Rovella").x);
    expect(spot(c, "Rovella").x).toBeLessThan(spot(c, "Dia").x);
    expect(spot(c, "Dia").x).toBeLessThan(spot(c, "Castellanos").x);
    // The left back is on top of the drawing, the right back at the bottom.
    expect(spot(c, "Tavares").y).toBeLessThan(spot(c, "Romagnoli").y);
    expect(spot(c, "Romagnoli").y).toBeLessThan(spot(c, "Gila").y);
    expect(spot(c, "Gila").y).toBeLessThan(spot(c, "Marusic").y);
    for (const p of c.starters) {
      expect(p.x).toBeGreaterThanOrEqual(0.03);
      expect(p.x).toBeLessThanOrEqual(0.97);
      expect(p.y).toBeGreaterThanOrEqual(0.03);
      expect(p.y).toBeLessThanOrEqual(0.97);
    }
  });

  it("uses the places of FotMob when they belong to the formation", () => {
    const placed = roster.map((p, i) => (p.team === "home" && p.starter ? { ...p, slot_x: 0.1 + (i / 10) * 0.77, slot_y: i % 2 ? 0.3 : 0.7 } : p));
    const c = lineupFromRoster({ side: "home", team: "Lazio", players: placed, formation: "4-2-3-1", sources: JSON.stringify({ home: { fotmob: "4-2-3-1" } }) });
    expect(spot(c, "Provedel").x).toBeCloseTo(0.07, 2);
    expect(spot(c, "Castellanos").x).toBeCloseTo(0.87, 2);
    expect(spot(c, "Marusic").y).toBe(0.3);
    expect(spot(c, "Gila").y).toBe(0.66);
  });

  it("is a snapshot: a later change of the roster does not reach it", () => {
    const players = roster.map((p) => ({ ...p }));
    const c = lineupFromRoster({ side: "home", team: "Lazio", players, formation: "4-2-3-1" });
    players[0].name = "Altro Portiere";
    players[0].number = 1;
    expect(named(c, "Provedel").number).toBe(94);
  });

  it("gives an empty eleven in the chosen module to a team without a roster", () => {
    const c = lineupFromRoster({ side: "away", team: "Parma", players: roster.filter((p) => p.team === "home"), formation: "3-5-2" });
    expect(c).toMatchObject({ side: "away", team: "Parma", formation: "3-5-2", bench: [] });
    expect(c.starters).toHaveLength(11);
    expect(c.starters.every((p) => p.name === "" && p.number === null)).toBe(true);
    const lines = new Set(c.starters.map((p) => Math.round(p.x * 20)));
    expect(lines.size).toBe(4); // keeper, 3, 5, 2
    expect(emptyLineup({ side: "home", team: "", formation: "" }).formation).toBe("4-3-3");
    expect(emptyLineup({ side: "home", team: "", formation: "9-9" }).formation).toBe("4-3-3");
  });

  it("names itself in the timeline", () => {
    expect(lineupLabel(made())).toBe("Formazione · Lazio");
    expect(lineupLabel({ label: "Probabile formazione", team: "" })).toBe("Probabile formazione");
    expect(lineupLabel({ label: " ", team: "Lazio" })).toBe("Formazione · Lazio");
  });
});

describe("editing a line-up card", () => {
  it("swaps two starters: each takes the other's place", () => {
    const c = made();
    const [a, b] = [spot(c, "Zaccagni"), spot(c, "Isaksen")];
    const next = swapPlayers(c, a.id, b.id);
    expect(spot(next, "Zaccagni")).toMatchObject({ x: b.x, y: b.y, number: 10 });
    expect(spot(next, "Isaksen")).toMatchObject({ x: a.x, y: a.y, number: 18 });
    expect(next.starters).toHaveLength(11);
    expect(swapPlayers(c, a.id, a.id)).toBe(c);
    expect(swapPlayers(c, a.id, "nobody")).toBe(c);
  });

  it("swaps a starter with a substitute, who takes his place on the pitch", () => {
    const c = made();
    const [out, coming] = [spot(c, "Dia"), named(c, "Basic")];
    const next = swapPlayers(c, coming.id, out.id);
    expect(spot(next, "Basic")).toMatchObject({ x: out.x, y: out.y, number: 26 });
    expect(next.starters.some((p) => p.name === "Dia")).toBe(false);
    expect(next.bench.map((p) => p.name)).toEqual(["Dia", "Lazzari", "Mandas"]);
    expect(next.bench[0]).not.toHaveProperty("x");
  });

  it("sends a starter to the bench and brings a substitute into an eleven that is short", () => {
    const c = made();
    expect(toEleven(c, named(c, "Basic").id)).toBe(c);
    const ten = toBench(c, spot(c, "Dia").id);
    expect(ten.starters).toHaveLength(10);
    expect(ten.bench.map((p) => p.name)).toEqual(["Basic", "Lazzari", "Mandas", "Dia"]);
    const again = toEleven(ten, named(ten, "Basic").id);
    expect(again.starters).toHaveLength(11);
    expect(spot(again, "Basic")).toMatchObject({ x: 0.5, y: 0.5, moved: true, number: 26 });
    expect(again.bench.map((p) => p.name)).toEqual(["Lazzari", "Mandas", "Dia"]);
  });

  it("edits a number and a surname, adds and removes substitutes", () => {
    const c = made();
    const next = editPlayer(editPlayer(c, spot(c, "Dia").id, { name: "Dia B." }), named(c, "Basic").id, { number: null });
    expect(spot(next, "Dia B.").number).toBe(19);
    expect(named(next, "Basic").number).toBeNull();
    const more = addToBench(next);
    expect(more.bench).toHaveLength(4);
    expect(more.bench[3]).toMatchObject({ number: null, name: "" });
    expect(removeFromBench(more, more.bench[3].id).bench).toHaveLength(3);
  });

  it("moves a player by hand, inside the pitch", () => {
    const c = made();
    const id = spot(c, "Dia").id;
    expect(spot(movePlayer(c, id, 0.61234, 0.4), "Dia")).toMatchObject({ x: 0.612, y: 0.4, moved: true });
    expect(spot(movePlayer(c, id, -1, 2), "Dia")).toMatchObject({ x: 0.03, y: 0.97 });
    expect(movePlayer(c, "nobody", 0.5, 0.5)).toBe(c);
  });

  it("re-lays the team out in a new formation: deeper players stay deeper, manual places are given up", () => {
    const c = movePlayer(made(), spot(made(), "Dia").id, 0.6, 0.2);
    const moved = movePlayer(c, spot(c, "Dia").id, 0.6, 0.2);
    const next = setFormation(moved, "4-4-2");
    expect(next.formation).toBe("4-4-2");
    const lineOf = (name: string) => Math.round(spot(next, name).x * 100);
    expect(new Set(["Tavares", "Romagnoli", "Gila", "Marusic"].map(lineOf)).size).toBe(1);
    // The two holding midfielders stay in midfield, with two of the three behind the striker.
    expect(lineOf("Rovella")).toBe(lineOf("Guendouzi"));
    expect(next.starters.filter((p) => lineOf(p.name) === lineOf("Rovella"))).toHaveLength(4);
    expect(next.starters.filter((p) => lineOf(p.name) === lineOf("Castellanos"))).toHaveLength(2);
    expect(lineOf("Castellanos")).toBe(87);
    expect(next.starters.some((p) => p.moved)).toBe(false);
    // The same people, the same numbers.
    expect(next.starters.map((p) => p.id).sort()).toEqual(moved.starters.map((p) => p.id).sort());
    // Inside a line, the order from left to right does not change.
    expect(spot(next, "Tavares").y).toBeLessThan(spot(next, "Marusic").y);
  });

  it("does not shuffle the team when it goes through several formations", () => {
    const c = made();
    const places = (card: LineupCard) => Object.fromEntries(card.starters.map((p) => [p.name, [p.x, p.y]]));
    expect(places(setFormation(setFormation(setFormation(c, "3-5-2"), "4-4-2"), "4-2-3-1"))).toEqual(places(c));
    expect(places(setFormation(setFormation(c, "3-5-2"), "4-3-3"))).toEqual(places(setFormation(c, "4-3-3")));
    // 4-3-3 from a 4-2-3-1: the playmaker joins the two in midfield, the wingers stay wide of the striker.
    const next = setFormation(setFormation(c, "5-3-2"), "4-3-3");
    const line = (name: string) => Math.round(spot(next, name).x * 100);
    expect(new Set(["Rovella", "Dia", "Guendouzi"].map(line)).size).toBe(1);
    expect(new Set(["Zaccagni", "Castellanos", "Isaksen"].map(line)).size).toBe(1);
    expect(spot(next, "Zaccagni").y).toBeLessThan(spot(next, "Castellanos").y);
    expect(spot(next, "Castellanos").y).toBeLessThan(spot(next, "Isaksen").y);
  });

  it("counts a player where he was dragged when the formation changes", () => {
    const c = made();
    // The right back pushed up beside the striker: in a 4-4-2 he is the second forward.
    const up = movePlayer(c, spot(c, "Marusic").id, 0.85, 0.7);
    const next = setFormation(up, "4-4-2");
    expect(spot(next, "Marusic").x).toBe(spot(next, "Castellanos").x);
    expect(spot(next, "Marusic").moved).toBeUndefined();
    // And he stays a forward in the next one too.
    expect(spot(setFormation(next, "3-5-2"), "Marusic").x).toBeCloseTo(0.87, 2);
  });

  it("keeps the keeper where he was put by hand", () => {
    const c = made();
    const moved = movePlayer(c, spot(c, "Provedel").id, 0.12, 0.5);
    expect(spot(setFormation(moved, "3-5-2"), "Provedel")).toMatchObject({ x: 0.12, y: 0.5, moved: true });
    expect(spot(setFormation(c, "3-5-2"), "Provedel")).toMatchObject({ x: 0.07, y: 0.48 });
  });

  it("only writes a formation that does not place ten players, keeping every place", () => {
    const c = movePlayer(made(), spot(made(), "Dia").id, 0.6, 0.2);
    for (const text of ["4-4-2 a rombo", "4-4-3", "", " 4-2-3-1 "]) {
      const next = setFormation(c, text);
      expect(next.formation).toBe(text.trim());
      expect(next.starters).toEqual(c.starters);
    }
    expect(setFormation(c, "4-2-3-1")).toBe(c);
    // Ten men: 4-4-1 fits, 4-4-2 only changes the writing.
    const ten = toBench(c, spot(c, "Dia").id);
    expect(setFormation(ten, "4-4-2").starters).toEqual(ten.starters);
    expect(setFormation(ten, "4-4-1").starters).not.toEqual(ten.starters);
  });
});

describe("line-up card in a sequence", () => {
  const seq = () => addItems(emptyDoc(), [clipFromEvent(tag("a", 10, 14), "A"), clipFromEvent(tag("b", 30, 36), "B")]);

  it("is a card with a length and a transition like the others", () => {
    const card = newLineupCard(made());
    expect(card).toMatchObject({ kind: "card", label: "Formazione · Lazio", duration: 5, transition: "cut", graphics: [] });
    expect(itemLength(card)).toBe(5);
    const doc = updateItem(addItems(seq(), [card], 1), card.id, { transition: "dissolve", transition_duration: 1 });
    expect(layout(doc)[1]).toMatchObject({ start: 3, end: 8, overlapIn: 1 });
  });

  it("changes through setLineup, which renames it in the timeline", () => {
    const card = newLineupCard(made());
    const doc = addItems(seq(), [card], 0);
    const next = setLineup(doc, card.id, { ...card.lineup!, label: "Probabile formazione" });
    expect(next.items[0]).toMatchObject({ label: "Probabile formazione · Lazio", lineup: { label: "Probabile formazione" } });
    expect(setLineup(doc, card.id, card.lineup!)).toBe(doc);
    expect(setLineup(doc, doc.items[1].id, card.lineup!)).toBe(doc);
  });

  it("does not count in the banner", () => {
    const card = newLineupCard(made());
    const doc = { ...addItems(seq(), [card], 1), banner: { on: true, team: "Lazio" } };
    const infos = bannerInfos(doc);
    expect(infos.has(card.id)).toBe(false);
    expect(doc.items.filter((it) => it.kind === "clip").map((it) => [infos.get(it.id)?.number, infos.get(it.id)?.total])).toEqual([[1, 2], [2, 2]]);
  });

  it("survives saving", () => {
    const card = newLineupCard(movePlayer(made(), made().starters[0].id, 0.2, 0.3));
    const doc = addItems(seq(), [card], 0);
    const saved = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    expect(saved.items[0]).toEqual(doc.items[0]);
  });

  it("opens older and partial documents", () => {
    // Cards made before line-ups existed are untouched.
    const old = normalizeDoc({ version: 1, items: [{ id: "c", kind: "card", video_id: "", label: "Titolo", duration: 2.5 }] });
    expect(old.items[0]).not.toHaveProperty("lineup");
    expect(old.items[0]).toMatchObject({ kind: "card", label: "Titolo", transition: "cut", graphics: [] });
    // A line-up with pieces missing is completed, and what is out of the pitch comes back in.
    const partial = normalizeDoc({ items: [{ id: "c", kind: "card", video_id: "", duration: 5, lineup: { team: "Lazio", starters: [{ name: "Dia", number: "19", x: 4 }, null] } }] });
    const lineup = (partial.items[0] as CardItem).lineup!;
    expect(lineup).toMatchObject({ side: "home", team: "Lazio", label: "Formazione", formation: "", bench: [], coach: "", showBench: true });
    expect(lineup.starters).toHaveLength(2);
    expect(lineup.starters[0]).toMatchObject({ name: "Dia", number: null, x: 0.97, y: 0.5 });
    expect(lineup.starters[0].id).toBeTruthy();
    expect(lineup.starters[1]).toMatchObject({ name: "", number: null, x: 0.5, y: 0.5 });
    expect(normalizeLineup({ showBench: false, side: "away" })).toMatchObject({ showBench: false, side: "away", starters: [] });
    // A clip that somehow carries the field is not given a line-up.
    expect(normalizeDoc({ items: [{ id: "k", kind: "clip", lineup: {} }] }).items[0]).toMatchObject({ lineup: {} });
  });

  it("keeps its players when the sequence changes team", () => {
    const card = newLineupCard(made());
    const doc = applyTheme(addItems(seq(), [card], 0), { side: "away" }, (side) => (side === "home" ? "Lazio" : "Parma"), "home");
    expect((doc.items[0] as CardItem).lineup).toEqual(card.lineup);
  });
});

describe("line-up card in the export", () => {
  const output = { width: 1920, height: 1080, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: true };

  it("makes one layer over the engine's card, none under the players", async () => {
    const card = newLineupCard(made());
    const drawn: string[] = [];
    const req = await buildRequest([card], { name: "x", mode: "sequence", folder: "", output }, async (it, _t, layer) => {
      drawn.push(`${it.label}:${layer}`);
      return "png";
    });
    expect(drawn).toEqual(["Formazione · Lazio:over"]);
    expect(req.items[0]).toMatchObject({ kind: "card", video_id: "", duration: 5, overlays: [{ start: 0, end: 5, file: "i0_0.png" }], under: [], lenses: [] });
  });

  it("still makes its layer with nothing written on it", async () => {
    const card = { ...newLineupCard(emptyLineup({ side: "home", team: "" })), label: "" };
    const req = await buildRequest([card], { name: "x", mode: "sequence", folder: "", output }, async () => "png");
    expect(req.items[0].overlays).toHaveLength(1);
  });

  /** A canvas that only records: enough to see what the card paints, and where. */
  function recorder() {
    const fills: { style: string; x: number; y: number; w: number; h: number }[] = [];
    const texts: { text: string; x: number; y: number; font: string; style: string }[] = [];
    const arcs: { x: number; y: number; r: number }[] = [];
    const state = { fillStyle: "", font: "10px x" };
    const sizeOf = () => Number(/([\d.]+)px/.exec(state.font)?.[1] ?? 10);
    const target = {
      get fillStyle() { return state.fillStyle; },
      set fillStyle(v: string) { state.fillStyle = v; },
      get font() { return state.font; },
      set font(v: string) { state.font = v; },
      fillRect: (x: number, y: number, w: number, h: number) => void fills.push({ style: state.fillStyle, x, y, w, h }),
      fillText: (text: string, x: number, y: number) => void texts.push({ text, x, y, font: state.font, style: state.fillStyle }),
      arc: (x: number, y: number, r: number) => void arcs.push({ x, y, r }),
      // Every character half as wide as the font is tall.
      measureText: (text: string) => ({ width: text.length * sizeOf() * 0.5 }),
    };
    const ctx = new Proxy(target, {
      get: (t, key) => (key in t ? (t as Record<string | symbol, unknown>)[key] : () => undefined),
      set: (t, key, value) => {
        if (key in t) (t as Record<string | symbol, unknown>)[key] = value;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, fills, texts, arcs, sizeOf: (font: string) => Number(/([\d.]+)px/.exec(font)?.[1]) };
  }

  it("paints the whole frame, so nothing of the engine's background shows", () => {
    const look = lookFrom("home", "#87d8f7", undefined, null);
    const { ctx, fills } = recorder();
    drawCard(ctx, newLineupCard(made()), 1920, 1080, false, look);
    expect(fills[0]).toEqual({ style: look.background, x: 0, y: 0, w: 1920, h: 1080 });
  });

  it("writes team, heading, formation, the eleven and the bench", () => {
    const { ctx, texts, arcs } = recorder();
    const c = { ...made(), label: "Probabile formazione", coach: "Marco Baroni" };
    drawCard(ctx, newLineupCard(c), 1920, 1080, false, lookFrom("home", "#87d8f7", undefined, null));
    const words = texts.map((t) => t.text);
    for (const w of ["LAZIO", "4-2-3-1", "CASTELLANOS", "94", "BASIC", "26", "Marco Baroni"]) expect(words).toContain(w);
    // Letter by letter, as the title card does.
    expect(words.join("")).toContain("PROBABILE FORMAZIONE");
    expect(words.join("")).toContain("PANCHINA");
    // A disc where each starter stands.
    for (const p of c.starters) {
      const at = lineupPoint(c, p);
      expect(arcs.some((a) => Math.abs(a.x - at.x * 1920) < 0.5 && Math.abs(a.y - at.y * 1080) < 0.5)).toBe(true);
    }
    // Without the bench the pitch is wider and the column is gone; the coach stays.
    const alone = recorder();
    drawCard(alone.ctx, newLineupCard({ ...c, showBench: false }), 1920, 1080, false);
    expect(alone.texts.map((t) => t.text)).not.toContain("BASIC");
    expect(alone.texts.map((t) => t.text).join("")).not.toContain("PANCHINA");
    expect(alone.texts.map((t) => t.text)).toContain("Marco Baroni");
  });

  it("writes dark on a light background, and keeps a pale team's colour readable on it", () => {
    const dark = recorder();
    drawCard(dark.ctx, newLineupCard(made()), 1920, 1080, false, lookFrom("home", "#ffffff", undefined, null, true));
    const light = recorder();
    drawCard(light.ctx, newLineupCard(made()), 1920, 1080, false, lookFrom("home", "#ffffff", "#e8ecf0", null, true));
    const styleOf = (r: ReturnType<typeof recorder>, text: string) => r.texts.find((t) => t.text === text)!.style;
    expect(styleOf(dark, "LAZIO")).toBe("#f2f6fa");
    expect(styleOf(light, "LAZIO")).toBe("#10151a");
    expect(styleOf(dark, "4-2-3-1")).toBe("#ffffff");
    expect(luminance(styleOf(light, "4-2-3-1"))).toBeLessThan(0.2);
    // On the Trama grass the names stay in its chalk ink either way.
    expect(styleOf(light, "CASTELLANOS")).toBe(field.trama.ink);
  });

  it("shrinks a long surname between two neighbours instead of cutting it", () => {
    const { ctx, texts, sizeOf } = recorder();
    let c = made();
    c = editPlayer(c, spot(c, "Dia").id, { name: "Papastathopoulos-Kyriakou" });
    c = editPlayer(c, spot(c, "Zaccagni").id, { name: "Li" });
    drawCard(ctx, newLineupCard(c), 1920, 1080, false);
    const long = texts.find((t) => t.text === "PAPASTATHOPOULOS-KYRIAKOU")!;
    const short = texts.find((t) => t.text === "LI")!;
    expect(long).toBeDefined();
    expect(sizeOf(long.font)).toBeLessThan(sizeOf(short.font));
    expect(long.text.length * sizeOf(long.font) * 0.5).toBeLessThanOrEqual(260 + 1e-6);
  });

  it("finds a disc under the pointer and the place under a point", () => {
    const c = made();
    const dia = spot(c, "Dia");
    const at = lineupPoint(c, dia);
    expect(lineupHit(c, at)).toBe(dia.id);
    expect(lineupHit(c, { x: at.x + 0.01, y: at.y - 0.01 })).toBe(dia.id);
    expect(lineupHit(c, { x: 0.98, y: 0.05 })).toBeNull();
    const back = lineupPlace(c, at);
    expect(back.x).toBeCloseTo(dia.x, 6);
    expect(back.y).toBeCloseTo(dia.y, 6);
    // The pitch gives room to the bench.
    expect(lineupPitch(c).w).toBeLessThan(lineupPitch({ ...c, showBench: false }).w);
    // An empty bench takes no room either.
    expect(lineupPitch({ ...c, bench: [] }).w).toBe(lineupPitch({ ...c, showBench: false }).w);
    expect(lineupPoint({ ...c, showBench: false }, dia).x).toBeGreaterThan(at.x);
  });
  describe("laid out for vertical and square montages (F6c)", () => {
    const sizes: [LineupShape, number, number][] = [["9:16", 1080, 1920], ["1:1", 1080, 1080]];

    it("knows the layout from the size and from the montage's format", () => {
      expect(lineupShape(1920, 1080)).toBe("16:9");
      expect(lineupShape(1080, 1920)).toBe("9:16");
      expect(lineupShape(720, 1280)).toBe("9:16");
      expect(lineupShape(1080, 1080)).toBe("1:1");
      expect(shapeOfFormat(undefined)).toBe("16:9");
      expect(shapeOfFormat("9:16")).toBe("9:16");
      expect(shapeOfFormat("1:1")).toBe("1:1");
    });

    for (const [shape, w, h] of sizes) {
      it(`${shape}: the pitch stands upright, with the team attacking upwards`, () => {
        const c = made();
        const keeper = c.starters.reduce((a, b) => (b.x < a.x ? b : a));
        const striker = c.starters.reduce((a, b) => (b.x > a.x ? b : a));
        expect(lineupPoint(c, striker, shape).y).toBeLessThan(lineupPoint(c, keeper, shape).y);
        // The team's left is on the left.
        const left = c.starters.reduce((a, b) => (b.y < a.y ? b : a));
        const right = c.starters.reduce((a, b) => (b.y > a.y ? b : a));
        expect(lineupPoint(c, left, shape).x).toBeLessThan(lineupPoint(c, right, shape).x);
      });

      it(`${shape}: finds a disc and the place under a point, in the card's own frame`, () => {
        const c = made();
        for (const p of c.starters) {
          const at = lineupPoint(c, p, shape);
          expect(lineupHit(c, at, shape)).toBe(p.id);
          const back = lineupPlace(c, at, shape);
          expect(back.x).toBeCloseTo(p.x, 6);
          expect(back.y).toBeCloseTo(p.y, 6);
        }
        expect(lineupHit(c, { x: 0.02, y: 0.02 }, shape)).toBeNull();
        // The same data on another layout: the eleven are kept, only drawn elsewhere.
        expect(lineupPoint(c, c.starters[3], shape)).not.toEqual(lineupPoint(c, c.starters[3]));
      });

      it(`${shape}: draws the whole card for its size, nothing where the apps put their buttons`, () => {
        const c = { ...made(), label: "Probabile formazione", coach: "Marco Baroni" };
        const look = lookFrom("home", "#87d8f7", undefined, null);
        const { ctx, fills, texts, arcs } = recorder();
        drawCard(ctx, newLineupCard(c), w, h, false, look);
        expect(fills[0]).toEqual({ style: look.background, x: 0, y: 0, w, h });
        const words = texts.map((t) => t.text);
        for (const word of ["LAZIO", "4-2-3-1", "CASTELLANOS", "94", "BASIC", "26", "Marco Baroni"]) expect(words).toContain(word);
        expect(words.join("")).toContain("PANCHINA");
        for (const p of c.starters) {
          const at = lineupPoint(c, p, shape);
          expect(arcs.some((a) => Math.abs(a.x - at.x * w) < 0.5 && Math.abs(a.y - at.y * h) < 0.5)).toBe(true);
        }
        // Discs inside the pitch, words inside the card.
        const pitch = lineupPitch(c, shape);
        for (const p of c.starters) {
          const at = lineupPoint(c, p, shape);
          expect(at.x * w).toBeGreaterThan(pitch.x);
          expect(at.x * w).toBeLessThan(pitch.x + pitch.w);
          expect(at.y * h).toBeGreaterThan(pitch.y);
          expect(at.y * h).toBeLessThan(pitch.y + pitch.h);
        }
        for (const t of texts) {
          expect(t.x).toBeGreaterThanOrEqual(0);
          expect(t.x).toBeLessThanOrEqual(w);
          expect(t.y).toBeGreaterThan(0);
        }
        if (shape === "9:16") {
          for (const t of texts) expect(t.y).toBeLessThanOrEqual(h - BANNER_SAFE_BOTTOM);
          expect(pitch.y + pitch.h).toBeLessThan(h - BANNER_SAFE_BOTTOM);
        } else {
          for (const t of texts) expect(t.y).toBeLessThanOrEqual(h - 10);
        }
      });

      it(`${shape}: writes the keeper's name beside him, away from the defenders' names`, () => {
        const c = made();
        const keeper = c.starters.reduce((a, b) => (b.x < a.x ? b : a));
        const { ctx, texts } = recorder();
        drawCard(ctx, newLineupCard(c), w, h, false);
        const at = lineupPoint(c, keeper, shape);
        const name = texts.find((t) => t.text === keeper.name.toUpperCase())!;
        expect(name.x).toBeGreaterThan(at.x * w);
        expect(Math.abs(name.y - at.y * h)).toBeLessThan(40);
      });

      it(`${shape}: without the bench the pitch takes its room and the coach stays`, () => {
        const c = { ...made(), coach: "Marco Baroni", showBench: false };
        const { ctx, texts } = recorder();
        drawCard(ctx, newLineupCard(c), w, h, false);
        const words = texts.map((t) => t.text);
        expect(words).not.toContain("BASIC");
        expect(words.join("")).not.toContain("PANCHINA");
        expect(words).toContain("Marco Baroni");
        const area = (p: { w: number; h: number }) => p.w * p.h;
        expect(area(lineupPitch(c, shape))).toBeGreaterThan(area(lineupPitch(made(), shape)));
        for (const t of texts) expect(t.y).toBeLessThanOrEqual(shape === "9:16" ? h - BANNER_SAFE_BOTTOM : h - 10);
      });

      it(`${shape}: a long bench and an empty card still fit`, () => {
        let c = made();
        for (let i = 0; i < 9; i++) c = { ...c, bench: [...c.bench, { id: `b${i}`, number: 40 + i, name: `Riserva ${i}` }] };
        const { ctx, texts } = recorder();
        drawCard(ctx, newLineupCard({ ...c, coach: "Marco Baroni" }), w, h, false);
        expect(c.bench.length).toBeGreaterThanOrEqual(12);
        for (const t of texts) expect(t.y).toBeLessThanOrEqual(shape === "9:16" ? h - BANNER_SAFE_BOTTOM : h - 10);
        const empty = recorder();
        drawCard(empty.ctx, newLineupCard(emptyLineup({ side: "home", team: "" })), w, h, false);
        expect(empty.fills[0]).toMatchObject({ x: 0, y: 0, w, h });
      });
    }
  });
});

describe("a name in the room it has", () => {
  /** Every character 0.5 wide at size 1. */
  const widthOf = (text: string) => text.length * 0.5;

  it("stays as it is when it fits", () => {
    expect(fitName("DIA", widthOf, 30, 200)).toEqual({ lines: ["DIA"], size: 30 });
  });

  it("gets smaller to fit", () => {
    const fit = fitName("CASTELLANOS", widthOf, 30, 132);
    expect(fit.lines).toEqual(["CASTELLANOS"]);
    expect(fit.size).toBeCloseTo(24, 6);
  });

  it("goes on two lines rather than too small", () => {
    const fit = fitName("VAN DER BREMPT", widthOf, 30, 100);
    expect(fit.lines).toEqual(["VAN DER", "BREMPT"]);
    expect(fit.size).toBeCloseTo(100 / 3.5, 6);
    expect(fit.lines.join(" ")).toBe("VAN DER BREMPT");
  });

  it("never cuts a single long word", () => {
    const fit = fitName("PAPASTATHOPOULOS", widthOf, 30, 80);
    expect(fit.lines).toEqual(["PAPASTATHOPOULOS"]);
    expect(fit.size).toBeCloseTo(10, 6);
    expect(widthOf(fit.lines[0]) * fit.size).toBeLessThanOrEqual(80 + 1e-9);
  });
});

/**
 * Every call the card makes on the canvas, in order, with numbers rounded: a 16:9 card must keep drawing exactly
 * what it drew before the vertical and square ones were added (F6c). After a wanted change of the 16:9 card:
 * `npx vitest run src/editor/lineupCard.test.ts -u`.
 */
describe("16:9 line-up card, call by call", () => {
  function callLog() {
    const log: string[] = [];
    const state: Record<string, unknown> = { font: "10px x" };
    const sizeOf = () => Number(/([\d.]+)px/.exec(String(state.font))?.[1] ?? 10);
    const show = (v: unknown) => (typeof v === "number" ? String(Math.round(v * 1000) / 1000) : JSON.stringify(v));
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get: (_t, key) => {
        if (key === "measureText") return (text: string) => ({ width: text.length * sizeOf() * 0.5 });
        if (typeof key === "string" && key in state) return state[key];
        return (...args: unknown[]) => void log.push(`${String(key)}(${args.map(show).join(", ")})`);
      },
      set: (_t, key, value) => {
        state[String(key)] = value;
        log.push(`${String(key)} = ${show(value)}`);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, log };
  }

  const cases: [string, LineupCard, ReturnType<typeof lookFrom> | undefined][] = [
    ["panchina e allenatore", { ...made(), label: "Probabile formazione", coach: "Marco Baroni" }, lookFrom("home", "#87d8f7", undefined, null)],
    ["senza panchina", { ...made(), coach: "Marco Baroni", showBench: false }, undefined],
    ["sfondo chiaro", made(), lookFrom("home", "#ffffff", "#e8ecf0", null, true)],
    ["vuoto", emptyLineup({ side: "home", team: "" }), undefined],
  ];
  for (const [name, card, look] of cases) {
    it(`draws as before: ${name}`, () => {
      const { ctx, log } = callLog();
      drawCard(ctx, newLineupCard(card), 1920, 1080, false, look);
      expect(log).toMatchSnapshot();
    });
  }
});
