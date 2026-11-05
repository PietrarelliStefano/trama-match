import { describe, expect, it } from "vitest";
import { parseRoster } from "./RosterPanel";

describe("parseRoster", () => {
  it("reads number, name and role", () => {
    expect(parseRoster("1 Carnesecchi P\n19. Djimsiti (D)\n\nLookman")).toEqual([
      { number: 1, name: "Carnesecchi", role: "P", starter: true },
      { number: 19, name: "Djimsiti", role: "D", starter: true },
      { number: null, name: "Lookman", role: "", starter: true },
    ]);
  });
  it("marks the first eleven as starters", () => {
    const lines = Array.from({ length: 14 }, (_, i) => `${i + 1} Giocatore ${i + 1}`).join("\n");
    expect(parseRoster(lines).filter((p) => p.starter)).toHaveLength(11);
  });
  it("keeps multi-word names", () => {
    expect(parseRoster("10 De Ketelaere A")[0]).toEqual({ number: 10, name: "De Ketelaere", role: "A", starter: true });
  });
});

describe("league from the competition", async () => {
  const { guessLeague } = await import("./RosterPanel");
  it("recognises the competitions ESPN covers", () => {
    expect(["Serie A 2026/27", "Serie B", "Premier League", "LaLiga", "1. Bundesliga", "Ligue 1", "Coppa Italia", "UEFA Champions League", "Amichevole"].map(guessLeague))
      .toEqual(["serie_a", "serie_b", "premier_league", "liga", "bundesliga", "ligue_1", "coppa_italia", "champions", ""]);
  });
});

describe("ids dopo il salvataggio della rosa", async () => {
  const { withSavedIds } = await import("./RosterPanel");
  const rows = [{ name: "Carnesecchi" }, { name: "" }, { name: "Djimsiti" }];
  it("dà gli id alle righe con un nome, in ordine, lasciando quelle in scrittura", () => {
    expect(withSavedIds(rows, "home", "home", ["p1", "p2"])).toEqual([{ name: "Carnesecchi", id: "p1" }, { name: "" }, { name: "Djimsiti", id: "p2" }]);
  });
  it("con l'altra squadra sullo schermo non tocca nulla", () => {
    const away = [{ name: "Lookman", id: "a1" }];
    expect(withSavedIds(away, "home", "away", ["p1"])).toBe(away);
  });
});
