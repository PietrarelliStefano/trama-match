import { describe, expect, it } from "vitest";
import { panelKey, panelOf, sectionBlocks, sectionPanel } from "./blockPanel";
import { targetOf } from "./pageMap";

const at = (ref: string) => panelOf(targetOf(ref)!);

describe("pannello del blocco (A7)", () => {
  it("dal clic sull'anteprima ai soli campi del blocco", () => {
    expect(at("comment:overview")).toMatchObject({ kind: "comment", section: "overview", id: "overview" });
    expect(at("field:overview:slots")).toMatchObject({ kind: "xi", label: "Probabile formazione" });
    expect(at("field:overview:formation").kind).toBe("xi");
    expect(at("field:overview:absences").kind).toBe("absences");
    expect(at("field:inattive:sp-for-corner")).toMatchObject({ kind: "setpiece", side: "for", id: "corner" });
    expect(at("field:formazioni:match-2")).toMatchObject({ kind: "match", index: 2 });
    expect(at("field:note:notes").kind).toBe("notes");
    expect(at("section:dati")).toMatchObject({ kind: "section", section: "dati" });
  });

  it("i blocchi troppo larghi e le parti fuori dal PDF aprono «Tutti i campi»", () => {
    expect(at("field:rosa:squad")).toMatchObject({ kind: "all", section: "rosa", label: "Tabella della rosa" });
    expect(at("field:formazioni:moduli")).toMatchObject({ kind: "all", section: "formazioni" });
    expect(at("section:cover")).toMatchObject({ kind: "all", section: "cover" });
    expect(sectionPanel("setup").kind).toBe("all");
    expect(sectionPanel("note").kind).toBe("notes");
    expect(sectionPanel("overview").kind).toBe("section");
  });

  it("l'elenco dei blocchi di una sezione e l'identità del pannello", () => {
    const doc = { team: "AS Roma", matches: [{ opponent: "Genoa", venue: "casa" }, { opponent: "Parma", venue: "trasferta" }] } as never;
    expect(sectionBlocks("overview", doc, null).map((b) => b.kind)).toEqual(["xi", "comment", "absences"]);
    expect(sectionBlocks("formazioni", doc, null).map((b) => b.label)).toEqual(["AS Roma – Genoa", "Parma – AS Roma", "Commento: Formazioni schierate"]);
    expect(sectionBlocks("dati", doc, null).every((b) => b.kind === "comment")).toBe(true);
    const sp = { for: [{ kind: "text", id: "jumpers", title: "Saltatori", text: "" }], against: [] } as never;
    expect(sectionBlocks("inattive", doc, sp)[0]).toMatchObject({ kind: "setpiece", side: "for", id: "jumpers", label: "A favore: Saltatori" });
    expect(panelKey(at("comment:rosa"))).toBe(panelKey(at("comment:rosa")));
    expect(panelKey(at("comment:rosa"))).not.toBe(panelKey(at("comment:overview")));
  });
});
