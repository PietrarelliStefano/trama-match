import { describe, expect, it } from "vitest";
import { moveOldPrefs } from "./oldPrefs";

function memory(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

describe("preferenze col nome vecchio", () => {
  it("si copiano una volta in trama-match.* e le nuove vincono", () => {
    const s = memory({ "matchmind.gara.tab": "dati", "matchmind.projects.sort": "a", "trama-match.projects.sort": "b", altro: "x" });
    expect(moveOldPrefs(s)).toBe(2);
    expect(s.dump()).toEqual({ "trama-match.gara.tab": "dati", "trama-match.projects.sort": "b", altro: "x" });
    expect(moveOldPrefs(s)).toBe(0);
  });
});
