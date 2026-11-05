import { describe, expect, it } from "vitest";
import { possessions, propose } from "./proposals";
import { syntheticMatch } from "./synthetic";

const map = { "0": "home", "1": "away", home_attacks: "right" } as const;
const names = { home: "Casa", away: "Ospiti" };
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
};
const withoutIds = (list: ReturnType<typeof propose>) => list.map(({ id: _id, ...rest }) => rest);

describe("proposte su una partita intera sintetica (28k campioni)", () => {
  it("danno esattamente le proposte della versione lenta (ricerca binaria, voli limitati a SHOT_FLIGHT_S)", () => {
    // Fingerprint taken from the linear-scan implementation (before binary searches and bounded scans),
    // with the names below: same moments, events, times, scores and reasons.
    const out = withoutIds(propose({ data: syntheticMatch(), map, videoId: "v", names: { home: "A", away: "B" } }));
    expect(out).toHaveLength(318);
    expect(fnv(JSON.stringify(out))).toBe("d64b9008");
  }, 30_000);

  it("sono deterministiche e restano tra i tratti di gioco", () => {
    const data = syntheticMatch(6000, 3);
    const a = withoutIds(propose({ data, map, videoId: "v", names }));
    const b = withoutIds(propose({ data: syntheticMatch(6000, 3), map, videoId: "v", names }));
    expect(a).toEqual(b);
    const kinds = new Set(a.map((e) => (e.kind === "event" ? e.code : e.moment)));
    expect(kinds.has("possesso")).toBe(true);
    expect(kinds.has("transizione")).toBe(true);
    expect(possessions({ data, map, videoId: "v", names }).length).toBeGreaterThan(10);
  });
});
