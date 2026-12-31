import { describe, expect, it } from "vitest";
import type { Player } from "../api/types";
import { applySubstitutions, drawnAttack, intoLines, lineupsCollapsed, formationChoices, placesFit, inkOn, layoutLineup, matchClock, substitutionsDone, substitutionsOf, parseFormation, parsePos, shortName } from "./lineupLayout";

const p = (id: string, number: number, name: string, role: string, pos: string, starter = true): Player => ({
  id, team: "home", number, name, role, starter, position: 0, pos,
});

// Frosinone 4-2-3-1 as ESPN gives it (positions and names from the cached match).
const frosinone: Player[] = [
  p("gk", 1, "Lorenzo Palmisani", "P", "G"),
  p("cdl", 2, "Giorgio Cittadini", "D", "CD-L"),
  p("cdr", 3, "Gabriele Calvani", "D", "CD-R"),
  p("lb", 79, "Gabriele Bracaglia", "D", "LB"),
  p("rb", 20, "Anthony Oyono", "D", "RB"),
  p("am", 10, "Romano Schmid", "C", "AM"),
  p("lm", 73, "Patrizio Masini", "C", "LM"),
  p("rm", 14, "Giacomo Calo", "C", "RM"),
  p("f", 9, "Antonio Raimondo", "A", "F"),
  p("aml", 17, "Giorgi Kvernadze", "C", "AM-L"),
  p("amr", 7, "Farès Ghedjemis", "C", "AM-R"),
  p("sub", 30, "Panchinaro", "C", "SUB", false),
];

describe("posizioni ESPN", () => {
  it("separa base e lato (L = sinistra, vista dall'attacco)", () => {
    expect(parsePos("CD-L")).toEqual({ base: "CD", side: -1 });
    expect(parsePos("RB")).toEqual({ base: "RB", side: 2 });
    expect(parsePos("CM")).toEqual({ base: "CM", side: 0 });
  });

  it("legge la formazione e scarta quelle non valide", () => {
    expect(parseFormation("4-2-3-1")).toEqual([4, 2, 3, 1]);
    expect(parseFormation("")).toBeNull();
    expect(parseFormation("4-x-2")).toBeNull();
  });

  it("il nome in campo è l'ultima parola", () => {
    expect(shortName("Leo Østigard")).toBe("Østigard");
    expect(shortName("Ghedjemis")).toBe("Ghedjemis");
  });
});

describe("disposizione in campo", () => {
  it("un portiere sulla sua linea e 4-2-3-1 con le linee dalla difesa in avanti", () => {
    const { spots, defendsLeft, formation } = layoutLineup(frosinone, "4-2-3-1", true);
    expect(formation).toBe("4-2-3-1");
    expect(defendsLeft).toBe(true);
    expect(spots).toHaveLength(11);
    const at = (id: string) => spots.find((s) => s.player.id === id)!;
    expect(at("gk").x).toBeLessThan(0.1);
    // Difesa più indietro dell'attacco, sempre nella metà campo propria.
    expect(at("cdl").x).toBeLessThan(at("am").x);
    expect(at("f").x).toBeGreaterThan(at("am").x);
    expect(at("f").x).toBeLessThanOrEqual(0.5);
    // Il lato sinistro dell'attacco (CD-L, AM-L) è in alto quando la squadra attacca a destra.
    expect(at("cdl").y).toBeLessThan(at("cdr").y);
    expect(at("aml").y).toBeLessThan(at("amr").y);
    expect(at("lb").y).toBeLessThan(at("rb").y);
  });

  it("a metà campo il quadro si ribalta: la squadra difende l'altra porta", () => {
    const first = layoutLineup(frosinone, "4-2-3-1", true);
    const second = layoutLineup(frosinone, "4-2-3-1", false);
    expect(second.defendsLeft).toBe(false);
    const gk1 = first.spots.find((s) => s.player.id === "gk")!;
    const gk2 = second.spots.find((s) => s.player.id === "gk")!;
    expect(gk1.x + gk2.x).toBeCloseTo(1, 6);
    // Stesso giocatore, lato opposto, e il terzino sinistro passa in basso.
    const cdl1 = first.spots.find((s) => s.player.id === "cdl")!;
    const cdl2 = second.spots.find((s) => s.player.id === "cdl")!;
    expect(cdl2.x).toBeCloseTo(1 - cdl1.x, 6);
    expect(cdl2.y).toBeCloseTo(1 - cdl1.y, 6);
  });

  it("senza formazione la disposizione viene dai ruoli", () => {
    const { formation, spots } = layoutLineup(frosinone, "", true);
    expect(formation).toBe("4-5-1");
    expect(spots).toHaveLength(11);
  });

  it("escludi le riserve", () => {
    const { spots } = layoutLineup(frosinone, "4-2-3-1", true);
    expect(spots.some((s) => s.player.name === "Panchinaro")).toBe(false);
  });
});

