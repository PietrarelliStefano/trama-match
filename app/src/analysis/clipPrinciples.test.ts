import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { principleLabel, searchPrinciples, withOutcome, withPrinciple, withoutPrinciple, type ModelPrinciple } from "./clipPrinciples";

const model: ModelPrinciple[] = [
  { id: "a", parent_id: null, phase: "transition_neg", name: "Riaggressione", sort: 1 },
  { id: "b", parent_id: "a", phase: "transition_neg", name: "Pressione sul portatore", sort: 2 },
  { id: "c", parent_id: null, phase: "possession", name: "Ampiezza e profondità", sort: 3 },
  { id: "d", parent_id: null, phase: "non_possession", name: "Pressione alta", sort: 4 },
];
const ev = { id: "e", principles: [], outcome: "" } as unknown as TagEvent;

describe("principi sulla clip", () => {
  it("cerca per nome, principio padre e fase, senza accenti, il nome che inizia per primo", () => {
    expect(searchPrinciples(model, "press").map((p) => p.id)).toEqual(["b", "d"]);
    expect(searchPrinciples(model, "profondita").map((p) => p.id)).toEqual(["c"]);
    expect(searchPrinciples(model, "riaggressione").map((p) => p.id)).toEqual(["a", "b"]);
    expect(searchPrinciples(model, "non possesso").map((p) => p.id)).toEqual(["d"]);
    expect(searchPrinciples(model, "", ["a"]).map((p) => p.id)).toEqual(["b", "c", "d"]);
    expect(principleLabel(model[1]!, model)).toBe("Riaggressione › Pressione sul portatore");
  });

  it("aggiunge senza doppioni e al massimo sei, toglie, l'esito si spegne premendolo di nuovo", () => {
    let e = withPrinciple(withPrinciple(ev, "a"), "a");
    expect(e.principles).toEqual(["a"]);
    for (const id of ["b", "c", "d", "x", "y", "z"]) e = withPrinciple(e, id);
    expect(e.principles).toHaveLength(6);
    expect(withoutPrinciple(e, "a").principles).not.toContain("a");
    const neg = withOutcome(ev, "negative");
    expect(neg.outcome).toBe("negative");
    expect(withOutcome(neg, "negative").outcome).toBe("");
  });
});
