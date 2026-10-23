import { describe, expect, it } from "vitest";
import { parseRoute, routeHash } from "./router";

describe("router", () => {
  it("defaults to the projects screen", () => {
    expect(parseRoute("")).toEqual({ screen: "projects" });
    expect(parseRoute("#/qualcosa")).toEqual({ screen: "projects" });
  });
  it("parses a project page and falls back to Gara", () => {
    expect(parseRoute("#/p/abc123/analisi")).toEqual({ screen: "project", projectId: "abc123", page: "analisi" });
    expect(parseRoute("#/p/abc123/boh")).toEqual({ screen: "project", projectId: "abc123", page: "gara" });
  });
  it("round-trips", () => {
    const route = { screen: "project", projectId: "x1", page: "editor" } as const;
    expect(parseRoute(routeHash(route))).toEqual(route);
  });
});