describe("schieramenti veri da ESPN", () => {
  const lines = (players: Player[], formation: string) => {
    const { spots } = layoutLineup(players, formation, true);
    const xs = new Map(spots.map((s) => [s.player.id, s]));
    return { at: (id: string) => xs.get(id)! };
  };

  it("Frosinone 4-2-3-1: LM e RM sono i due mediani, dietro ai tre trequartisti", () => {
    const { at } = lines(frosinone, "4-2-3-1");
    expect(at("lm").x).toBeCloseTo(at("rm").x, 6);
    for (const am of ["am", "aml", "amr"]) expect(at(am).x).toBeGreaterThan(at("lm").x);
    expect(at("cdl").x).toBeLessThan(at("lm").x);
    expect(at("f").x).toBeGreaterThan(at("am").x);
    // Dall'alto al basso, attaccando a destra: terzino sinistro, centrali, terzino destro.
    expect(at("lb").y).toBeLessThan(at("cdl").y);
    expect(at("cdl").y).toBeLessThan(at("cdr").y);
    expect(at("cdr").y).toBeLessThan(at("rb").y);
    expect(at("aml").y).toBeLessThan(at("am").y);
    expect(at("am").y).toBeLessThan(at("amr").y);
  });

  it("3-4-2-1: la punta è F, i due CF le stanno dietro", () => {
    const team = [
      p("gk", 1, "Portiere", "P", "G"), p("c", 5, "Centrale", "D", "CD"), p("cl", 4, "Sinistro", "D", "CD-L"), p("cr", 6, "Destro", "D", "CD-R"),
      p("lm", 3, "Quinto S", "C", "LM"), p("rm", 2, "Quinto D", "C", "RM"), p("ml", 8, "Mezz S", "C", "CM-L"), p("mr", 7, "Mezz D", "C", "CM-R"),
      p("cfl", 11, "Tre S", "A", "CF-L"), p("cfr", 10, "Tre D", "A", "CF-R"), p("f", 9, "Punta", "A", "F"),
    ];
    const { at } = lines(team, "3-4-2-1");
    expect(at("cfl").x).toBeCloseTo(at("cfr").x, 6);
    expect(at("f").x).toBeGreaterThan(at("cfl").x);
    expect(at("f").y).toBeCloseTo(0.5, 6);
    expect(at("lm").y).toBeLessThan(at("ml").y);
    expect(at("ml").y).toBeLessThan(at("mr").y);
    expect(at("mr").y).toBeLessThan(at("rm").y);
  });

  it("3-5-2 con AM: i mediani più bassi, il trequartista più alto, sulla stessa linea", () => {
    const team = [
      p("gk", 1, "Portiere", "P", "G"), p("c", 5, "Centrale", "D", "CD"), p("cl", 4, "Sinistro", "D", "CD-L"), p("cr", 6, "Destro", "D", "CD-R"),
      p("lm", 3, "Quinto S", "C", "LM"), p("rm", 2, "Quinto D", "C", "RM"), p("ml", 8, "Mezz S", "C", "CM-L"), p("mr", 7, "Mezz D", "C", "CM-R"), p("am", 11, "Tre", "C", "AM"),
      p("cfl", 9, "Punta S", "A", "CF-L"), p("cfr", 10, "Punta D", "A", "CF-R"),
    ];
    const { at } = lines(team, "3-5-2");
    expect(at("ml").x).toBeLessThan(at("lm").x);
    expect(at("am").x).toBeGreaterThan(at("lm").x);
    expect(at("am").y).toBeCloseTo(0.5, 6);
  });

  it("le due squadre restano ognuna nella sua metà", () => {
    const left = layoutLineup(frosinone, "4-2-3-1", true).spots;
    const right = layoutLineup(frosinone, "4-2-3-1", false).spots;
    expect(Math.max(...left.map((s) => s.x))).toBeLessThan(0.5);
    expect(Math.min(...right.map((s) => s.x))).toBeGreaterThan(0.5);
  });

  it("il numero resta leggibile su ogni colore di maglia", () => {
    expect(inkOn("#f5ec00")).toBe("#10151a");
    expect(inkOn("#669c35")).toBe("#10151a");
    expect(inkOn("#0a2a66")).toBe("#ffffff");
  });

  it("il cognome tiene la particella", () => {
    expect(shortName("Charles De Ketelaere")).toBe("De Ketelaere");
    expect(shortName("Ignace van der Brempt")).toBe("Van der Brempt");
    expect(shortName("Duje Caleta-Car")).toBe("Caleta-Car");
  });
});

