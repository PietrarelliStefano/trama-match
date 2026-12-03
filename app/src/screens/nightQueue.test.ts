import { describe, expect, it } from "vitest";
import { durationText, hasNewSummary, itemDetail, moveItem, pendingCount, summaryText } from "./nightQueue";

const items = [
  { id: "a", status: "done" as const },
  { id: "b", status: "waiting" as const },
  { id: "c", status: "waiting" as const },
  { id: "d", status: "waiting" as const },
];

describe("coda notturna", () => {
  it("sposta solo tra i lavori in attesa", () => {
    expect(moveItem(items, "c", -1)).toEqual(["c", "b", "d"]);
    expect(moveItem(items, "c", 1)).toEqual(["b", "d", "c"]);
    expect(moveItem(items, "b", -1)).toEqual(["b", "c", "d"]);   // already first
    expect(moveItem(items, "a", 1)).toEqual(["b", "c", "d"]);    // finished: does not move
  });

  it("dice le durate", () => {
    expect(durationText(40)).toBe("40 s");
    expect(durationText(720)).toBe("12 min");
    expect(durationText(3900)).toBe("1 h 05 min");
    expect(durationText(null)).toBe("");
  });

  it("riassume la notte", () => {
    expect(summaryText({ done: 2, error: 1, skipped: 1, waiting: 0 })).toBe("2 fatti, 1 non riuscito, 1 saltato");
    expect(summaryText({ done: 1, error: 0, skipped: 0, waiting: 1 })).toBe("1 fatto · 1 ancora in coda");
    expect(summaryText({ done: 0, error: 0, skipped: 0, waiting: 2 })).toBe("nessun lavoro finito · 2 ancora in coda");
  });

  it("mostra il riepilogo solo a coda finita e non ancora letto", () => {
    const run = { state: "idle" as const, started_at: "x", finished_at: "y", seen: false, stopped: "" };
    expect(hasNewSummary({ run })).toBe(true);
    expect(hasNewSummary({ run: { ...run, seen: true } })).toBe(false);
    expect(hasNewSummary({ run: { ...run, state: "running" } })).toBe(false);
    expect(hasNewSummary({ run: { ...run, finished_at: null } })).toBe(false);
    expect(hasNewSummary(null)).toBe(false);
  });

  it("conta ciò che resta e dice il perché", () => {
    expect(pendingCount({ items: [...items, { id: "e", status: "running" }] as never })).toBe(4);
    expect(itemDetail({ status: "error", error: "Calibrazione impossibile", note: "", seconds: 10, progress: null })).toBe("Calibrazione impossibile");
    expect(itemDetail({ status: "done", error: "", note: "Già pronto.", seconds: 75, progress: null })).toBe("1 min · Già pronto.");
    expect(itemDetail({ status: "running", error: "", note: "", seconds: null, progress: 0.42 })).toBe("42%");
    expect(itemDetail({ status: "waiting", error: "", note: "Modelli AI non installati", seconds: null, progress: null })).toBe("Modelli AI non installati");
  });
});
