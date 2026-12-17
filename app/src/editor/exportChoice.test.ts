import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { firstSource, pickTags, rivedereTags, sourceProblem } from "./exportChoice";

const tag = (id: string, status: "confirmed" | "proposed" = "confirmed") => ({ id, status }) as unknown as TagEvent;
const entry = (id: string, rowKey: string, flagged = false, status: "confirmed" | "proposed" = "confirmed") => ({ ev: tag(id, status), rowKey, flagged });

describe("Clip dai tag", () => {
  const entries = [entry("a", "pressing"), entry("b", "pressing", true), entry("c", "costruzione"), entry("p", "pressing", false, "proposed")];

  it("da Rivedere prende solo i tag confermati del filtro, e il selezionato solo se confermato", () => {
    const shown = [{ ev: tag("a") }, { ev: tag("p", "proposed") }, { ev: tag("c") }];
    expect(rivedereTags(shown, "c")).toEqual({ ids: ["a", "c"], selectedId: "c" });
    expect(rivedereTags(shown, "p")).toEqual({ ids: ["a", "c"], selectedId: null });
    expect(rivedereTags(shown, "b")).toEqual({ ids: ["a", "c"], selectedId: null });
  });

  it("sceglie dal filtro, il solo selezionato o per codice; mai una proposta", () => {
    const preset = { ids: ["a", "c", "p"], selectedId: "c" };
    expect(pickTags(entries, { pick: "preset", code: "", onlyFlagged: false, preset }).map((e) => e.ev.id)).toEqual(["a", "c"]);
    expect(pickTags(entries, { pick: "selected", code: "", onlyFlagged: false, preset }).map((e) => e.ev.id)).toEqual(["c"]);
    expect(pickTags(entries, { pick: "code", code: "pressing", onlyFlagged: false }).map((e) => e.ev.id)).toEqual(["a", "b"]);
    expect(pickTags(entries, { pick: "code", code: "pressing", onlyFlagged: true }).map((e) => e.ev.id)).toEqual(["b"]);
    expect(pickTags(entries, { pick: "code", code: "", onlyFlagged: false }).map((e) => e.ev.id)).toEqual(["a", "b", "c"]);
  });

  it("col montaggio vuoto resta solo «Clip dai tag», con il motivo sulle altre", () => {
    expect(sourceProblem("sequence", 0, 4)).toBe("Il montaggio è vuoto: aggiungi clip nel Montaggio.");
    expect(sourceProblem("tags", 0, 0)).toBe("Non ci sono tag confermati.");
    expect(firstSource(undefined, 0, 4)).toBe("tags");
    expect(firstSource("tags", 3, 0)).toBe("sequence");
    expect(firstSource("clips", 3, 4)).toBe("clips");
  });
});