describe("metà campo in base al tempo", () => {
  it("la squadra che attacca a destra nel 1° tempo attacca a sinistra nel 2°", () => {
    expect(drawnAttack("right", false, false)).toBe(true);
    expect(drawnAttack("right", true, false)).toBe(false);
    expect(drawnAttack("left", true, false)).toBe(true);
  });

  it("con «attacca sempre a destra» il quadro non cambia", () => {
    expect(drawnAttack("left", true, true)).toBe(true);
    expect(drawnAttack("right", true, true)).toBe(true);
  });
});

describe("linee con giocatori della stessa profondità", () => {
  // A 3-5-2 whose wing-backs ESPN calls full-backs (LB / RB): five players at the depth of a defender.
  const wingBacks: Player[] = [
    p("gk", 1, "Portiere", "P", "G"),
    p("rb", 2, "Esterno destro", "D", "RB"), p("cdr", 3, "Centrale destro", "D", "CD-R"), p("cd", 4, "Centrale", "D", "CD"),
    p("cdl", 5, "Centrale sinistro", "D", "CD-L"), p("lb", 6, "Esterno sinistro", "D", "LB"),
    p("cmr", 7, "Mezzala destra", "C", "CM-R"), p("cm", 8, "Regista", "C", "CM"), p("cml", 10, "Mezzala sinistra", "C", "CM-L"),
    p("fr", 9, "Punta destra", "A", "F-R"), p("fl", 11, "Punta sinistra", "A", "F-L"),
  ];

  it("i centrali restano in difesa, gli esterni salgono a centrocampo", () => {
    const lu = layoutLineup(wingBacks, "3-5-2", true);
    const x = (id: string) => lu.spots.find((s) => s.player.id === id)!.x;
    for (const id of ["cdl", "cd", "cdr"]) expect(x(id)).toBeCloseTo(x("cd"));
    expect(x("lb")).toBeGreaterThan(x("cd") + 0.1);
    expect(x("rb")).toBeGreaterThan(x("cd") + 0.1);
    // Across the midfield line, left to right: wing-back, the three midfielders, wing-back.
    const mid = lu.spots.filter((s) => Math.abs(s.x - x("cm")) < 0.06).sort((a, b) => a.y - b.y).map((s) => s.player.id);
    expect(mid).toEqual(["lb", "cml", "cm", "cmr", "rb"]);
  });

  it("senza parità le linee non cambiano", () => {
    const outfield = frosinone.filter((q) => q.starter && q.pos !== "G");
    const sorted = [...outfield].sort((a, b) => a.id.localeCompare(b.id));
    expect(intoLines(sorted, [11])).toEqual(sorted);
    expect(layoutLineup(frosinone, "4-2-3-1", true).spots.map((s) => s.player.id)).toEqual(["gk", "lb", "cdl", "cdr", "rb", "lm", "rm", "aml", "am", "amr", "f"]);
  });
});

describe("4-3-3 con le ali LF / RF", () => {
  // Lazio a Torino (28/11/2026) come la dà ESPN: mezzali LM / RM, ali LF / RF.
  const lazio: Player[] = [
    p("gk", 35, "Christos Mandas", "P", "G"),
    p("cdl", 25, "Oliver Provstgaard", "D", "CD-L"), p("cdr", 5, "Danilho Doekhi", "D", "CD-R"),
    p("lb", 23, "Alfonso Pedraza", "D", "LB"), p("rb", 15, "Romano Floriani", "D", "RB"),
    p("cm", 21, "Reda Belahyane", "C", "CM"), p("lm", 7, "Fisayo Dele-Bashiru", "C", "LM"), p("rm", 16, "Davide Frattesi", "C", "RM"),
    p("f", 14, "Tijjani Noslin", "A", "F"), p("lf", 10, "Mattia Zaccagni", "", "LF"), p("rf", 11, "Gustav Isaksen", "", "RF"),
  ];

  it("le ali stanno davanti, ai lati della punta; le mezzali a centrocampo", () => {
    const lu = layoutLineup(lazio, "4-3-3", true);
    const at = (id: string) => lu.spots.find((s) => s.player.id === id)!;
    const line = (ids: string[]) => ids.map((id) => at(id).x);
    const [mid, front] = [line(["lm", "cm", "rm"]), line(["lf", "f", "rf"])];
    expect(Math.max(...mid)).toBeLessThan(Math.min(...front));
    // Left to right as the team attacks (attacking right: the team's left is at the top, small y).
    expect(at("lf").y).toBeLessThan(at("f").y);
    expect(at("f").y).toBeLessThan(at("rf").y);
    expect(at("lm").y).toBeLessThan(at("cm").y);
    expect(at("cm").y).toBeLessThan(at("rm").y);
    expect(parsePos("LF").side).toBe(-2);
    expect(parsePos("RF").side).toBe(2);
  });
});

