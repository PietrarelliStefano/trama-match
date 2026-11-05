import { describe, expect, it } from "vitest";
import { isTyping } from "./keys";

// No DOM in the test environment: minimal element stand-ins.
function el(tagName: string, attrs: { type?: string; readOnly?: boolean; isContentEditable?: boolean } = {}) {
  return {
    nodeType: 1,
    tagName,
    readOnly: attrs.readOnly ?? false,
    isContentEditable: attrs.isContentEditable ?? false,
    getAttribute: (name: string) => (name === "type" ? attrs.type ?? null : null),
  } as unknown as EventTarget;
}

describe("isTyping", () => {
  it("is true for text-like fields", () => {
    expect(isTyping(el("INPUT"))).toBe(true);
    for (const type of ["text", "search", "number", "TEXT"]) expect(isTyping(el("INPUT", { type }))).toBe(true);
    expect(isTyping(el("TEXTAREA"))).toBe(true);
    expect(isTyping(el("DIV", { isContentEditable: true }))).toBe(true);
  });
  it("is false for buttons, toggles, sliders, selects and null", () => {
    for (const type of ["checkbox", "radio", "range", "button", "color", "file", "submit"]) {
      expect(isTyping(el("INPUT", { type }))).toBe(false);
    }
    expect(isTyping(el("SELECT"))).toBe(false);
    expect(isTyping(el("BUTTON"))).toBe(false);
    expect(isTyping(null)).toBe(false);
    expect(isTyping(window_like())).toBe(false);
  });
  it("is false for read-only fields", () => {
    expect(isTyping(el("INPUT", { type: "text", readOnly: true }))).toBe(false);
    expect(isTyping(el("TEXTAREA", { readOnly: true }))).toBe(false);
  });
});

function window_like(): EventTarget {
  return {} as EventTarget;
}
