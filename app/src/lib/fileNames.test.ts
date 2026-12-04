import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The Mac disk ignores letter case: `./MatchTransfer` can open `matchTransfer.ts` instead of `MatchTransfer.tsx`,
// and the build breaks there while it passes here on Linux. Two modules in one folder must differ by more than case.
const MODULE = /\.(ts|tsx)$/;
const TEST_OR_WORKER = /\.(test|perf\.test|worker)\.(ts|tsx)$/;

function walk(dir: URL, out: string[][]): void {
  const entries = readdirSync(dir, { withFileTypes: true });
  const byStem = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.isDirectory()) { walk(new URL(`${e.name}/`, dir), out); continue; }
    if (!MODULE.test(e.name) || TEST_OR_WORKER.test(e.name)) continue;
    const stem = e.name.replace(MODULE, "");
    const key = stem.toLowerCase();
    if (!byStem.has(key)) byStem.set(key, new Set());
    byStem.get(key)!.add(e.name);
  }
  for (const names of byStem.values()) {
    if (new Set([...names].map((n) => n.replace(MODULE, ""))).size > 1) out.push([...names].sort());
  }
}

describe("module file names", () => {
  it("never differ only in letter case inside a folder", () => {
    const clashes: string[][] = [];
    walk(new URL("../", import.meta.url), clashes);
    expect(clashes).toEqual([]);
  });
});