describe("cambi", () => {
  const event = (players: string[], period: number, seconds: number, minute: string, side: "home" | "away" = "home", kind: "cambio" | "gol" = "cambio") =>
    ({ source: "key" as const, kind, period, seconds, minute, side, text: "", players });
  const bench = [p("z", 74, "Omar Fayed", "D", "CD-L", false), p("y", 16, "Matteo Cichèlla", "C", "RM", false)];
  const roster = [...frosinone, ...bench];
  const spots = layoutLineup(roster, "4-2-3-1", true).spots;

  it("tiene solo i cambi e li mette in ordine", () => {
    const subs = substitutionsOf([event(["B", "C"], 2, 900, "60'"), event(["X"], 2, 10, "46'"), event(["A", "B"], 1, 100, "2'"), event(["G", "H"], 2, 1, "46'", "home", "gol")]);
    expect(subs.map((s) => s.minute)).toEqual(["2'", "60'"]);
  });

  it("il subentrato prende il posto di chi esce, qualunque sia l'ordine dei nomi", () => {
    const first = substitutionsOf([event(["Omar Fayed", "Giorgio Cittadini"], 2, 100, "47'")]);
    const swapped = substitutionsOf([event(["Giorgio Cittadini", "Omar Fayed"], 2, 100, "47'")]);
    for (const subs of [first, swapped]) {
      const after = applySubstitutions(spots, roster, subs);
      const spot = after.find((s) => s.player.id === "z")!;
      const was = spots.find((s) => s.player.id === "cdl")!;
      expect([spot.x, spot.y]).toEqual([was.x, was.y]);
      expect(spot.sub).toEqual({ minute: "47'", out: was.player });
      expect(after.some((s) => s.player.id === "cdl")).toBe(false);
      expect(after).toHaveLength(11);
    }
  });

  it("riconosce i nomi anche con gli accenti diversi e ignora quelli non in rosa", () => {
    const subs = substitutionsOf([event(["Matteo Cichella", "Giacomo Calò"], 2, 100, "47'"), event(["Sconosciuto", "Antonio Raimondo"], 2, 200, "49'")]);
    const after = applySubstitutions(spots, roster, subs);
    expect(after.some((s) => s.player.id === "y")).toBe(true);
    expect(after.some((s) => s.player.id === "f")).toBe(true);
  });

  it("un subentrato può essere sostituito a sua volta", () => {
    const subs = substitutionsOf([event(["Omar Fayed", "Giorgio Cittadini"], 2, 100, "47'"), event(["Matteo Cichèlla", "Omar Fayed"], 2, 200, "49'")]);
    const spot = applySubstitutions(spots, roster, subs).find((s) => s.player.id === "y")!;
    expect(spot.sub!.out.id).toBe("z");
  });

  it("segue il tempo del video, e tornando indietro il cambio si annulla", () => {
    const whole = { part: "ALTRO" as const, kickoff_offset: 3, second_half: 2784 };
    const subs = substitutionsOf([event(["A", "B"], 1, 600, "10'"), event(["C", "D"], 2, 750, "58'")]);
    expect(substitutionsDone(subs, matchClock(whole, 602))).toBe(0);
    expect(substitutionsDone(subs, matchClock(whole, 603))).toBe(1);
    expect(substitutionsDone(subs, matchClock(whole, 3533))).toBe(1);
    expect(substitutionsDone(subs, matchClock(whole, 3534))).toBe(2);
    expect(substitutionsDone(subs, matchClock(whole, 100))).toBe(0);
  });

  it("nel video del solo 2° tempo valgono anche i cambi del 1°, senza inizio segnato nessuno", () => {
    const subs = substitutionsOf([event(["A", "B"], 1, 600, "10'")]);
    expect(substitutionsDone(subs, matchClock({ part: "2T", kickoff_offset: 20, second_half: null }, 0))).toBe(1);
    expect(substitutionsDone(subs, matchClock({ part: "2T", kickoff_offset: null, second_half: null }, 500))).toBe(0);
  });
});

