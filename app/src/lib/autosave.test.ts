import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Autosave } from "./autosave";

describe("salvataggio ritardato", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("salva l'ultima versione dopo l'attesa", async () => {
    const saved: string[] = [];
    const a = new Autosave<string>(async (v) => void saved.push(v), 700);
    a.change("a");
    a.change("ab");
    expect(saved).toEqual([]);
    await vi.advanceTimersByTimeAsync(700);
    expect(saved).toEqual(["ab"]);
    expect(a.dirty).toBe(false);
  });

  it("uscendo prima dell'attesa salva subito, invece di perdere il testo", async () => {
    const saved: string[] = [];
    const a = new Autosave<string>(async (v) => void saved.push(v), 700);
    a.change("nota scritta");
    await vi.advanceTimersByTimeAsync(300);
    await a.flush(); // the editor goes away
    expect(saved).toEqual(["nota scritta"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved).toEqual(["nota scritta"]); // no second save
  });

  it("i salvataggi vanno in ordine anche se il primo è lento", async () => {
    const saved: string[] = [];
    let release: () => void = () => undefined;
    const a = new Autosave<string>((v) => (v === "1" ? new Promise<void>((r) => (release = () => { saved.push(v); r(); })) : Promise.resolve(void saved.push(v))), 100);
    a.change("1");
    void a.flush();
    a.change("2");
    const done = a.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toEqual([]);
    release();
    await done;
    expect(saved).toEqual(["1", "2"]);
  });

  it("dopo discard non salva nulla", async () => {
    const save = vi.fn(async () => undefined);
    const a = new Autosave<string>(save, 100);
    a.change("x");
    a.discard();
    await a.flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(save).not.toHaveBeenCalled();
  });

  it("un errore non blocca i salvataggi dopo", async () => {
    const errors: unknown[] = [];
    const saved: string[] = [];
    const a = new Autosave<string>(async (v) => {
      if (v === "bad") throw new Error("rete");
      saved.push(v);
    }, 100, undefined, (e) => errors.push(e));
    a.change("bad");
    await a.flush();
    a.change("good");
    await a.flush();
    expect(errors).toHaveLength(1);
    expect(saved).toEqual(["good"]);
  });
});
