import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, MatchSheet, ReportBlock, ReportDoc, SheetPlayer, SquadRow, TagEvent } from "../api/types";
import { syntheticMatch } from "../ai/synthetic";
import { blocks, facts, scorersLine, squadTable, ageOn, birthIt, longDay, headerLines, printedSections } from "./compose";
import { computeReport, matchPart, mergeParts, setPlaysOf, type LoadedMatch } from "./compute";
import { changes, formationOf, KNOWN_FORMATIONS, matchShapes, NAME_STABLE, probableXI, playerLine, roleOf, slotStability, videoRanges } from "./formations";
import { placeLabels, type LabelBox } from "./labelLayout";
import { emptyRow, mergeSquad, normalizeDoc, seasonOf } from "./model";
import { defaultSetPieces, deliveries, jumpers, splitNine, type SetPlay } from "./setPieces";
import { crossOf, grid, video, zones, BUILD_GRID, ATTACK_GRID } from "./zones";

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

/**
 * Home (cluster 0) keeps the ball, attacking right, in a 4-4-2 that never changes; every player walks a small
 * circle (so that play is not read as stopped) and the ball goes from one to the next. With `swap`, the two
 * central midfielders change places every 20 s: their two places are not one player's.
 */
function standing(swap: boolean): AnalysisData {
  const home: [number, number][] = [[22, 8], [20, 26], [20, 42], [22, 60], [40, 8], [38, 27], [38, 41], [40, 60], [56, 26], [56, 42]];
  const samples: AnalysisData["samples"] = [];
  for (let i = 0; i < 1500; i++) {
    const t = i * 0.2;
    const at = (k: number): [number, number] => {
      let j = k;
      if (swap && (k === 5 || k === 6) && Math.floor(t / 20) % 2 === 1) j = k === 5 ? 6 : 5;
      return [home[j][0] + 1.5 * Math.cos(t * 1.4 + k), home[j][1] + 1.5 * Math.sin(t * 1.4 + k)];
    };
    const objs: AnalysisObject[] = home.map((_, k): AnalysisObject => [k + 1, 0, 0, 0, 0, 0, 0, at(k)]);
    objs.push([30, 1, 0, 0, 0, 0, 0, [5, 34]]);
    home.forEach((p, k) => objs.push([40 + k, 0, 1, 0, 0, 0, 0, [p[0] + 9 + 1.5 * Math.sin(t * 1.4 + k), p[1] + 3 + 1.5 * Math.cos(t * 1.4 + k)]]));
    objs.push([60, 1, 1, 0, 0, 0, 0, [100, 34]]);
    // The ball: two seconds from one home player to the next.
    const leg = Math.floor(t / 2);
    const a = at(leg % 10);
    const b = at((leg + 1) % 10);
    const u = Math.min(1, ((t / 2) % 1) * 1.6);
    samples.push({ t, shot: "campo_largo", cut: false, q: 1, objs, ball: [0.5, 0.5, 1, [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]] });
  }
  return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
}