describe("posti in campo da FotMob", () => {
  const places: Record<string, [number, number]> = {
    gk: [0.1, 0.5], rb: [0.29, 0.88], cdr: [0.29, 0.62], cdl: [0.29, 0.38], lb: [0.29, 0.12], rm: [0.48, 0.3], lm: [0.48, 0.7],
    amr: [0.68, 0.84], am: [0.68, 0.5], aml: [0.68, 0.16], f: [0.87, 0.5],
  };
  const placed = frosinone.map((x) => (places[x.id] ? { ...x, slot_x: places[x.id][0], slot_y: places[x.id][1] } : x));

  it("usa i posti così come sono, nella metà giusta e ribaltati nell'altra", () => {
    const right = layoutLineup(placed, "4-2-3-1", true, true);
    const at = (id: string) => right.spots.find((s) => s.player.id === id)!;
    expect(at("lb").y).toBeCloseTo(0.12, 6);
    expect(at("rm").y).toBeCloseTo(0.3, 6);
    expect(at("gk").x).toBeLessThan(at("cdl").x);
    expect(at("f").x).toBeGreaterThan(at("am").x);
    expect(Math.max(...right.spots.map((s) => s.x))).toBeLessThan(0.5);
    const left = layoutLineup(placed, "4-2-3-1", false, true);
    const lb = left.spots.find((s) => s.player.id === "lb")!;
    expect(lb.x).toBeCloseTo(1 - at("lb").x, 6);
    expect(lb.y).toBeCloseTo(1 - at("lb").y, 6);
  });

  it("le linee vicine hanno il nome su lati opposti", () => {
    const { spots } = layoutLineup(placed, "4-2-3-1", true, true);
    const front = (id: string) => spots.find((s) => s.player.id === id)!.front;
    expect([front("f"), front("am"), front("lm"), front("cdl")]).toEqual([0, 1, 2, 3]);
  });

  it("se manca anche un solo posto torna allo schieramento dalle posizioni", () => {
    const partial = placed.map((x) => (x.id === "am" ? { ...x, slot_x: null, slot_y: null } : x));
    const free = layoutLineup(partial, "4-2-3-1", true, true);
    expect(free.spots.find((s) => s.player.id === "lb")!.y).toBe(layoutLineup(frosinone, "4-2-3-1", true).spots.find((s) => s.player.id === "lb")!.y);
  });

  it("segnala la scelta solo quando le fonti non concordano", () => {
    const agree = JSON.stringify({ home: { espn: "4-2-3-1", fotmob: "4-2-3-1" } });
    expect(formationChoices(agree, "home")).toEqual([]);
    const differ = JSON.stringify({ away: { espn: "4-3-3", fotmob: "4-2-3-1" } });
    expect(formationChoices(differ, "away")).toEqual([{ formation: "4-3-3", sources: ["ESPN"] }, { formation: "4-2-3-1", sources: ["FotMob"] }]);
    expect(formationChoices("rotto", "away")).toEqual([]);
  });

  it("i posti valgono solo col modulo della fonte che li ha dati", () => {
    const differ = JSON.stringify({ away: { espn: "4-3-3", fotmob: "4-2-3-1" } });
    expect(placesFit(differ, "away", "4-2-3-1")).toBe(true);
    expect(placesFit(differ, "away", "4-3-3")).toBe(false);
  });
});

describe("lineupsCollapsed", () => {
  it("follows the analyst's last choice, whatever the window", () => {
    expect(lineupsCollapsed("1", 1200)).toBe(true);
    expect(lineupsCollapsed("0", 700)).toBe(false);
  });
  it("starts closed under 900 px of height when nothing was chosen", () => {
    expect(lineupsCollapsed(null, 720)).toBe(true);
    expect(lineupsCollapsed(null, 899)).toBe(true);
    expect(lineupsCollapsed(null, 900)).toBe(false);
    expect(lineupsCollapsed("altro", 1050)).toBe(false);
  });
});
