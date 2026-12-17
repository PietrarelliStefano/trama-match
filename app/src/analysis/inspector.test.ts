import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { buildCodebook, SUB_PHASES } from "./codebook";
import { groupsFor, NoteDraft, subPhaseOf, withSubPhase } from "./Inspector";
import { readEvent, valueName } from "./perspective";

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

describe("sottofase scelta nella clip", () => {
  const book = buildCodebook();
  const clip = (over: Partial<TagEvent>): TagEvent => ({
    id: "c", video_id: "v", kind: "moment", moment: "possesso", owner: "home", attack_phase: "fase_possesso", defense_phase: "fase_non_possesso",
    code: "", at: null, start: 0, end: 10, labels: { zona_palla: "alta" }, players: [], note: "", origin: "ai", status: "proposed", ...over,
  });
  const sub = (ev: TagEvent, team: "home" | "away") => subPhaseOf(ev, readEvent(ev, team, book), team);

  it("una proposta dell'AI si legge dalle due parti: FP per chi ha palla, FNP per l'altra, con la zona al contrario", () => {
    const ev = clip({});
    expect(sub(ev, "home")).toEqual({ family: "fase_possesso", field: "attack_phase", chosen: null });
    expect(sub(ev, "away")).toEqual({ family: "fase_non_possesso", field: "defense_phase", chosen: null });
    const zone = book.groups.get("zona_palla")!;
    expect(valueName(zone, "alta", ev, "home")).toBe("Zona alta");
    expect(valueName(zone, "alta", ev, "away")).toBe("Blocco basso");
  });

  it("la sottofase scelta resta nella famiglia del momento e porta con sé i descrittori del momento", () => {
    const ev = clip({ defense_phase: "blocco_basso" });
    expect(sub(ev, "away")).toEqual({ family: "fase_non_possesso", field: "defense_phase", chosen: "blocco_basso" });
    const ids = groupsFor(ev, readEvent(ev, "away", book), book).map((g) => g.id);
    expect(ids).toEqual(expect.arrayContaining(["esito", "linea", "zona_palla"]));
    expect(SUB_PHASES.fase_non_possesso).toEqual(["pressione_rinvio", "pressing_alto", "blocco_medio", "blocco_basso", "difesa_palla_lunga"]);
  });

  it("niente sottofase per palle inattive, gioco fermo ed eventi", () => {
    expect(sub(clip({ moment: "palla_inattiva", attack_phase: "corner", defense_phase: "" }), "home")).toBeNull();
    expect(sub(clip({ moment: "gioco_fermo", owner: "", attack_phase: "", defense_phase: "" }), "home")).toBeNull();
    expect(sub(clip({ kind: "event", moment: "", attack_phase: "", defense_phase: "", code: "tiro" }), "home")).toBeNull();
  });
});

describe("sottofase da «Ultimi tag» (A3)", () => {
  const book = buildCodebook();
  const tn: TagEvent = {
    id: "t", video_id: "v", kind: "moment", moment: "transizione", owner: "away", attack_phase: "transizione_pos", defense_phase: "transizione_neg",
    code: "", at: null, start: 0, end: 10, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
  };

  it("sceglie la sottofase con lo stesso cambiamento della clip, e un secondo clic torna al momento", () => {
    const sub = subPhaseOf(tn, readEvent(tn, "home", book), "home");
    expect(sub).toMatchObject({ family: "transizione_neg", field: "defense_phase", chosen: null });
    const id = SUB_PHASES.transizione_neg[0];
    const chosen = withSubPhase(tn, sub!, id);
    expect(chosen.defense_phase).toBe(id);
    expect(chosen.attack_phase).toBe("transizione_pos");
    const again = subPhaseOf(chosen, readEvent(chosen, "home", book), "home");
    expect(again?.chosen).toBe(id);
    expect(withSubPhase(chosen, again!, id).defense_phase).toBe("transizione_neg");
  });
});