/** A cross by home (attacking right) from the left wing at t = 10 s to the far post, where it stops; `gap` hides part of the flight. */
function crossing(o: { gap?: [number, number]; stay?: boolean } = {}): AnalysisData {
  const from: [number, number] = [96, 5];
  const to: [number, number] = [98, 38];
  const samples: AnalysisData["samples"] = [];
  for (let i = 0; i < 100; i++) {
    const t = Math.round(i * 200) / 1000;
    const u = o.stay ? 0 : Math.min(1, Math.max(0, (t - 10) / 1.6));
    const ball: [number, number] = [from[0] + (to[0] - from[0]) * u, from[1] + (to[1] - from[1]) * u];
    const objs: AnalysisObject[] = [];
    for (let k = 0; k < 6; k++) objs.push([k + 1, 0, 0, 0, 0, 0, 0, k === 0 ? from : [30 + 8 * k, 10 + 9 * k]]);
    for (let k = 0; k < 6; k++) objs.push([20 + k, 0, 1, 0, 0, 0, 0, [60 + 7 * k, 12 + 9 * k]]);
    const hidden = o.gap && t > o.gap[0] && t < o.gap[1];
    samples.push({ t, shot: "campo_largo", cut: false, q: 1, objs, ball: hidden ? null : [0.5, 0.5, 1, ball] });
  }
  return { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
}

const types = (bs: ReportBlock[]) => bs.map((b) => b.type);
/** Every block, those inside columns and boxes too. */
const flat = (bs: ReportBlock[]): ReportBlock[] => bs.flatMap((b) => (b.type === "columns" ? [b, ...b.items.flatMap(flat)] : b.type === "box" ? [b, ...flat(b.items)] : [b]));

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

  it("moduli plausibili: mai una linea da sei, 3-5 dietro, il modulo noto più vicino, uguale con un po' di rumore", () => {
    // Six players within two metres at the back: the old cut by gaps wrote "6-2-2".
    const six = formationOf([18, 18.5, 19, 19.5, 20, 21.5, 33, 34, 47, 48]);
    const lines = six.split("-").map(Number);
    expect(lines.reduce((a, b) => a + b, 0)).toBe(10);
    expect(Math.max(...lines)).toBeLessThanOrEqual(5);
    expect(lines[0]).toBeGreaterThanOrEqual(3);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.length).toBeLessThanOrEqual(4);
    // Known shapes, with every depth moved by up to ±1 m (deterministic noise).
    const shapes: Record<string, number[]> = {
      "4-4-2": [20, 21, 21, 20, 36, 37, 37, 36, 52, 53],
      "4-2-3-1": [20, 21, 21, 20, 32, 33, 43, 44, 43, 54],
      "3-5-2": [19, 20, 19, 35, 36, 37, 36, 35, 52, 53],
      "4-3-3": [20, 21, 21, 20, 35, 36, 35, 52, 54, 52],
      "5-3-2": [18, 19, 19, 19, 18, 34, 35, 34, 50, 51],
    };
    let seed = 7;
    const noise = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed / 2147483647) * 2 - 1;
    };
    for (const [name, depths] of Object.entries(shapes)) {
      expect(formationOf(depths)).toBe(name);
      for (let k = 0; k < 20; k++) expect(formationOf(depths.map((d) => d + noise()))).toBe(name);
    }
    expect(KNOWN_FORMATIONS).toContain("3-4-2-1");
  });

  it("portiere non segnato: l'undicesimo più arretrato non entra nelle linee", () => {
    expect(formationOf([4, 20, 21, 21, 20, 36, 37, 37, 36, 52, 53])).toBe("4-4-2");
    // Too few players seen: no formation rather than a made-up one.
    expect(formationOf([20, 21, 36, 37, 52])).toBe("");
    // The same eleven tracked with nobody marked as keeper: ten places, the keeper found apart.
    const data = syntheticMatch(4000, 3);
    for (const s of data.samples) for (const o of s.objs) if (o[1] === 1) o[1] = 0;
    const shapes = matchShapes(sheet(), [{ videoId: "v", data, map: MAP }], [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: 800 }]);
    const fp = shapes.stretches[0].fp!;
    expect(fp.formation.split("-").slice(1).map(Number).reduce((a, b) => a + b, 0)).toBe(10);
    expect(fp.players[0].y).toBeLessThan(0.2);
  });

  it("i pallini sono posti: ruolo sempre, nome solo dove il posto è stabile", () => {
    expect(roleOf("CD-L")).toBe("DC");
    expect(roleOf("LB")).toBe("TS");
    expect(roleOf("RW")).toBe("AD");
    expect(roleOf("", "C")).toBe("CEN");
    const data = syntheticMatch(8000, 3);
    const shapes = matchShapes(sheet(), [{ videoId: "v", data, map: MAP }], [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: 800 }]);
    const places = shapes.stretches[0].fp!.players.slice(1);
    for (const p of places) {
      expect(p.role).toBeTruthy();
      expect(p.stability).toBeGreaterThanOrEqual(0);
      expect(p.stability).toBeLessThanOrEqual(1);
      expect(p.stable).toBe(p.stability! >= NAME_STABLE && p.stable);
    }
    // A place whose player keeps changing with the next one is not stable; one that stands alone is.
    const still = slotStability({ videoId: "v", data: standing(false), map: MAP }, "home", 1, [0, 1e6])!;
    expect(still.every((x) => x.stable && x.purity === 1)).toBe(true);
    const swapping = slotStability({ videoId: "v", data: standing(true), map: MAP }, "home", 1, [0, 1e6])!;
    expect(swapping.filter((x) => !x.stable).length).toBeGreaterThanOrEqual(2);
    expect(swapping.filter((x) => x.stable).every((x) => x.purity > 0.95)).toBe(true);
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

describe("probabile formazione: titolari scelti insieme", () => {
  it("un centrale che una volta ha fatto il terzino resta centrale, e il terzino titolare torna al suo posto", () => {
    const swap = (s: MatchSheet, change: Record<string, Partial<MatchSheet["players"][number]>>) => {
      s.players = s.players.map((p) => (change[p.name] ? { ...p, ...change[p.name] } : p));
      s.players.push(sp("Mario Hermoso", 22, "", false));
      if (change["Mario Hermoso"]) s.players[s.players.length - 1] = { ...s.players[s.players.length - 1], ...change["Mario Hermoso"] };
      return s;
    };
    // Latest first: Ndicka at left-back once (Angeliño out), Angeliño there the week before, Hermoso there before that.
    const s1 = swap(sheet(), { "Evan Ndicka": { pos: "LB" }, "Angeliño": { starter: false }, "Mario Hermoso": { starter: true, pos: "CD-L" } });
    const s2 = sheet();
    const s3 = swap(sheet(), { "Angeliño": { starter: false }, "Mario Hermoso": { starter: true, pos: "LB" } });
    const xi = probableXI([s1, s2, s3], [])!;
    const at = (name: string) => xi.slots.find((s) => s.starter === name);
    expect(at("Evan Ndicka")!.x).toBeGreaterThan(at("Angeliño")!.x);   // Ndicka the centre-back, Angeliño out wide
    expect(at("Mario Hermoso")).toBeUndefined();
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

  it("arrivo di un cross: dove la palla scende, non dove parte; volo non visto ricucito; senza volo nessun arrivo", () => {
    const seen = crossOf(video({ videoId: "v", data: crossing(), map: MAP }), 10, "home")!;
    expect(Math.hypot(seen.from.x - 96, seen.from.y - 5)).toBeLessThan(1);
    expect(seen.to).not.toBeNull();
    expect(Math.hypot(seen.to!.x - 98, seen.to!.y - 38)).toBeLessThan(3);
    // The old reading stopped at the first sample near the goal line: the crosser's own spot.
    expect(Math.hypot(seen.to!.x - seen.from.x, seen.to!.y - seen.from.y)).toBeGreaterThan(25);
    const bridged = crossOf(video({ videoId: "v", data: crossing({ gap: [10.3, 11.7] }), map: MAP }), 10, "home")!;
    expect(Math.hypot(bridged.to!.x - 98, bridged.to!.y - 38)).toBeLessThan(3);
    expect(crossOf(video({ videoId: "v", data: crossing({ stay: true }), map: MAP }), 10, "home")).toMatchObject({ to: null });
    // The analyst's tag a little early or late gives the same arrival.
    const late = crossOf(video({ videoId: "v", data: crossing(), map: MAP }), 10.4, "home")!;
    expect(Math.hypot(late.to!.x - 98, late.to!.y - 38)).toBeLessThan(3);
  });

  it("una gara alla volta dà lo stesso risultato di tutte insieme; le regole della gara arrivano a possessi ed eventi", () => {
    const mk = (id: string, seed: number): LoadedMatch => ({ id, side: "home", events: [], analyses: [{ videoId: "v", data: syntheticMatch(3000, seed), map: MAP, secondHalf: null }], videos: [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: null }], sheet: null });
    const ms = [mk("a", 3), mk("b", 5)];
    const whole = computeReport(ms);
    const parts = ms.map(matchPart);
    expect(mergeParts(parts)).toEqual(whole);
    expect(whole.zones.matches).toBe(2);
    expect(whole.zones.team.progression.items.length).toBe(parts[0].zones.team.progression.items.length + parts[1].zones.team.progression.items.length);
    // A match whose rules read no cross at all (crossDepthM 0): the default rules do.
    const base = zones([{ events: [], side: "home", analyses: ms[1].analyses }]);
    const own = zones([{ events: [], side: "home", analyses: ms[1].analyses, rules: { crossDepthM: 0, crossGapS: 0 } }]);
    expect(base.team.crosses.items.length + base.conceded.crosses.items.length).toBeGreaterThan(0);
    expect(own.team.crosses.items.length + own.conceded.crosses.items.length).toBe(0);
    expect(matchPart({ ...ms[1], rules: { crossDepthM: 0, crossGapS: 0 } }).zones.team.crosses.items).toHaveLength(0);
  });

  it("calcolo completo nel formato del worker", () => {
    const data = syntheticMatch(5000, 9);
    const m: LoadedMatch = { id: "p1", side: "home", events: [], analyses: [{ videoId: "v", data, map: MAP, secondHalf: null }], videos: [{ id: "v", part: "ALTRO", kickoff_offset: 0, second_half: 600 }], sheet: sheet() };
    const c = computeReport([m]);
    expect(c.shapes.p1.analysed).toBe(true);
    expect(c.metrics?.values.in.line).toBeGreaterThan(0);
    expect(c.zones.matches).toBe(1);
    // R1: the same maps from the confirmed tags only, never more episodes than with the pre-analysis.
    expect(c.zonesSafe?.matches).toBe(1);
    for (const k of ["buildUp", "entries", "crosses", "recoveries", "progression"] as const) {
      expect(c.zonesSafe!.team[k].ai).toBe(0);
      expect(c.zonesSafe!.team[k].items.length).toBeLessThanOrEqual(c.zones.team[k].items.length);
    }
    expect(JSON.parse(JSON.stringify(c)).zones.matches).toBe(1);   // plain data: crosses the worker boundary
    // Tracking without an ESPN sheet (open data, anonymous teams): shapes without names, formations from the data.
    const anon = computeReport([{ ...m, sheet: null }]).shapes.p1;
    expect(anon.anonymous).toBe(true);
    expect(anon.stretches[0].fp?.players.every((p) => p.name === "")).toBe(true);
    const d = doc({ matches: [{ date: "2026-11-14", opponent: "Team B", venue: "casa", goals_for: null, goals_against: null, result: "", project_id: "p1", side: "home" }] });
    const bs = blocks({ doc: d, computed: { ...c, shapes: { p1: anon } }, images: {}, setPieces: null, today: "2026-11-14" });
    expect(bs.some((b) => b.type === "band" && b.text.startsWith("AS Roma – Team B"))).toBe(true);
  });
});

type ComposeInputPieces = Parameters<typeof blocks>[0]["setPieces"];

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
    // Means 5 / 2.5 in the box and at its edge: 5 + 3 + 1, never 5 + 3 + 2 (each rounded alone made 10).
    expect(corner?.kind === "table" && corner.rows.find((r) => r.label === "LIMITE AREA")?.cells).toEqual(["3", "2"]);
    expect(corner?.kind === "table" && corner.rows.find((r) => r.label === "COPERTURA")?.cells).toEqual(["1", "1"]);
    expect(sp.for.find((i) => i.id === "corner_takers")).toMatchObject({ text: "21 DYBALA (Sx) / 11 DOVBYK" });
    expect(sp.for.find((i) => i.id === "penalties")).toMatchObject({ text: "21 DYBALA (Sx)" });
    const against = sp.against.find((i) => i.id === "corner_against");
    expect(against?.kind === "table" && against.rows.find((r) => r.label === "A UOMO")?.cells).toEqual(["", "1"]);
    expect(jumpers(squad)).toEqual(["5 NDICKA (192)", "11 DOVBYK (189)", "21 DYBALA (177)"]);
    expect(deliveries(plays, true).left).toEqual({ total: 2, primo_palo: 1, corto: 1 });
    expect(setPlaysOf([]).plays).toEqual([]);
  });
});

