import { describe, expect, it } from "vitest";
import { NoteDraft } from "./Inspector";

describe("nota dell'inspector", () => {
  it("cambiando tag dalla timeline prima del blur la nota va al tag in cui è stata scritta", () => {
    const saved: [string, string][] = [];
    const d = new NoteDraft("A", "", (id, n) => saved.push([id, n]));
    d.type("terzino fuori posizione");
    expect(d.show("B", "nota di B")).toBe("nota di B"); // the timeline selected B
    d.commit(); // the blur comes afterwards
    expect(saved).toEqual([["A", "terzino fuori posizione"]]);
  });

  it("il blur salva una volta sola, e senza modifiche non salva", () => {
    const saved: [string, string][] = [];
    const d = new NoteDraft("A", "vecchia", (id, n) => saved.push([id, n]));
    d.commit();
    expect(saved).toEqual([]);
    d.type("nuova");
    d.commit();
    d.commit();
    expect(saved).toEqual([["A", "nuova"]]);
  });

  it("segue la nota salvata (annulla) se non si sta scrivendo, ma non cancella ciò che si scrive", () => {
    const d = new NoteDraft("A", "uno", () => undefined);
    expect(d.show("A", "due")).toBe("due");
    d.type("tre");
    expect(d.show("A", "due")).toBe("tre");
  });
});
