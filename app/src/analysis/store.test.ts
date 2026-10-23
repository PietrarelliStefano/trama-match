import { describe, expect, it } from "vitest";
import type { EventOps, TagEvent } from "../api/types";
import { AnalysisStore } from "./store";

const ev = (id: string, start: number): TagEvent => ({
  id, video_id: "v", kind: "event", moment: "", owner: "home", attack_phase: "", defense_phase: "", code: "tiro",
  at: start, start, end: start + 1, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("AnalysisStore", () => {
  it("applies, undoes and redoes, saving every step in order", async () => {
    const saved: EventOps[] = [];
    const store = new AnalysisStore("p", async (_, ops) => void saved.push(ops));
    store.load([ev("a", 1)]);
    store.apply({ upsert: [ev("b", 2)], delete: [] });
    store.apply({ upsert: [], delete: ["a"] });
    expect(store.events.map((e) => e.id)).toEqual(["b"]);
    store.undo();
    expect(store.events.map((e) => e.id)).toEqual(["a", "b"]);
    store.undo();
    expect(store.events.map((e) => e.id)).toEqual(["a"]);
    expect(store.getState().canRedo).toBe(true);
    store.redo();
    expect(store.events.map((e) => e.id)).toEqual(["a", "b"]);
    await tick();
    await tick();
    expect(saved.map((o) => [o.upsert.map((e) => e.id), o.delete])).toEqual([
      [["b"], []], [[], ["a"]], [["a"], []], [[], ["b"]], [["b"], []],
    ]);
  });

  it("keeps unsaved changes and retries after an error", async () => {
    let fail = true;
    const saved: EventOps[] = [];
    const store = new AnalysisStore("p", async (_, ops) => {
      if (fail) throw new Error("disco pieno");
      saved.push(ops);
    });
    store.load([]);
    store.apply({ upsert: [ev("x", 1)], delete: [] });
    await tick();
    expect(store.getState().error).toContain("disco pieno");
    expect(store.events).toHaveLength(1);
    fail = false;
    store.retry();
    await tick();
    expect(saved).toHaveLength(1);
    expect(store.getState().error).toBe("");
  });
});
