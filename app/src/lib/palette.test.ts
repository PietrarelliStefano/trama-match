import { describe, expect, it } from "vitest";
import { fuzzyScore, minuteInPeriod, minuteTarget, paletteItems, parseMinute, type PaletteContext } from "./palette";

describe("ricerca approssimata", () => {
  it("trova pezzi di parola, senza accenti né maiuscole", () => {
    expect(fuzzyScore("regole", "Regole delle proposte…")).not.toBeNull();
    expect(fuzzyScore("PIU", "Più veloce")).not.toBeNull();
    expect(fuzzyScore("report pdf", "Esporta PDF Report")).not.toBeNull();
    expect(fuzzyScore("xyz", "Nuova gara…")).toBeNull();
  });
  it("trova le lettere in ordine, ma vale meno di un pezzo intero", () => {
    const loose = fuzzyScore("nvg", "Nuova gara…");
    const exact = fuzzyScore("nuova", "Nuova gara…");
    expect(loose).not.toBeNull();
    expect(exact!).toBeGreaterThan(loose!);
    expect(fuzzyScore("gn", "Nuova gara…")).toBeNull(); // not in order
  });
  it("l'inizio di parola vale più del mezzo", () => {
    expect(fuzzyScore("gar", "Vai a Gara")!).toBeGreaterThan(fuzzyScore("ara", "Vai a Gara")!);
  });
});

describe("vai al minuto", () => {
  it("legge i modi di scrivere un minuto", () => {
    expect(parseMinute("37")).toEqual({ minute: 37, second: 0, added: 0 });
    expect(parseMinute("37:20")).toEqual({ minute: 37, second: 20, added: 0 });
    expect(parseMinute("minuto 37'")).toEqual({ minute: 37, second: 0, added: 0 });
    expect(parseMinute("vai al 60")).toEqual({ minute: 60, second: 0, added: 0 });
    expect(parseMinute("45+2")).toEqual({ minute: 45, second: 0, added: 2 });
    expect(parseMinute("gara")).toBeNull();
    expect(parseMinute("37:75")).toBeNull();
    expect(parseMinute("400")).toBeNull();
  });
  it("mette il minuto nel suo tempo", () => {
    expect(minuteInPeriod({ minute: 37, second: 20, added: 0 })).toEqual({ period: 1, seconds: 2240 });
    expect(minuteInPeriod({ minute: 60, second: 0, added: 0 })).toEqual({ period: 2, seconds: 900 });
    expect(minuteInPeriod({ minute: 45, second: 0, added: 2 })).toEqual({ period: 1, seconds: 47 * 60 });
    expect(minuteInPeriod({ minute: 90, second: 0, added: 3 })).toEqual({ period: 2, seconds: 48 * 60 });
    expect(minuteInPeriod({ minute: 100, second: 0, added: 0 })).toEqual({ period: 3, seconds: 600 });
  });
  it("trova il punto del video dai segni di Gara", () => {
    const halves = [
      { id: "a", part: "1T" as const, kickoff_offset: 10, duration: 3000 },
      { id: "b", part: "2T" as const, kickoff_offset: 5, duration: 3000 },
    ];
    expect(minuteTarget(halves, parseMinute("37:20")!)).toEqual({ videoId: "a", t: 2250 });
    expect(minuteTarget(halves, parseMinute("60")!)).toEqual({ videoId: "b", t: 905 });
    const whole = [{ id: "w", part: "ALTRO" as const, kickoff_offset: 2.5, second_half: 2784, duration: 6000 }];
    expect(minuteTarget(whole, parseMinute("60")!)).toEqual({ videoId: "w", t: 3684 });
    expect(minuteTarget([{ id: "w", part: "ALTRO" as const, kickoff_offset: 2.5, second_half: null }], parseMinute("60")!)).toBeNull();
    expect(minuteTarget([{ id: "a", part: "1T" as const, kickoff_offset: null }], parseMinute("10")!)).toBeNull();
  });
  it("non va oltre la fine del video", () => {
    expect(minuteTarget([{ id: "a", part: "1T" as const, kickoff_offset: 0, duration: 600 }], parseMinute("44")!)).toEqual({ videoId: "a", t: 599.5 });
  });
});

describe("righe della paletta", () => {
  const matches = [
    { id: "p1", name: "Frosinone – Sassuolo", competition: "Serie A", date: "16 ott 2026" },
    { id: "p2", name: "Roma – Lazio", competition: "Serie A", date: "1 nov 2026" },
  ];
  const inMatch: PaletteContext = { inProject: true, page: "gara", matches, currentProjectId: "p1" };
  const inList: PaletteContext = { inProject: false, matches };
  const labels = (q: string, c: PaletteContext) => paletteItems(q, c).map((i) => i.label);

  it("senza testo: i comandi di qui e le ultime gare, non la pagina o la gara già aperte", () => {
    const all = labels("", inMatch);
    expect(all).toContain("Vai ad Analisi");
    expect(all).not.toContain("Vai a Gara");
    expect(all).toContain("Apri Roma – Lazio");
    expect(all).not.toContain("Apri Frosinone – Sassuolo");
    expect(all).not.toContain("Cerca un comando o una gara…");
  });
  it("dall'elenco delle gare solo ciò che funziona senza una gara aperta", () => {
    expect(labels("", inList)).toEqual(["Nuova gara…", "Importa una gara…", "Scorciatoie da tastiera", "Partita di esempio…", "Apri Frosinone – Sassuolo", "Apri Roma – Lazio"]);
    expect(labels("37", inList)).toEqual([]);
  });
  it("un numero propone il minuto, per primo", () => {
    expect(labels("37:20", inMatch)[0]).toBe("Vai al minuto 37:20");
  });
  it("filtra comandi e gare insieme", () => {
    expect(labels("roma", inMatch)).toEqual(["Apri Roma – Lazio"]);
    expect(labels("pdf", inMatch)).toEqual(["Esporta PDF"]);
    expect(labels("esporta", inMatch)).toEqual(["Esporta la gara…", "Esporta i tag…", "Esporta il montaggio…", "Esporta PDF"]);
    expect(labels("qqq", inMatch)).toEqual([]);
  });
});
