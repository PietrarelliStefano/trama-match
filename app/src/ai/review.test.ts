import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { applyOps } from "../analysis/tagging";
import { acceptOps, ordered, rejectOps, replaceProposalsOps } from "./review";

const ev = (id: string, start: number, end: number, extra: Partial<TagEvent> = {}): TagEvent => ({
  id, video_id: "v", kind: "moment", moment: "possesso", owner: "home", attack_phase: "sviluppo_medio", defense_phase: "",
  code: "", at: null, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed", ...extra,
});
const ai = (id: string, start: number, end: number, score: number) => ev(id, start, end, { origin: "ai", status: "proposed", ai_score: score });

describe("review of AI proposals", () => {
  it("accepting makes tags and trims the moments they overlap", () => {
    const events = [ev("m1", 0, 20), ai("p1", 10, 15, 0.8), ai("p2", 30, 40, 0.6)];
    const after = applyOps(events, acceptOps(events, [events[1], events[2]]));
    const moments = after.filter((e) => e.status === "confirmed").sort((a, b) => a.start - b.start);
    expect(moments.map((e) => [e.start, e.end, e.origin])).toEqual([[0, 10, "manual"], [10, 15, "ai"], [15, 20, "manual"], [30, 40, "ai"]]);
  });

  it("rejects without deleting, and regenerating keeps decisions", () => {
    const events = [ai("p1", 0, 5, 0.5), ai("p2", 5, 9, 0.9), ev("m1", 20, 30)];
    const rejected = applyOps(events, rejectOps([events[0]]));
    expect(rejected.find((e) => e.id === "p1")?.status).toBe("rejected");
    const ops = replaceProposalsOps(rejected, "v", [ai("p3", 40, 45, 0.7)]);
    expect(ops.delete).toEqual(["p2"]);
    expect(ordered([events[0], events[1]], "score").map((e) => e.id)).toEqual(["p2", "p1"]);
  });
});
