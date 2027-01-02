import { describe, expect, it } from "vitest";
import type { SetPieceDoc } from "../api/types";
import type { Computed } from "./compute";
import { safeComputed, safeOnly, safeSetPieces } from "./safe";
import { zones } from "./zones";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const zone = (tag: number, ai: number) => ({ items: [{ x: 1, y: 1 }] as any[], tag, ai });
const computed = (): Computed => ({
  zones: { matches: 1, analysed: 1, team: { buildUp: zone(0, 1), entries: zone(1, 0), crosses: zone(0, 1), recoveries: zone(0, 1), progression: zone(0, 1) }, conceded: zones([]).conceded },
  zonesSafe: { matches: 1, analysed: 1, team: { ...zones([]).team, entries: zone(1, 0) }, conceded: zones([]).conceded },
  shapes: { p1: { analysed: true, stretches: [] } as unknown as Computed["shapes"][string] },
  metrics: { values: { in: {}, out: {} }, seconds: { in: 60, out: 60 }, matches: 1 } as unknown as Computed["metrics"],
  setPlays: { plays: [{ kind: "corner", own: true, side: 0, zone: null, attBox: 4, attEdge: 1, defBox: 5, defEdge: 1, marking: "zona" }] as unknown as Computed["setPlays"]["plays"], tags: [] },
});

const pieces: SetPieceDoc = {
  for: [
    { kind: "text", id: "corner_takers", title: "CORNER", text: "10 ZACCAGNI" },
    { kind: "table", id: "corner", title: "Corner a favore", columns: ["A"], rows: [{ label: "In area", cells: ["4"] }] },
    { kind: "text", id: "jumpers", title: "Saltatori", text: "4 GILA (190)" },
    { kind: "text", id: "penalties", title: "RIGORISTI", text: "14 NOSLIN" },
  ],
  against: [
    { kind: "table", id: "fk_lateral", title: "PUNIZIONE LATERALE", columns: ["Volte"], rows: [{ label: "A ZONA", cells: ["2"] }] },
    { kind: "text", id: "against_notes", title: "Note", text: "" },
  ],
} as SetPieceDoc;

describe("Solo dati sicuri (R1)", () => {
  it("acceso di base, anche sui report fatti prima", () => {
    expect(safeOnly({})).toBe(true);
    expect(safeOnly({ safe_only: false })).toBe(false);
  });

  it("toglie pre-analisi, assetto medio, forme dal tracking e numeri delle palle inattive", () => {
    const c = computed();
    const s = safeComputed({}, c)!;
    expect(s.zones).toBe(c.zonesSafe);
    expect(s.zones.team.buildUp.items).toEqual([]);
    expect(s.zones.team.entries.items.length).toBe(1);
    expect(s.metrics).toBeNull();
    expect(s.shapes).toEqual({});
    expect(s.setPlays.plays).toEqual([]);
    // Off: everything as computed.
    expect(safeComputed({ safe_only: false }, c)).toBe(c);
    expect(safeComputed({}, null)).toBeNull();
  });

  it("palle inattive: battitori e rigoristi sì, saltatori e tabelle calcolate no; modificate dall'analista restano tutte", () => {
    const s = safeSetPieces({}, pieces);
    expect(s.for.map((i) => i.id)).toEqual(["corner_takers", "penalties"]);
    expect(s.against.map((i) => i.id)).toEqual(["against_notes"]);
    expect(safeSetPieces({ set_pieces: pieces }, pieces)).toBe(pieces);
    expect(safeSetPieces({ safe_only: false }, pieces)).toBe(pieces);
  });
});
