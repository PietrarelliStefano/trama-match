import { describe, expect, it } from "vitest";
import { formatSpan, moved, positionMessage, summaryCounts, summaryHeadline } from "./nightQueue";

const result = (status: "done" | "failed" | "skipped") => ({ project_id: "p", video_id: "v", status, reason: "", duration_s: 60, finished_at: "" });

describe("coda notturna", () => {
  it("dice dove aspetta la pre-analisi", () => {
    expect(positionMessage(1)).toBe("Pre-analisi avviata.");
    expect(positionMessage(undefined)).toBe("Pre-analisi avviata.");
    expect(positionMessage(3)).toBe("Pre-analisi in coda: 3ª. La coda si vede in Gare.");
  });

  it("riassume la notte", () => {
    expect(summaryCounts({ items: [result("done")] })).toBe("1 pre-analisi fatta");
    expect(summaryCounts({ items: [result("done"), result("done"), result("failed"), result("skipped"), result("skipped")] })).toBe(
      "2 pre-analisi fatte, 1 non riuscita, 2 saltate",
    );
    const finished = new Date(2026, 11, 4, 4, 12).toISOString();
    expect(summaryHeadline({ started_at: "", finished_at: finished, seen: false, items: [result("done"), result("failed")] })).toBe(
      "Coda finita alle 04:12: 1 pre-analisi fatta, 1 non riuscita.",
    );
  });

  it("sposta solo i lavori in attesa", () => {
    const items = [
      { id: "a", status: "running" as const },
      { id: "b", status: "waiting" as const },
      { id: "c", status: "waiting" as const },
      { id: "d", status: "waiting" as const },
    ];
    expect(moved(items, "d", "top")).toEqual(["d", "b", "c"]);
    expect(moved(items, "c", "up")).toEqual(["c", "b", "d"]);
    expect(moved(items, "b", "up")).toEqual(["b", "c", "d"]);
    expect(moved(items, "b", "down")).toEqual(["c", "b", "d"]);
    expect(moved(items, "d", "down")).toEqual(["b", "c", "d"]);
    expect(moved(items, "a", "top")).toEqual(["b", "c", "d"]);
  });

  it("scrive le durate", () => {
    expect(formatSpan(40)).toBe("40 s");
    expect(formatSpan(12 * 60)).toBe("12 min");
    expect(formatSpan(65 * 60)).toBe("1 h 05 min");
    expect(formatSpan(null)).toBe("");
  });
});