describe("palle inattive: conti coerenti", () => {
  it("saltatori + limite + copertura fanno sempre 9", () => {
    for (let box = 0; box <= 9; box += 0.25) {
      for (let edge = 0; edge <= 5; edge += 0.25) {
        const s = splitNine(box, edge)!;
        expect(s[0] + s[1] + s[2]).toBe(9);
        expect(Math.min(...s)).toBeGreaterThanOrEqual(0);
      }
    }
    expect(splitNine(4.5, 2.5)).toEqual([5, 2, 2]);
    expect(splitNine(null, 2)).toBeNull();
  });

  it("una punizione di lato ignoto non è laterale (né centrale)", () => {
    const kick = (side: 0 | 1 | 2 | null): SetPlay => ({ kind: "punizione", own: false, side, zone: "centro", attBox: 5, attEdge: 1, defBox: 8, defEdge: 2, marking: "zona" });
    const zona = (plays: SetPlay[]) => {
      const t = defaultSetPieces({ plays, tags: [] }, [], []).against.find((i) => i.id === "fk_lateral");
      return t?.kind === "table" ? t.rows.find((r) => r.label === "A ZONA")?.cells[0] : undefined;
    };
    expect(zona([kick(0), kick(2)])).toBe("2");
    expect(zona([kick(0), kick(null), kick(null)])).toBe("1");
    expect(zona([kick(null), kick(1)])).toBe("");
  });
});

