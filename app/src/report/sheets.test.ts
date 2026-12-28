import { describe, expect, it } from "vitest";
import type { MatchSheet, Player, ReportBlock, ReportDoc, ReportMatch, TeamSide } from "../api/types";
import { FORMATIONS } from "../editor/lineupCard";
import { blocks } from "./compose";
import { finalLineup, matchShapes, probableXI, roleOf, placeRole } from "./formations";
import { normalizeDoc } from "./model";
import { alwaysStarters, backLines, drawingOrder, emptySheet, keepEdited, lineupRows, placePlayer, positionsFor, setSheetFormation, sheetFromRoster, starters } from "./sheets";

const PROJECT = { home_name: "Torino", away_name: "Lazio", home_formation: "3-5-2", away_formation: "" };
const ROLES = ["P", "D", "D", "D", "C", "C", "C", "C", "C", "A", "A"];

function roster(team: TeamSide, prefix: string): Player[] {
  const rows: Player[] = ROLES.map((role, k) => ({ id: `${team}${k}`, team, number: k + 1, name: `${prefix} Uno${k}`, role, starter: true, position: k, minutes: 90 }));
  rows[9] = { ...rows[9], minutes: 57, sub_out: 58 };
  rows.push({ id: `${team}11`, team, number: 20, name: `${prefix} Entrato`, role: "A", starter: false, position: 11, sub_in: 58, minutes: 33 });
  return rows;
}
const both = [...roster("home", "Toro"), ...roster("away", "Lazio")];
const sheet = (): MatchSheet => sheetFromRoster(PROJECT, both, "home")!;
const match = (date: string, s: MatchSheet | null, extra: Partial<ReportMatch> = {}): ReportMatch =>
  ({ date, opponent: "Lazio", venue: "casa", goals_for: 1, goals_against: 0, result: "V", sheet: s, ...extra });

const flat = (bs: ReportBlock[]): ReportBlock[] => bs.flatMap((b) => [b, ...(b.type === "columns" ? b.items.flatMap(flat) : [])]);
const report = (matches: ReportMatch[], over: Partial<ReportDoc> = {}) =>
  normalizeDoc({ id: "r", name: "", team: "Torino", league: "Serie A", season: 0, source_team: "", matches, warnings: [], sources: [], summary: null, summary_at: null, notes: "", ...over } as ReportDoc);

describe("distinte senza ESPN", () => {
  it("dalla rosa della gara: titolari, moduli, cambi abbinati per minuto", () => {
    const s = sheet();
    expect(s).toMatchObject({ home: "Torino", away: "Lazio", side: "home", formation: "3-5-2", opp_formation: "3-5-2", source: "rosa" });
    expect(starters(s)).toHaveLength(11);
    expect(s.subs[0]).toEqual({ minute: "58'", side: "home", in: "Toro Entrato", out: "Toro Uno9", period: 2, seconds: 720 });
    expect(sheetFromRoster(PROJECT, both.slice(0, 5), "home")).toBeNull();
    expect(sheetFromRoster(PROJECT, [], "away")).toBeNull();
    // It is drawn like ESPN's, and the final line-up has who came on in the place of who went off.
    expect(matchShapes(s, [], []).stretches).toHaveLength(2);
    const end = finalLineup(s);
    expect(end).toHaveLength(11);
    expect(end.filter((p) => p.changed).map((p) => p.name)).toEqual(["Toro Entrato"]);
  });

  it("ogni modulo offerto ha undici posti, una linea dopo l'altra", () => {
    for (const f of FORMATIONS) {
      const pos = positionsFor(f)!;
      expect(pos, f).toHaveLength(11);
      expect(pos[0]).toBe("G");
      const s = emptySheet({ venue: "trasferta", opponent: "Lazio" }, "Torino", f);
      expect(s).toMatchObject({ side: "away", home: "Lazio", away: "Torino", formation: f });
      // Drawn in the order the places were given: no role ends up in another line.
      expect(drawingOrder(s).map((k) => s.players[k].pos), f).toEqual(pos);
      expect(matchShapes(s, [], []).stretches[0].lineup.every((p) => !!p.role), f).toBe(true);
    }
    expect(positionsFor("4-4")).toBeNull();
    expect(positionsFor("2-3-5")).toBeNull();
  });

  it("un undici senza nomi non entra nella probabile formazione", () => {
    expect(probableXI([emptySheet({ venue: "casa", opponent: "Lazio" }, "Torino")], [])).toBeNull();
  });
});

