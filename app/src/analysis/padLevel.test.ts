import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCodebook } from "./codebook";
import { isEssentialGroup, padCodes } from "./padLevel";
import { keyForCode } from "./tagging";

describe("livelli della pulsantiera (A3)", () => {
  const book = buildCodebook();

  it("«Essenziale» mostra i quattro momenti, le palle inattive, gioco fermo, tiro, gol e ingresso in area", () => {
    const shown = padCodes(book, "essenziale");
    expect(shown.moments.map((c) => c.id).sort()).toEqual(
      ["calcio_inizio", "corner", "fase_non_possesso", "fase_possesso", "gioco_fermo", "punizione", "rigore", "rimessa_laterale", "transizione_neg", "transizione_pos"].sort(),
    );
    expect(shown.events.map((c) => c.id).sort()).toEqual(["gol", "ingresso_area", "tiro"]);
    expect(shown.marker).toBeNull();
  });

  it("«Completa» mostra tutto ciò che sta nella pulsantiera, segnaposto compreso", () => {
    const shown = padCodes(book, "completa");
    expect(shown.events.length).toBeGreaterThan(3);
    expect(shown.marker?.id).toBe("segnaposto");
    const essential = padCodes(book, "essenziale");
    for (const c of essential.moments) expect(shown.moments).toContain(c);
    for (const c of essential.events) expect(shown.events).toContain(c);
  });

  it("ogni tasto della «Completa» funziona anche in «Essenziale»: i tasti non leggono il livello", () => {
    const full = padCodes(book, "completa");
    for (const c of [...full.moments, ...full.events, ...(full.marker ? [full.marker] : [])]) {
      if (!c.key) continue;
      expect(keyForCode(book, c.key, false)?.code.id).toBe(c.id);
    }
    expect(readFileSync(new URL("./tagging.ts", import.meta.url), "utf8")).not.toContain("padLevel");
  });

  it("chi legge i tag (Sportscode, proposte, importanza, report) non guarda il livello", () => {
    for (const f of ["./sportscode.ts", "../ai/proposals.ts", "../ai/patterns.ts", "../report/compute.ts", "./exporters.ts"]) {
      expect(readFileSync(new URL(f, import.meta.url), "utf8"), f).not.toContain("padLevel");
    }
  });

  it("nella clip restano aperti solo gli esiti", () => {
    expect(isEssentialGroup("esito")).toBe(true);
    expect(isEssentialGroup("tiro_esito")).toBe(true);
    expect(isEssentialGroup("superiorita")).toBe(false);
  });
});
