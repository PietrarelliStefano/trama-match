import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { applyOps } from "../analysis/tagging";
import { acceptOps, bulkTargets, importanceGroups, ordered, rejectOps, replaceProposalsOps } from "./review";
import type { CodeRanking, RankedClip } from "./patterns";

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

  it("le proposte importate (Sportscode) accettate tengono i tagli esatti e possono sovrapporsi", () => {
    const imp = (id: string, start: number, end: number) => ev(id, start, end, { origin: "import", status: "proposed", attack_phase: "costruzione_bassa" });
    const events = [ev("m1", 0, 20), imp("s1", 5, 15), imp("s2", 10, 25)];
    const ops = acceptOps(events, [events[1], events[2]]);
    expect(ops.delete).toEqual([]);
    const after = applyOps(events, ops).filter((e) => e.status === "confirmed").sort((a, b) => a.start - b.start);
    expect(after.map((e) => [e.id, e.start, e.end])).toEqual([["m1", 0, 20], ["s1", 5, 15], ["s2", 10, 25]]);
  });

  it("«Rifai le proposte» non tocca le importate", () => {
    const events = [ai("p1", 0, 5, 0.5), ev("s1", 5, 9, { origin: "import", status: "proposed" })];
    expect(replaceProposalsOps(events, "v", []).delete).toEqual(["p1"]);
  });

  it("le azioni a soglia non scartano mai le importate", () => {
    const list = [ai("p1", 0, 5, 0.9), ai("p2", 5, 9, 0.2), ev("s1", 9, 12, { origin: "import", status: "proposed", ai_score: null }), ev("s2", 9, 12, { origin: "import", status: "proposed", ai_score: 0.1 })];
    const { reliable, doubtful } = bulkTargets(list, 0.7);
    expect(reliable.map((e) => e.id)).toEqual(["p1"]);
    // A high place in the order of importance is not a reliability: ranked imported ones are not accepted at the threshold either.
    const top = ev("s3", 12, 15, { origin: "import", status: "proposed", ai_score: 1 });
    expect(bulkTargets([...list, top], 0.7).reliable.map((e) => e.id)).toEqual(["p1"]);
    expect(doubtful.map((e) => e.id)).toEqual(["p2"]);
  });

  it("coda per importanza: per codice nell'ordine della lista, il resto per tempo", () => {
    const imp = (id: string, start: number) => ev(id, start, start + 5, { origin: "import", status: "proposed", ai_score: null });
    const proposals = [imp("a", 0), imp("b", 10), imp("c", 20), ai("p1", 30, 35, 0.8)];
    const rc = (id: string, rank: number): RankedClip => ({ id, sourceId: "v", matchId: "m", rank, score: 1 - rank / 4, reason: `r${rank}`, pattern: 0, exception: false, effective: false, E: rank === 0 ? 0.62 : null });
    const ranking = { key: "k", strengths: [rc("c", 0), rc("a", 1), rc("gone", 2), rc("b", 3)], weaknesses: [rc("b", 0), rc("a", 1), rc("c", 2)] } as unknown as CodeRanking;
    const groups = importanceGroups(proposals, [ranking], "strengths");
    expect(groups.map((g) => g.items.map((e) => e.id))).toEqual([["c", "a", "b"], ["p1"]]);
    expect(groups[0].items[0].ai_score).toBe(1);
    expect(groups[0].items[0].ai_reason).toContain("Punti di forza n. 1");
    // What the queue shows for imported proposals: the place in the list and the clip's effectiveness, not a reliability.
    expect(groups[0].figures).toEqual({ c: { E: 0.62 }, a: { E: null }, b: { E: null } });
    expect(groups[1].figures).toEqual({});
    expect(importanceGroups(proposals, [ranking], "weaknesses")[0].items.map((e) => e.id)).toEqual(["b", "a", "c"]);
  });
});