describe("etichette delle formazioni", () => {
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
    Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.01 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 0.01;

  it("giocatori vicini: le etichette non si coprono tra loro né coprono le maglie degli altri", () => {
    // Three midfielders 60 px apart with labels 120 px wide: under each shirt they would cover each other.
    const boxes: LabelBox[] = [200, 260, 320].map((x) => ({ ax: x, ay: 300, rx: 20, ry: 18, w: 120, h: 22 }));
    boxes.push({ ax: 260, ay: 345, rx: 20, ry: 18, w: 110, h: 22 });
    const placed = placeLabels(boxes, { x0: 0, y0: 0, x1: 520, y1: 700 });
    const labels = placed.map((p, k) => ({ x: p.x, y: p.y, w: boxes[k].w, h: boxes[k].h }));
    const shirts = boxes.map((b) => ({ x: b.ax, y: b.ay, w: 2 * b.rx, h: 2 * b.ry }));
    for (let i = 0; i < labels.length; i++) {
      expect(placed[i].overlaps).toBe(false);
      for (let j = 0; j < labels.length; j++) {
        if (i !== j) expect(overlap(labels[i], labels[j])).toBe(false);
        if (i !== j) expect(overlap(labels[i], shirts[j])).toBe(false);
      }
    }
    expect(placed.some((p) => p.leader)).toBe(true);
  });

  it("un giocatore solo ha l'etichetta sotto la maglia, e al bordo resta dentro il campo", () => {
    const [p] = placeLabels([{ ax: 100, ay: 100, rx: 20, ry: 18, w: 80, h: 20 }], { x0: 0, y0: 0, x1: 500, y1: 500 });
    expect(p).toMatchObject({ x: 100, leader: false, overlaps: false });
    expect(p.y).toBeGreaterThan(118);
    const [edge] = placeLabels([{ ax: 10, ay: 100, rx: 20, ry: 18, w: 120, h: 20 }], { x0: 0, y0: 0, x1: 500, y1: 500 });
    expect(edge.x - 60).toBeGreaterThanOrEqual(0);
  });
});

