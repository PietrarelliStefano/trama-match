import { useEffect, useState } from "react";
import { requestExport } from "./exportRequest";

/** The four steps of the work on a match (A1): Prepara, Analisi, Montaggio, Report. Ids stay as before. */
export const PAGES = ["gara", "analisi", "editor", "report"] as const;
export type Page = (typeof PAGES)[number];

/** What each page is called in the top bar, the menu and the texts. */
export const PAGE_LABELS: Record<Page, string> = { gara: "Prepara", analisi: "Analisi", editor: "Montaggio", report: "Report" };

/**
 * `dialog: "export"`: the address of the old Export page (`#/p/<id>/export`), now the export window of the
 * Montaggio. The workspace opens the window and writes the address of the Montaggio back.
 */
export type Route = { screen: "projects" } | { screen: "project"; projectId: string; page: Page; dialog?: "export" };

export function parseRoute(hash: string): Route {
  const [, kind, id, page] = hash.replace(/^#/, "").split("/");
  if (kind === "p" && id) {
    if (page === "export") return { screen: "project", projectId: id, page: "editor", dialog: "export" };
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

/** The same address without a new step in the history (the old Export address once the window is open). */
export function replaceRoute(route: Route): void {
  const url = `${window.location.pathname}${window.location.search}${routeHash(route)}`;
  window.history.replaceState(window.history.state, "", url);
}

/** The route to show: the old Export address asks the Montaggio for its export window and becomes its address. */
function settle(route: Route): Route {
  if (route.screen !== "project" || route.dialog !== "export") return route;
  const montage: Route = { screen: "project", projectId: route.projectId, page: "editor" };
  requestExport();
  replaceRoute(montage);
  return montage;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => settle(parseRoute(window.location.hash)));
  useEffect(() => {
    const onChange = () => setRoute(settle(parseRoute(window.location.hash)));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
