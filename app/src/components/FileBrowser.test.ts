import { describe, expect, it } from "vitest";
import { filterEntries, readLastDir } from "./FileBrowser";

describe("scelta del file", () => {
  const entries = [{ name: "2026-10-16 Frosinone-Sassuolo.mp4" }, { name: "Città di Castello" }, { name: "roma_lazio_1T.mov" }];
  it("filtra mentre si scrive, senza maiuscole né accenti, con più parole", () => {
    expect(filterEntries(entries, "")).toEqual(entries);
    expect(filterEntries(entries, "sass")).toEqual([entries[0]]);
    expect(filterEntries(entries, "citta")).toEqual([entries[1]]);
    expect(filterEntries(entries, "lazio 1t")).toEqual([entries[2]]);
    expect(filterEntries(entries, "juve")).toEqual([]);
  });
  it("ricorda l'ultima cartella per tipo di file", () => {
    const store = new Map([["trama-match.lastDir.video", "/Video"], ["trama-match.lastDir.data", "/Dati/tracking"]]);
    const storage = { getItem: (k: string) => store.get(k) ?? null };
    expect(readLastDir("video", storage)).toBe("/Video");
    expect(readLastDir("data", storage)).toBe("/Dati/tracking");
    expect(readLastDir("folder", storage)).toBeUndefined();
  });
  it("riprende la cartella ricordata dalla versione precedente, solo per i video", () => {
    const storage = { getItem: (k: string) => (k === "trama-match.lastVideoDir" ? "/Vecchia" : null) };
    expect(readLastDir("video", storage)).toBe("/Vecchia");
    expect(readLastDir("data", storage)).toBeUndefined();
  });
});
