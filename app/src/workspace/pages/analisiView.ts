/**
 * Asks the Analisi page to show a view («Taggare», «Rivedere», «Impostazioni AI» or the Regole window) from outside:
 * the «next step» of a match, Prepara › «Regole dell'AI». The request waits until the page is there (it may still be opening) and is used once.
 */
import { useEffect, useRef } from "react";

export type AnalisiView = "tag" | "review" | "ai" | "rules";

let pending: AnalisiView | null = null;
const listeners = new Set<() => void>();

export function requestAnalisiView(view: AnalisiView): void {
  pending = view;
  listeners.forEach((l) => l());
}

/** Takes the pending request, if any: exported for the tests. */
export function takeAnalisiView(): AnalisiView | null {
  const view = pending;
  pending = null;
  return view;
}

/** Calls `show` with each request, including one made before the page was mounted. */
export function useAnalisiView(show: (view: AnalisiView) => void): void {
  const latest = useRef(show);
  latest.current = show;
  useEffect(() => {
    const consume = () => {
      const view = takeAnalisiView();
      if (view) latest.current(view);
    };
    consume();
    listeners.add(consume);
    return () => void listeners.delete(consume);
  }, []);
}
