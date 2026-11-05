import { describe, expect, it } from "vitest";
import { EdgeDrag } from "./Timeline";

describe("maniglie della timeline", () => {
  const ev = { start: 10, end: 20 };
  it("un clic sulla maniglia senza trascinare non ridimensiona", () => {
    expect(new EdgeDrag(ev, "end").release()).toBeNull();
    const d = new EdgeDrag(ev, "start");
    d.move(10); // a move event on the same spot
    expect(d.release()).toBeNull();
  });
  it("trascinando ridimensiona all'ultimo punto, senza superare l'altro bordo", () => {
    const d = new EdgeDrag(ev, "start");
    expect(d.move(25)).toEqual({ start: 19.8, end: 20, t: 25 });
    expect(d.move(12)).toEqual({ start: 12, end: 20, t: 12 });
    expect(d.release()).toBe(12);
  });
  it("tornare al punto di partenza non lascia un passo di annulla vuoto", () => {
    const d = new EdgeDrag(ev, "end");
    d.move(25);
    d.move(20);
    expect(d.release()).toBeNull();
  });
});
