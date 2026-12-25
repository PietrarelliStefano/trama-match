import { describe, expect, it } from "vitest";
import { CLOSED, edge, flatOptions, page, search, selectKey, step, TYPE_AHEAD_MS, type SelectOption, type SelectState } from "./selectModel";

const opts = (labels: string[], disabled: number[] = []): SelectOption[] =>
  labels.map((label, i) => ({ value: `v${i}`, label, disabled: disabled.includes(i) }));

describe("voci del Select", () => {
  it("i gruppi diventano un elenco unico in ordine", () => {
    const flat = flatOptions([{ value: "a", label: "A" }, { group: "G", options: [{ value: "b", label: "B" }, { value: "c", label: "C" }] }]);
    expect(flat.map((o) => o.value)).toEqual(["a", "b", "c"]);
  });

  it("le frecce saltano le voci disattivate e si fermano agli estremi", () => {
    const flat = opts(["a", "b", "c", "d"], [1, 3]);
    expect(step(flat, 0, 1)).toBe(2);
    expect(step(flat, 2, 1)).toBe(2);
    expect(step(flat, 2, -1)).toBe(0);
    expect(step(flat, 0, -1)).toBe(0);
    expect(edge(flat, "first")).toBe(0);
    expect(edge(flat, "last")).toBe(2);
    expect(edge(opts(["a"], [0]), "first")).toBe(-1);
  });

  it("Pag↑ e Pag↓ si muovono di dieci", () => {
    const flat = opts(Array.from({ length: 25 }, (_, i) => `voce ${i}`));
    expect(page(flat, 0, 1)).toBe(10);
    expect(page(flat, 20, 1)).toBe(24);
    expect(page(flat, 12, -1)).toBe(2);
  });

  it("la ricerca per lettere: più lettere affinano, la stessa lettera passa alla voce dopo, senza accenti", () => {
    const flat = opts(["Bianchi", "Esposito", "Èrcole", "Rossi", "Ricci", "Russo"]);
    expect(search(flat, -1, "r")).toBe(3);
    expect(search(flat, 3, "ri")).toBe(4);
    expect(search(flat, 3, "rr")).toBe(4);
    expect(search(flat, 5, "rrr")).toBe(3); // round the list
    expect(search(flat, 0, "er")).toBe(2);
    expect(search(flat, 0, "z")).toBe(-1);
  });
});

describe("tastiera del Select", () => {
  const flat = opts(["Uno", "Due", "Tre", "Quattro"], [2]);
  const open = (active: number): SelectState => ({ open: true, active, query: "", queryAt: 0 });

  it("chiuso: Invio, Spazio e le frecce aprono sulla voce scelta", () => {
    for (const key of ["Enter", " ", "ArrowDown", "ArrowUp"]) {
      const r = selectKey(CLOSED, flat, 1, { key }, 0);
      expect(r.state).toMatchObject({ open: true, active: 1 });
      expect(r.handled).toBe(true);
      expect(r.choose).toBeUndefined();
    }
    expect(selectKey(CLOSED, flat, -1, { key: "Enter" }, 0).state.active).toBe(0);
  });

  it("chiuso: una lettera sceglie subito, senza aprire", () => {
    const r = selectKey(CLOSED, flat, 0, { key: "q" }, 1000);
    expect(r.choose).toBe("v3");
    expect(r.state.open).toBe(false);
    expect(selectKey(CLOSED, flat, 0, { key: "t" }, 1000).choose).toBeUndefined(); // «Tre» is disabled
  });

  it("chiuso: Tab, Esc e le scorciatoie con ⌘ non sono del Select", () => {
    expect(selectKey(CLOSED, flat, 0, { key: "Tab" }, 0).handled).toBe(false);
    expect(selectKey(CLOSED, flat, 0, { key: "Escape" }, 0).handled).toBe(false);
    expect(selectKey(CLOSED, flat, 0, { key: "k", metaKey: true }, 0).handled).toBe(false);
  });

  it("aperto: frecce, Home e Fine muovono la voce attiva saltando le disattivate", () => {
    expect(selectKey(open(1), flat, 0, { key: "ArrowDown" }, 0).state.active).toBe(3);
    expect(selectKey(open(3), flat, 0, { key: "ArrowUp" }, 0).state.active).toBe(1);
    expect(selectKey(open(2), flat, 0, { key: "Home" }, 0).state.active).toBe(0);
    expect(selectKey(open(0), flat, 0, { key: "End" }, 0).state.active).toBe(3);
  });

  it("aperto: Invio e Spazio scelgono e chiudono, Esc chiude senza cambiare, Tab sceglie e lascia passare il fuoco", () => {
    expect(selectKey(open(3), flat, 0, { key: "Enter" }, 0)).toEqual({ state: CLOSED, choose: "v3", handled: true });
    expect(selectKey(open(1), flat, 0, { key: " " }, 0)).toEqual({ state: CLOSED, choose: "v1", handled: true });
    expect(selectKey(open(3), flat, 0, { key: "Escape" }, 0)).toEqual({ state: CLOSED, handled: true });
    expect(selectKey(open(3), flat, 0, { key: "Tab" }, 0)).toEqual({ state: CLOSED, choose: "v3", handled: false });
    expect(selectKey(open(3), flat, 0, { key: "ArrowUp", altKey: true }, 0).choose).toBe("v3");
  });

  it("aperto: le lettere spostano la voce attiva; scritte di fila cercano insieme, dopo una pausa ricominciano", () => {
    const many = opts(["Rossi", "Ricci", "Rinaldi", "Bianchi"]);
    let r = selectKey(open(3), many, 3, { key: "r" }, 1000);
    expect(r.state.active).toBe(0);
    r = selectKey(r.state, many, 3, { key: "i" }, 1200);
    expect(r.state.active).toBe(1);
    r = selectKey(r.state, many, 3, { key: "n" }, 1400);
    expect(r.state.active).toBe(2);
    expect(r.choose).toBeUndefined();
    r = selectKey(r.state, many, 3, { key: "b" }, 1400 + TYPE_AHEAD_MS + 1);
    expect(r.state.active).toBe(3);
  });

  it("uno spazio in mezzo a una ricerca è una lettera, non la scelta", () => {
    const names = opts(["De Rossi", "De Sciglio", "Dimarco"]);
    let r = selectKey(open(2), names, 2, { key: "d" }, 0);
    r = selectKey(r.state, names, 2, { key: "e" }, 100);
    r = selectKey(r.state, names, 2, { key: " " }, 200);
    r = selectKey(r.state, names, 2, { key: "s" }, 300);
    expect(r.state.active).toBe(1);
    expect(r.state.open).toBe(true);
  });
});
