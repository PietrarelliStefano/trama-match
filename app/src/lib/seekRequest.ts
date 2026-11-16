/**
 * «Vai al minuto» from outside the page that owns the video (the command palette): the request waits here until
 * the page with the player is on screen, has that video open and has finished placing it.
 *
 *   requestSeek({ projectId, videoId, t });                                   // whoever asks
 *   useSeekRequests(projectId, video.id, (t) => player.seek(t), setVideoId, ready);   // the page with the player
 */
import { useEffect, useSyncExternalStore } from "react";

export interface SeekRequest {
  projectId: string;
  videoId: string;
  t: number;
}

let pending: SeekRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function requestSeek(request: SeekRequest): void {
  pending = request;
  emit();
}

export const pendingSeek = (): SeekRequest | null => pending;

/** Takes the request for this video, if there is one: it is served once. */
export function takeSeek(projectId: string, videoId: string): number | null {
  if (!pending || pending.projectId !== projectId || pending.videoId !== videoId) return null;
  const t = pending.t;
  pending = null;
  return t;
}

/**
 * The page with the player serves the requests: another video of the match is opened first (`selectVideo`), then
 * the player seeks once `ready` (the video placed where the page wanted it: the request must come after that).
 */
export function useSeekRequests(projectId: string, videoId: string, seek: (t: number) => void, selectVideo?: (videoId: string) => void, ready = true): void {
  const request = useSyncExternalStore(subscribe, pendingSeek);
  useEffect(() => {
    if (!request || request.projectId !== projectId) return;
    if (request.videoId !== videoId) {
      selectVideo?.(request.videoId);
      return;
    }
    if (!ready) return;
    const t = takeSeek(projectId, videoId);
    if (t !== null) seek(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, projectId, videoId, ready]);
}
