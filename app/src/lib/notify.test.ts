import { describe, expect, it } from "vitest";
import { NoticeQueue, NOTICE_MS, SUBTLE_MS } from "./notify";

function setup(max = 3) {
  let now = 0;
  let seq = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const queue = new NoticeQueue({
    later: (fn, ms) => {
      timers.set(seq, { at: now + ms, fn });
      return seq++;
    },
    cancel: (t) => void timers.delete(t),
  }, max);
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) {
      if (t.at <= now) {
        timers.delete(id);
        t.fn();
      }
    }
  };
  const texts = () => queue.list().map((n) => n.text);
  return { queue, advance, texts, timers };
}

describe("NoticeQueue", () => {
  it("shows a notice and takes it away after about 6 s", () => {
    const { queue, advance, texts } = setup();
    queue.push("Esportato");
    expect(texts()).toEqual(["Esportato"]);
    advance(NOTICE_MS - 1);
    expect(texts()).toEqual(["Esportato"]);
    advance(1);
    expect(texts()).toEqual([]);
  });

  it("keeps at most three, dropping the oldest", () => {
    const { queue, texts, timers } = setup();
    for (const t of ["a", "b", "c", "d"]) queue.push(t);
    expect(texts()).toEqual(["b", "c", "d"]);
    expect(timers.size).toBe(3); // the timer of the dropped one is gone too
  });

  it("does not pile up the same text or small confirmations", () => {
    const { queue, texts } = setup();
    queue.push("Eliminato");
    queue.push("Eliminato");
    expect(texts()).toEqual(["Eliminato"]);
    queue.push("Accettata", { subtle: true });
    queue.push("Scartata", { subtle: true });
    expect(texts()).toEqual(["Eliminato", "Scartata"]);
  });

  it("subtle notices are shorter, and ms wins", () => {
    const { queue, advance, texts } = setup();
    queue.push("Accettata", { subtle: true });
    queue.push("Dieci secondi", { ms: 10000 });
    advance(SUBTLE_MS);
    expect(texts()).toEqual(["Dieci secondi"]);
    advance(10000 - SUBTLE_MS);
    expect(texts()).toEqual([]);
  });

  it("a notice with an action is never subtle: full time, not replaced by the next small one", () => {
    const { queue, advance, texts } = setup();
    queue.push("Eliminata: freccia", { subtle: true, action: { label: "Annulla", run: () => undefined } });
    expect(queue.list()[0]).toMatchObject({ subtle: false, ms: NOTICE_MS });
    queue.push("Proposta accettata", { subtle: true });
    queue.push("Proposta scartata", { subtle: true });
    expect(texts()).toEqual(["Eliminata: freccia", "Proposta scartata"]);
    advance(SUBTLE_MS);
    expect(texts()).toEqual(["Eliminata: freccia"]);
    advance(NOTICE_MS - SUBTLE_MS);
    expect(texts()).toEqual([]);
  });

  it("runs the action once and closes the notice", () => {
    const { queue, advance, texts } = setup();
    let undone = 0;
    const id = queue.push("3 accettate", { action: { label: "Annulla", run: () => undone++ } });
    queue.act(id);
    queue.act(id);
    expect(undone).toBe(1);
    expect(texts()).toEqual([]);
    advance(NOTICE_MS);
    expect(undone).toBe(1);
  });

  it("stays while held and gets its time again when released", () => {
    const { queue, advance, texts } = setup();
    const id = queue.push("Con azione");
    advance(NOTICE_MS - 100);
    queue.hold(id);
    advance(NOTICE_MS * 3);
    expect(texts()).toEqual(["Con azione"]);
    queue.release(id);
    advance(NOTICE_MS - 1);
    expect(texts()).toEqual(["Con azione"]);
    advance(1);
    expect(texts()).toEqual([]);
  });

  it("tells its listeners and keeps the tone", () => {
    const { queue } = setup();
    let calls = 0;
    const off = queue.subscribe(() => calls++);
    const id = queue.push("Errore", { tone: "error" });
    expect(queue.list()[0].tone).toBe("error");
    queue.dismiss(id);
    queue.dismiss(id); // already gone: nothing to tell
    expect(calls).toBe(2);
    off();
    queue.push("x");
    expect(calls).toBe(2);
  });
});
