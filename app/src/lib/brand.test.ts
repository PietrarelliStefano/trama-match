import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The program is «Trama Match» (docs/RINOMINA.md): the old name never reaches the interface. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|md)$/.test(n) ? [p] : [];
  });
}

describe("marchio", () => {
  it("nessun «MatchMind» nei testi dell'interfaccia", () => {
    const src = join(__dirname, "..");
    const found = files(src)
      .filter((f) => !f.endsWith("brand.test.ts"))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split("\n")
          // The header name of the PDF warning changes with the engine (docs/RINOMINA.md, passo 2).
          .filter((l) => /MatchMind/.test(l) && !/X-MatchMind-Warning/.test(l))
          .map((l) => `${f}: ${l.trim()}`),
      );
    expect(found).toEqual([]);
  });
});
