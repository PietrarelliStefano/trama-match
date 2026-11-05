import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { parseDuration } from "./EditorInspector";
import { activeAt, addGraphic, addItems, bannerInfos, clipFromEvent, drawnGraphics, emptyDoc, insertFreeze, layout, newCard, updateItem, type Graphic, type SequenceDoc } from "./model";
import { buildRequest } from "./plan";
import { History, SaveQueue } from "./saving";
import { RETRY_AFTER_MS, shouldLoad } from "./useGroundViews";

const tag = (id: string, start: number, end: number): TagEvent => ({
  id, video_id: "v1", kind: "event", moment: "", owner: "home", attack_phase: "", defense_phase: "", code: "tiro",
  at: start + 1, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
});

const output = { width: 320, height: 180, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: true };

/** Clip, short freeze, clip, both joins dissolving. */
function dissolves(freezeLength: number, d = 0.8): SequenceDoc {
  let doc = addItems(emptyDoc(), [clipFromEvent(tag("a", 10, 14), "A"), clipFromEvent(tag("b", 30, 36), "B")]);
  const res = insertFreeze(doc, 4, freezeLength);
  doc = res.doc;
  for (const it of doc.items.slice(1)) doc = updateItem(doc, it.id, { transition: "dissolve", transition_duration: d });
  return doc;
}

describe("dissolve overlap", () => {
  it("never puts three items on screen at once", () => {
    const doc = dissolves(1);
    const placed = layout(doc);
    expect(placed.map((p) => p.item.kind)).toEqual(["clip", "freeze", "clip"]);
    // The freeze is in its own dissolve for 0.8 s: only what is left of it (minus 0.04 s) can overlap the next clip.
    expect(placed[1].overlapIn).toBeCloseTo(0.8);
    expect(placed[2].overlapIn).toBeCloseTo(1 - 0.8 - 0.04);
    for (let t = 0; t < placed[2].end; t += 0.01) expect(activeAt(placed, t).length).toBeLessThanOrEqual(2);
  });

  it("is the formula shared with render.py: min(duration, prev length - prev overlap - 0.04, length - 0.04)", () => {
    const placed = layout(dissolves(3, 1));
    expect(placed[1].overlapIn).toBeCloseTo(1);
    expect(placed[2].overlapIn).toBeCloseTo(1); // 3 - 1 - 0.04 leaves room for the whole dissolve
    const tight = layout(dissolves(0.5, 1));
    expect(tight[1].overlapIn).toBeCloseTo(0.46); // limited by its own length
    expect(tight[2].overlapIn).toBeCloseTo(0); // nothing of the freeze is free
  });

  it("leaves banner numbers as they were", () => {
    const doc = { ...dissolves(1), banner: { on: true, team: "Lazio" } };
    const infos = bannerInfos(doc);
    // The freeze is of the second action: it keeps its number.
    expect(doc.items.map((it) => infos.get(it.id)?.number)).toEqual([1, 2, 2]);
    expect(infos.get(doc.items[0].id)?.total).toBe(2);
  });
});

describe("saving the sequence", () => {
  it("sends one save at a time, the latest document last", async () => {
    const calls: string[] = [];
    let inFlight = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const queue = new SaveQueue<string>((id, doc) => {
      calls.push(`${id}:${doc}`);
      inFlight += 1;
      most = Math.max(most, inFlight);
      return new Promise<void>((resolve) => releases.push(() => {
        inFlight -= 1;
        resolve();
      }));
    });
    const tick = () => new Promise((r) => setTimeout(r, 0));
    queue.set("s1", "v1");
    void queue.flush();
    await tick();
    expect(calls).toEqual(["s1:v1"]);
    // While the first save is under way, two more changes: only the latest is sent, after it.
    queue.set("s1", "v2");
    void queue.flush();
    queue.set("s1", "v3");
    const last = queue.flush();
    await tick();
    expect(calls).toEqual(["s1:v1"]);
    releases.shift()!();
    await tick();
    releases.shift()!();
    await last;
    expect(most).toBe(1);
    expect(calls).toEqual(["s1:v1", "s1:v3"]);
    expect(queue.dirty).toBe(false);
  });

  it("keeps a failed save for the next try, unless something newer came in", async () => {
    let fail = true;
    const sent: string[] = [];
    const states: string[] = [];
    const queue = new SaveQueue<string>(async (_, doc) => {
      sent.push(doc);
      if (fail) throw new Error("rete");
    }, (_, error) => states.push(error));
    queue.set("s1", "v1");
    await queue.flush();
    expect(queue.dirty).toBe(true);
    expect(states.at(-1)).toBe("Montaggio non salvato: rete");
    fail = false;
    await queue.flush();
    expect(sent).toEqual(["v1", "v1"]);
    expect(queue.dirty).toBe(false);
    expect(states.at(-1)).toBe("");
  });

  it("waits for saves under way when there is nothing new", async () => {
    let done = false;
    const queue = new SaveQueue<string>(() => new Promise<void>((r) => setTimeout(() => {
      done = true;
      r();
    }, 5)));
    queue.set("s1", "v1");
    void queue.flush();
    await queue.flush();
    expect(done).toBe(true);
  });

  it("forgets what was not sent of a sequence being deleted", async () => {
    const sent: string[] = [];
    const queue = new SaveQueue<string>(async (id) => void sent.push(id));
    queue.set("s1", "v1");
    queue.drop("s2");
    expect(queue.dirty).toBe(true);
    queue.drop("s1");
    await queue.flush();
    expect(sent).toEqual([]);
  });
});

