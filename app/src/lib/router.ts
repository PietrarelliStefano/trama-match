import { useEffect, useState } from "react";

export const PAGES = ["gara", "analisi", "editor", "export", "report"] as const;
export type Page = (typeof PAGES)[number];

export type Route = { screen: "projects" } | { screen: "project"; projectId: string; page: Page };

export function parseRoute(hash: string): Route {
  const [, kind, id, page] = hash.replace(/^#/, "").split("/");
  if (kind === "p" && id) {
    return { screen: "project", projectId: id, page: PAGES.includes(page as Page) ? (page as Page) : "gara" };
  }
  return { screen: "projects" };
}

export function routeHash(route: Route): string {
  return route.screen === "projects" ? "#/" : `#/p/${route.projectId}/${route.page}`;
}

export function navigate(route: Route): void {
  window.location.hash = routeHash(route);
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