describe("composizione dei blocchi", () => {
  it("copertina, intestazione e le sezioni del modello, senza quelle vuote", () => {
    const d = doc();
    const bs = blocks({ doc: d, computed: null, images: { logo: "data:image/png;base64,AA" }, setPieces: defaultSetPieces({ plays: [], tags: [] }, d.squad!, []), today: "2026-11-14" });
    expect(types(bs).slice(0, 3)).toEqual(["header", "cover", "section"]);
    const cover = bs[1] as Extract<ReportBlock, { type: "cover" }>;
    expect(cover).toMatchObject({ matchday: "12ª Giornata", season: "Stagione 2026-27", team: "AS Roma", competition: "Serie A" });
    expect(cover.when).toBe("Sab 21 nov · 18:00");
    expect(cover.sections.map((s) => s.label)).toEqual(["1 – ROSA E STATISTICHE", "2 – TEAM OVERVIEW", "3 – RISULTATI E NUMERI", "4 – FORMAZIONI SCHIERATE"]);
    const sections = flat(bs).filter((b): b is Extract<ReportBlock, { type: "section" }> => b.type === "section").map((b) => b.text);
    expect(sections[0]).toBe("1 - LA ROSA – 2026-27");
    expect(sections).toContain("3 - RISULTATI E NUMERI");
    expect(sections).toContain("4 - FORMAZIONI");
    expect(sections.some((s) => s.includes("ANALISI DATI"))).toBe(false);
    expect(flat(bs).some((b) => b.type === "band" && b.text === "AS Roma – Genoa 2-1")).toBe(true);
    expect(flat(bs).some((b) => b.type === "fields" && b.items.some((f) => f.label === "Marcatori" && f.text.includes("Dovbyk")))).toBe(true);
    // Substitutions with a real arrow.
    expect(flat(bs).some((b) => b.type === "fields" && b.items.some((f) => f.label === "Cambi" && f.text.includes("Shomurodov → Dovbyk")))).toBe(true);
    expect(JSON.stringify(bs)).not.toContain("->");
    const header = bs[0] as Extract<ReportBlock, { type: "header" }>;
    expect(header.home).toBe("Parma");
    expect(header.lines[0]).toBe("Stagione 2026-27 · Serie A – 12ª giornata");
    // Without pre-analysis: the ESPN formation, said so.
    expect(bs.some((b) => b.type === "columns" && JSON.stringify(b).includes("formazione iniziale ESPN"))).toBe(true);
  });

  it("palle inattive corte: seguono l'ultima gara se c'è spazio, lunghe su una pagina nuova", () => {
    const d = doc({ comments: {} });
    const penalty = { for: [{ kind: "text" as const, id: "penalties", title: "Rigoristi", text: "10 ZACCAGNI" }], against: [] };
    const breakBefore = (setPieces: ComposeInputPieces, images = {}) => {
      const bs = blocks({ doc: { ...d, set_pieces: setPieces }, computed: null, images, setPieces, today: "2026-11-14" });
      const at = bs.findIndex((b) => b.type === "section" && /PALLE INATTIVE/.test(b.text));
      return bs[at - 1];
    };
    expect(breakBefore(penalty)).toEqual({ type: "pagebreak", room: 90 });
    const many = { for: Array.from({ length: 7 }, (_, i) => ({ ...penalty.for[0], id: `t${i}` })), against: [] };
    expect(breakBefore(many)).toEqual({ type: "pagebreak" });
    expect(breakBefore(penalty, { corner_left: "data:x" })).toEqual({ type: "pagebreak" });
  });

  it("niente riquadri vuoti: sezioni, mappe, righe e campi senza dati restano fuori", () => {
    const d = doc({ overview: { ...doc().overview!, injured: "", suspended: "", doubts: "Dybala" }, comments: {} });
    const zero = { kind: "table" as const, id: "corner_against", title: "CORNER", columns: ["Da sinistra"], rows: [{ label: "A UOMO", cells: [""] }, { label: "LETTI", cells: ["0"] }] };
    const some = { ...zero, id: "corner", title: "Corner a favore", rows: [{ label: "A UOMO", cells: [" "] }, { label: "LETTI", cells: ["3"] }] };
    const only = { for: [{ kind: "text" as const, id: "jumpers", title: "Saltatori", text: "5 NDICKA (192)" }], against: [zero] };
    // The suggested jumpers alone do not make a section; written by the analyst, they do.
    expect(printedSections({ doc: d, computed: null, setPieces: only })).toEqual(["rosa", "overview", "numeri", "formazioni"]);
    expect(printedSections({ doc: { ...d, set_pieces: only }, computed: null, setPieces: only })).toContain("inattive");
    expect(printedSections({ doc: { ...d, comments: { cross: "Tanti cross da destra." } }, computed: null, setPieces: null })).toContain("dati");
    const bs = flat(blocks({ doc: d, computed: null, images: {}, setPieces: { for: [some], against: [zero] }, today: "2026-11-14" }));
    const grids = bs.filter((b): b is Extract<ReportBlock, { type: "table" }> => b.type === "table" && b.style === "grid");
    expect(grids.map((t) => t.rows)).toEqual([[["LETTI", "3"]]]);
    expect(bs.some((b) => b.type === "heading" && b.text === "CONTRO")).toBe(false);
    const labels = bs.flatMap((b) => (b.type === "fields" ? b.items.map((f) => f.label) : []));
    expect(labels).toContain("Dubbi");
    expect(labels).not.toContain("Infortunati");
    expect(JSON.stringify(bs)).not.toMatch(/Nessun episodio|Nessun dato/);
  });

  it("le sezioni tolte non entrano; commenti sotto i blocchi", () => {
    const d = doc({ sections: { rosa: true, overview: false, numeri: false, dati: false, formazioni: false, inattive: false, clip: false, momenti: false }, comments: { rosa: "Rosa giovane." } });
    const bs = blocks({ doc: d, computed: null, images: {}, setPieces: null, today: "2026-11-14" });
    const sections = bs.filter((b) => b.type === "section");
    expect(sections).toHaveLength(1);
    expect(bs).toContainEqual({ type: "comment", text: "Rosa giovane.", ref: "comment:rosa" });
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

  it("la colonna del piede c'è solo se qualcuno ce l'ha", () => {
    const t = squadTable([row("Che Adams", { foot: "" })], "2026-11-22") as Extract<ReportBlock, { type: "table" }>;
    expect(t.columns).not.toContain("Piede");
    expect(t.rows[0]).toHaveLength(t.columns.length);
    expect(t.widths!.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 1);
  });

  it("colonne senza dati fuori: mai 0,00 per tutti né colonne vuote (R1)", () => {
    const t = squadTable([row("Noslin", { apps: 15, goals: 3, minutes: 900 }), row("Zaccagni", { apps: 14, goals: 3, minutes: 800 })], "2026-11-22") as Extract<ReportBlock, { type: "table" }>;
    expect(t.columns).toEqual(["#", "Giocatori", "Pres", "Gol", "Min"]);
    expect(t.rows[0]).toHaveLength(5);
    expect(t.widths!.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 5);
    const some = squadTable([row("Noslin", { apps: 15, goals: 3, minutes: 900, shots: 9 }), row("Zaccagni", { apps: 14, minutes: 800 })], "2026-11-22") as Extract<ReportBlock, { type: "table" }>;
    expect(some.columns).toContain("Tiri p90");
    expect(some.columns).not.toContain("Assist p90");
  });

  it("marcatori con autogol e rigori; intestazione senza prossima partita", () => {
    const s = sheet();
    s.goals.push({ minute: "80'", player: "Avversario 3", side: "home", own: true, penalty: false });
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

// A7: the PDF stays the same for the same data. Written before A7 touched compose; the preview-only placeholders
// must never reach these blocks.
describe("blocchi dell'export (istantanea)", () => {
  it("report di prova completo", () => {
    const d = doc({ comments: { rosa: "Rosa giovane.", overview: "Pressa alto.", formazioni: "Sempre 4-3-3." }, notes: "Da rivedere i cross." });
    const sps = defaultSetPieces({ plays: [], tags: [] }, d.squad!, []);
    expect(blocks({ doc: d, computed: null, images: { logo: "data:image/png;base64,AA" }, setPieces: sps, today: "2026-11-14" })).toMatchSnapshot();
  });
  it("report senza commenti né note", () => {
    const d = doc({ comments: {}, notes: "" });
    expect(blocks({ doc: d, computed: null, images: {}, setPieces: null, today: "2026-11-14" })).toMatchSnapshot();
  });
});

describe("segnaposto dell'anteprima (A7)", () => {
  const flatAll = (bs: ReportBlock[]): ReportBlock[] => bs.flatMap((b) => (b.type === "columns" ? [b, ...b.items.flatMap(flatAll)] : b.type === "box" ? [b, ...flatAll(b.items)] : [b]));
  it("solo con l'opzione: commenti e note vuoti diventano righe da cliccare, mai nell'export", () => {
    const d = doc({ comments: { rosa: "Rosa giovane." }, notes: "" });
    const input = { doc: d, computed: null, images: {}, setPieces: null, today: "2026-11-14" };
    const plain = flatAll(blocks(input));
    expect(plain.some((b) => b.type === "comment" && b.placeholder)).toBe(false);
    const shown = flatAll(blocks(input, { placeholders: true }));
    const refs = shown.filter((b) => b.type === "comment" && b.placeholder).map((b) => b.ref);
    expect(refs).toContain("comment:overview");
    expect(refs).toContain("comment:formazioni");
    expect(refs).toContain("field:note:notes");
    expect(refs).not.toContain("comment:rosa");
    expect(shown.some((b) => b.type === "note" && b.ref === "field:overview:slots")).toBe(true);
    // The export after a preview is still the plain one (the option does not stay on).
    expect(flatAll(blocks(input))).toEqual(plain);
  });
});