describe("correzioni dell'analista", () => {
  it("cambia modulo: gli stessi undici, coi ruoli dei posti nuovi", () => {
    const s = setSheetFormation(sheet(), "3-4-2-1");
    expect(s.edited).toBe(true);
    expect(starters(s).map((p) => p.name)).toEqual(starters(sheet()).map((p) => p.name));
    expect(drawingOrder(s).map((k) => roleOf(s.players[k].pos))).toEqual(["P", "DC", "DC", "DC", "ES", "CC", "CC", "ED", "TRQ", "TRQ", "ATT"]);
  });

  it("chi è già in distinta scambia il posto, un nome nuovo lo prende", () => {
    const s = sheet();
    const swapped = placePlayer(s, 1, "toro uno9");
    expect(swapped.players[1]).toMatchObject({ name: "Toro Uno9", role: "D", starter: true, sub_out: 58 });
    expect(swapped.players[9]).toMatchObject({ name: "Toro Uno1", role: "A", starter: true });
    const fromBench = placePlayer(s, 9, "Toro Entrato");
    expect(fromBench.players[9]).toMatchObject({ name: "Toro Entrato", starter: true });
    expect(fromBench.players[11]).toMatchObject({ name: "Toro Uno9", starter: false });
    const renamed = placePlayer(s, 9, "Duván Zapata", 91);
    expect(renamed.players[9]).toMatchObject({ name: "Duván Zapata", number: 91 });
    expect(renamed.subs[0].out).toBe("Duván Zapata");
    expect(s.players[9].name).toBe("Toro Uno9");
  });

  it("ricaricando da ESPN restano la formazione corretta e la gara collegata", () => {
    const mine = setSheetFormation(sheet(), "4-3-3");
    const espn = sheet();
    const [kept, other] = keepEdited([match("2026-12-13", espn, { event_id: "700" }), match("2026-12-06", espn, { event_id: "699" })],
      [match("2026-12-13", mine, { event_id: "700", project_id: "p1", side: "home" }), match("2026-12-06", sheet(), { event_id: "699" })]);
    expect(kept.sheet!.formation).toBe("4-3-3");
    expect(kept.sheet_auto).toBe(espn);
    expect(kept.project_id).toBe("p1");
    expect(other.sheet).toBe(espn);
  });
});

describe("ultime formazioni", () => {
  const changed = () => placePlayer(sheet(), 10, "Ché Adams", 18);
  const matches = [match("2026-12-13", changed()), match("2026-12-06", sheet()), match("2026-11-29", null), match("2026-11-22", setSheetFormation(sheet(), "4-3-3"))];

  it("moduli, novità nell'undici e sempre titolari", () => {
    const rows = lineupRows(matches);
    expect(rows.map((r) => [r.index, r.formation, r.changes])).toEqual([[0, "3-5-2", ["Adams"]], [1, "3-5-2", []], [3, "4-3-3", null]]);
    expect(alwaysStarters(matches)).toHaveLength(10);
    expect(alwaysStarters(matches.slice(0, 1))).toEqual([]);
    expect(backLines(["3-5-2", "3-5-2", "4-3-3"])).toBe("A 3 in 2 gare, a 4 in 1");
  });

  it("una pagina con tabella e campi, poi ogni gara con inizio e fine", () => {
    const images = Object.fromEntries([0, 1, 3].flatMap((i) => ["mini", "lineup", "lineup_end"].map((k) => [`${k}:${i}`, `data:image/png;base64,${k}${i}`])));
    const bs = blocks({ doc: report(matches, { comments: { formazioni: "Difesa a tre stabile." } }), computed: null, images, setPieces: null, today: "2026-12-20" });
    const at = bs.findIndex((b) => b.type === "section" && b.text.startsWith("4 -"));
    const table = bs.find((b) => b.ref === "field:formazioni:moduli") as Extract<ReportBlock, { type: "table" }>;
    expect(bs.indexOf(table)).toBeGreaterThan(at);
    expect(table.rows).toEqual([
      ["13/12/2026", "Lazio (casa)", "1-0 V", "1-3-5-2", "1-3-5-2", "1: Adams"],
      ["06/12/2026", "Lazio (casa)", "1-0 V", "1-3-5-2", "1-3-5-2", "stesso undici"],
      ["22/11/2026", "Lazio (casa)", "1-0 V", "1-4-3-3", "1-3-5-2", "–"],
    ]);
    const row = bs.find((b) => b.type === "images" && b.items[0].src.includes("mini")) as Extract<ReportBlock, { type: "images" }>;
    expect(row.items).toHaveLength(3);
    expect(flat(bs).filter((b) => b.type === "image" && !!b.src?.includes("lineup_end"))).toHaveLength(3);
    // The comment once, with the page that sums the section up; the hand-made line-up is said to be so.
    expect(flat(bs).filter((b) => b.type === "comment")).toHaveLength(1);
    expect(JSON.stringify(bs)).toContain("corretta a mano");
  });
});

describe("placeRole", () => {
  it("names the place from the formation, whatever ESPN calls the player's position", () => {
    const roles = (f: string) => Array.from({ length: 11 }, (_, j) => placeRole(f, j, { pos: "CF-L", role: "A" }));
    expect(roles("3-5-2")).toEqual(["P", "DC", "DC", "DC", "ES", "CC", "CC", "CC", "ED", "ATT", "ATT"]);
    expect(roles("4-2-3-1")).toEqual(["P", "TS", "DC", "DC", "TD", "CC", "CC", "AS", "TRQ", "AD", "ATT"]);
    expect(placeRole("", 3, { pos: "CD-L" })).toBe("DC");
  });
});
