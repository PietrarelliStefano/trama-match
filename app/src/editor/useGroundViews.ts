import { useCallback, useRef, useState } from "react";
import { api } from "../api/client";
import { groundView, type GroundView } from "./ground";
import type { Item } from "./model";

const stretchOf = (it: Item): [number, number] | null =>
  it.kind === "clip" ? [it.src_in, it.src_out] : it.kind === "freeze" ? [it.at, it.at] : null;

/** The pitch as seen in each item's stretch of video, asked once for each stretch. */
export function useGroundViews(projectId: string) {
  const cache = useRef(new Map<string, GroundView | null | "loading">());
  const [version, setVersion] = useState(0);

  const keyOf = (it: Item) => {
    const s = stretchOf(it);
    return s ? `${it.video_id}:${s[0]}:${s[1]}` : "";
  };

  const load = useCallback(async (it: Item) => {
    const s = stretchOf(it);
    const key = keyOf(it);
    if (!s || cache.current.has(key)) return;
    cache.current.set(key, "loading");
    try {
      const res = await api.groundPlane(projectId, it.video_id, s[0], s[1]);
      cache.current.set(key, res.available ? groundView(res.samples, res.lines) : null);
    } catch {
      cache.current.delete(key);
    }
    setVersion((n) => n + 1);
  }, [projectId]);

  const viewOf = useCallback((it: Item | undefined): GroundView | null => {
    const entry = it ? cache.current.get(keyOf(it)) : null;
    return entry && entry !== "loading" ? entry : null;
  }, []);

  const forget = useCallback((videoId: string) => {
    for (const key of [...cache.current.keys()]) if (key.startsWith(`${videoId}:`)) cache.current.delete(key);
    setVersion((n) => n + 1);
  }, []);

  return { load, viewOf, forget, version };
}
