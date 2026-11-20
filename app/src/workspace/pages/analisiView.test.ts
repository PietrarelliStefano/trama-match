import { describe, expect, it } from "vitest";
import { requestAnalisiView, takeAnalisiView } from "./analisiView";

describe("analisiView", () => {
  it("keeps a request until the page takes it, once", () => {
    expect(takeAnalisiView()).toBeNull();
    requestAnalisiView("review");
    requestAnalisiView("ai");
    expect(takeAnalisiView()).toBe("ai");
    expect(takeAnalisiView()).toBeNull();
  });
});
