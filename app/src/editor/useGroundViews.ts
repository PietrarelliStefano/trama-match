import { useCallback, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { groundView, type GroundView } from "./ground";
import type { Item } from "./model";

/** After a failed request, how long before the same stretch is asked again. */
export const RETRY_AFTER_MS = 30_000;

const stretchOf = (it: Item): [number, number] | null =>
  it.kind === "clip" ? [it.src_in, it.src_out] : it.kind === "freeze" ? [it.at, it.at] : null;

type Entry = GroundView | null | "loading" | { failedAt: number };

/** Whether a stretch should be asked for now: never while loading or known, after a while once it failed. */
export function shouldLoad(entry: unknown, now: number, retryAfter = RETRY_AFTER_MS): boolean {
  if (entry === undefined) return true;
  if (entry && typeof entry === "object" && "failedAt" in entry) return now - (entry as { failedAt: number }).failedAt >= retryAfter;
  return false;
}

/** The pitch as seen in each item's stretch of video, asked once for each stretch. */
export function useGroundViews(projectId: string) {
  const cache = useRef(new Map<string, Entry>());
  const [version, setVersion] = useState(0);

  const keyOf = (it: Item) => {
    const s = stretchOf(it);
    return s ? `${it.video_id}:${s[0]}:${s[1]}` : "";
  };

  const load = useCallback(async (it: Item) => {
    const s = stretchOf(it);
    const key = keyOf(it);
    if (!s || !shouldLoad(cache.current.get(key), Date.now())) return;
    cache.current.set(key, "loading");
    try {
      const res = await api.groundPlane(projectId, it.video_id, s[0], s[1]);
      cache.current.set(key, res.available ? groundView(res.samples, res.lines) : null);
    } catch {
      // Not asked again at every drawing: the video may be gone, or its analysis broken.
      cache.current.set(key, { failedAt: Date.now() });
    }
    setVersion((n) => n + 1);
  }, [projectId]);

  const viewOf = useCallback((it: Item | undefined): GroundView | null => {
    const entry = it ? cache.current.get(keyOf(it)) : null;
    return typeof entry === "function" ? entry : null;
  }, []);

  const forget = useCallback((videoId: string) => {
    for (const key of [...cache.current.keys()]) if (key.startsWith(`${videoId}:`)) cache.current.delete(key);
    setVersion((n) => n + 1);
  }, []);

  return useMemo(() => ({ load, viewOf, forget, version }), [load, viewOf, forget, version]);
}