describe("undo history", () => {
  it("makes a slider drag or a word typed a single step", () => {
    const h = new History<number>();
    h.record(0, "g1:width", 1000);
    h.record(1, "g1:width", 1300);
    h.record(2, "g1:width", 1900);
    expect(h.past).toEqual([0]);
    h.record(3, "g1:color", 2000);
    expect(h.past).toEqual([0, 3]);
  });

  it("starts a new step after a pause, without a key, or after undo", () => {
    const h = new History<number>();
    h.record(0, "k", 0);
    h.record(1, "k", 1500);
    h.record(2, undefined, 1600);
    h.record(3, undefined, 1700);
    expect(h.past).toEqual([0, 1, 2, 3]);
    expect(h.undo(4)).toBe(3);
    h.record(3, "k", 1800);
    h.record(5, "k", 1900);
    expect(h.past).toEqual([0, 1, 2, 3]);
    expect(h.future).toEqual([]);
  });

  it("is bounded", () => {
    const h = new History<number>(3);
    for (let i = 0; i < 10; i++) h.record(i);
    expect(h.past).toEqual([7, 8, 9]);
  });
});

describe("duration of a freeze or card", () => {
  it("ignores an empty or invalid field", () => {
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("  ")).toBeNull();
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("0")).toBeNull();
    expect(parseDuration("-2")).toBeNull();
  });

  it("keeps a valid value within the limits", () => {
    expect(parseDuration("4")).toBe(4);
    expect(parseDuration("2,5")).toBe(2.5);
    expect(parseDuration("0.2")).toBe(0.5);
    expect(parseDuration("200")).toBe(60);
  });
});

describe("requests that failed", () => {
  it("are asked again only after a while", () => {
    expect(shouldLoad(undefined, 0)).toBe(true);
    expect(shouldLoad("loading", 0)).toBe(false);
    expect(shouldLoad(null, 0)).toBe(false);
    expect(shouldLoad({ samples: [], available: false }, 0)).toBe(false);
    expect(shouldLoad({ failedAt: 1000 }, 1000 + RETRY_AFTER_MS - 1)).toBe(false);
    expect(shouldLoad({ failedAt: 1000 }, 1000 + RETRY_AFTER_MS)).toBe(true);
  });
});

describe("graphics on cards", () => {
  const under: Graphic = {
    id: "g1", type: "circle", start: 0, duration: 2, fadeIn: 0, fadeOut: 0, color: "#ffd400", width: 6, under: true,
    points: [{ x: 0.5, y: 0.5 }, { x: 0.55, y: 0.52 }],
  };

  it("never go under the players, and send no layer for it", async () => {
    const card = newCard("Titolo");
    const doc = addGraphic(addItems(emptyDoc(), [card]), card.id, under);
    const item = doc.items[0];
    expect(drawnGraphics(item).every((g) => !g.under)).toBe(true);
    const asked: (string | undefined)[] = [];
    const req = await buildRequest([item], { name: "x", mode: "sequence", folder: "/x", output }, async (_, __, layer) => {
      asked.push(layer);
      return "AA";
    });
    expect(req.items[0].under).toEqual([]);
    expect(asked).not.toContain("under");
    expect(req.items[0].overlays.length).toBeGreaterThan(0);
  });

  it("stay under the players on clips", () => {
    const clip = clipFromEvent(tag("a", 10, 14), "A");
    const doc = addGraphic(addItems(emptyDoc(), [clip]), clip.id, under);
    expect(drawnGraphics(doc.items[0])[0].under).toBe(true);
  });
});
