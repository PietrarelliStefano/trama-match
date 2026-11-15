import { describe, expect, it } from "vitest";
import { clipOutcome, rankFigures } from "./reasonParts";

describe("clipOutcome", () => {
  it("takes the outcome of the clip out of its segment", () => {
    expect(clipOutcome("2ª della costante; questa: primo contatto vinto; efficacia 60%; confronto senza battuta (palla non vista)")).toBe("primo contatto vinto");
    expect(clipOutcome("questa: tiro (dai tuoi tag); efficacia 88%")).toBe("tiro");
    expect(clipOutcome("la più tipica; questa: palla persa")).toBe("palla persa");
  });
  it("gives nothing when there is none", () => {
    expect(clipOutcome("efficacia 60%")).toBe("");
    expect(clipOutcome("")).toBe("");
    expect(clipOutcome(null)).toBe("");
  });
});

describe("rankFigures", () => {
  it("reads place and effectiveness of a ranked tag", () => {
    const reason = "Da Sportscode (gara.xml): PI · Punti di forza n. 4 · Costante efficace · Situazione: punizione, 0 in area · Si ripete: 16 volte · Questa clip: 2ª della costante; questa: primo contatto vinto; efficacia 60%";
    expect(rankFigures(reason)).toEqual({ list: "forza", position: 4, effectiveness: 0.6 });
  });
  it("reads tags ranked before the fixed layout too", () => {
    expect(rankFigures("Punti deboli n. 12 · Costante a rischio · uscita a sinistra · 4 volte · questa: palla persa · efficacia 20%")).toEqual({ list: "deboli", position: 12, effectiveness: 0.2 });
    expect(rankFigures("Punti di forza n. 2 · Eccezione · situazione che non si ripete · questa: tiro")).toEqual({ list: "forza", position: 2, effectiveness: null });
  });
  it("gives null for what is not a ranking", () => {
    expect(rankFigures("Da Sportscode (gara.xml): Corner")).toBeNull();
    expect(rankFigures("Palla recuperata nella propria metà")).toBeNull();
    expect(rankFigures(undefined)).toBeNull();
  });
});
