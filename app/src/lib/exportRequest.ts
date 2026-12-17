/**
 * Asks the Montaggio to open its export window from outside (A1): the old Export address, the «next step» of a
 * match, the menu. The request waits until the page is there (it may still be opening) and is used once.
 */
import { useEffect, useRef } from "react";

export interface ExportRequest {
  /** Start from «Clip dai tag» (the montage is empty, or the analyst asked for the tags). */
  source?: "tags";
}

let pending: ExportRequest | null = null;
const listeners = new Set<() => void>();

export function requestExport(request: ExportRequest = {}): void {
  pending = request;
  listeners.forEach((l) => l());
}

/** Takes the pending request, if any: exported for the tests. */
export function takeExportRequest(): ExportRequest | null {
  const request = pending;
  pending = null;
  return request;
}

/** Calls `open` with each request, including one made before the page was mounted. */
export function useExportRequest(open: (request: ExportRequest) => void, ready = true): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!ready) return;
    const consume = () => {
      const request = takeExportRequest();
      if (request) latest.current(request);
    };
    consume();
    listeners.add(consume);
    return () => void listeners.delete(consume);
  }, [ready]);
}
