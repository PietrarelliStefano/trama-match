import { describe, expect, it } from "vitest";
import { PAGE_LABELS, PAGES, parseRoute, routeHash } from "./router";

describe("router", () => {
  it("defaults to the projects screen", () => {
    expect(parseRoute("")).toEqual({ screen: "projects" });
    expect(parseRoute("#/qualcosa")).toEqual({ screen: "projects" });
  });
  it("parses a project page and falls back to Gara", () => {
    expect(parseRoute("#/p/abc123/analisi")).toEqual({ screen: "project", projectId: "abc123", page: "analisi" });
    expect(parseRoute("#/p/abc123/boh")).toEqual({ screen: "project", projectId: "abc123", page: "gara" });
  });
  it("reads the old Export address as the Montaggio with the export window (A1)", () => {
    expect(parseRoute("#/p/abc123/export")).toEqual({ screen: "project", projectId: "abc123", page: "editor", dialog: "export" });
    expect(routeHash(parseRoute("#/p/abc123/export"))).toBe("#/p/abc123/editor");
  });
  it("has the four steps, named as the analyst works", () => {
    expect(PAGES).toEqual(["gara", "analisi", "editor", "report"]);
    expect(PAGES.map((p) => PAGE_LABELS[p])).toEqual(["Prepara", "Analisi", "Montaggio", "Report"]);
  });
  it("round-trips", () => {
    const route = { screen: "project", projectId: "x1", page: "editor" } as const;
    expect(parseRoute(routeHash(route))).toEqual(route);
  });
});

describe("old Export address (A1)", () => {
  it("asks the Montaggio for the export window once", async () => {
    const { requestExport, takeExportRequest } = await import("./exportRequest");
    requestExport({ source: "tags" });
    expect(takeExportRequest()).toEqual({ source: "tags" });
    expect(takeExportRequest()).toBeNull();
  });
});
