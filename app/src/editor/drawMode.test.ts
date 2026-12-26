import { describe, expect, it } from "vitest";
import { canDraw, drawingWhere, escapeStep, type EscapeState } from "./drawMode";
import { newTiming } from "./graphics";
import { RESERVED_KEYS, TOOL_KEYS } from "./shortcuts";

const base: EscapeState = { drawing: false, details: false, tool: false, presenting: false, cardMenu: false, tracking: false };

describe("Esc in Disegna (A5)", () => {
  it("in Disegna: prima Dettagli, poi lo strumento (anche bloccato), poi esce", () => {
    expect(escapeStep({ ...base, drawing: true, details: true, tool: true })).toBe("details");
    expect(escapeStep({ ...base, drawing: true, tool: true })).toBe("tool");
    expect(escapeStep({ ...base, drawing: true })).toBe("leave");
  });

  it("fuori da Disegna come prima: lo strumento, poi la selezione; «Dettagli» non conta", () => {
    expect(escapeStep({ ...base, tool: true })).toBe("tool");
    expect(escapeStep({ ...base, details: true })).toBe("deselect");
    expect(escapeStep(base)).toBe("deselect");
  });

  it("Presenta, il menu dei cartelli e la scelta da seguire vengono prima di tutto", () => {
    expect(escapeStep({ ...base, drawing: true, details: true, presenting: true })).toBe("present");
    expect(escapeStep({ ...base, drawing: true, cardMenu: true })).toBe("cardMenu");
    expect(escapeStep({ ...base, drawing: true, tracking: true, tool: true })).toBe("tracking");
  });
});

describe("quando si entra in Disegna", () => {
  it("solo con qualcosa nel montaggio e non durante Presenta", () => {
    expect(canDraw({ items: 0, presenting: false })).toBe(false);
    expect(canDraw({ items: 2, presenting: true })).toBe(false);
    expect(canDraw({ items: 2, presenting: false })).toBe(true);
  });

  it("D è di Disegna: riservata, non è uno strumento; I resta Linea", () => {
    expect(Object.values(TOOL_KEYS)).not.toContain("D");
    expect(RESERVED_KEYS).toContain("D");
    expect(TOOL_KEYS.line).toBe("I");
  });
});

describe("dove si disegna", () => {
  it("dice l'elemento, il suo numero e il tempo dentro", () => {
    expect(drawingWhere({ kind: "freeze" }, 1, 2.4)).toBe("Fermo immagine 2 · 00:02");
    expect(drawingWhere({ kind: "clip" }, 3, 72)).toBe("Clip 4 · 01:12");
    expect(drawingWhere({ kind: "card" }, 0, null)).toBe("Cartello 1");
    expect(drawingWhere(null, -1, 0)).toBe("");
  });

  it("una grafica nuova sul fermo dura tutto il fermo, ovunque sia la testina (U6)", () => {
    for (const local of [0, 1.2, 3]) {
      const t = newTiming("freeze", local, 3, 0.4);
      expect(t.start).toBe(0);
      expect(t.duration).toBe(3);
    }
  });
});
