import { describe, expect, it } from "vitest";
import { DEFAULT_RULES } from "./rules";
import { RANKING_DEFAULTS } from "./patterns";

// A4: the starting profiles change no number. Written before A4 touched anything; a change here is a change of a
// default, which goes through the bench (docs/STATO.md), never with an interface block.
describe("valori predefiniti", () => {
  it("regole delle proposte", () => expect(DEFAULT_RULES).toMatchSnapshot());
  it("pesi dell'ordine per importanza", () => expect(RANKING_DEFAULTS).toMatchSnapshot());
});
