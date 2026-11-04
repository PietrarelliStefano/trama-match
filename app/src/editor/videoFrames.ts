/**
 * Which frame of a video is on screen. `currentTime` is the playback clock: it runs on smoothly while the picture
 * changes 25 times a second, so it is ahead of the frame shown by anything from -25 to +28 ms (measured), and
 * whatever is placed by it (a ring on a runner, a mask) trembles against the picture at the rate of the video.
 * The browser can say which frame it presented (`requestVideoFrameCallback`): that is the time to use.
 */

const presented = new WeakMap<HTMLVideoElement, number>();
const watching = new WeakSet<HTMLVideoElement>();

/** The time of the frame the browser presented, when it agrees with the clock (an old one, after a seek, does not). */
export function presentedTime(mediaTime: number | undefined, currentTime: number): number {
  return mediaTime !== undefined && Math.abs(mediaTime - currentTime) < 0.25 ? mediaTime : currentTime;
}

/** The time of the frame on screen: asked of the browser once per video, then kept up to date by its callbacks. */
export function presentedTimeOf(video: HTMLVideoElement): number {
  if (!watching.has(video) && typeof video.requestVideoFrameCallback === "function") {
    watching.add(video);
    const follow = (_now: number, meta: { mediaTime: number }) => {
      presented.set(video, meta.mediaTime);
      video.requestVideoFrameCallback(follow);
    };
    video.requestVideoFrameCallback(follow);
  }
  return presentedTime(presented.get(video), video.currentTime);
}

/**
 * The sequence's clock from the video's: `wall` is what the clock says by itself; the video's own time wins when
 * it is close (a seek or a stall puts them far apart, and the clock then goes its own way).
 */
export function clockFromVideo(wall: number, start: number, srcIn: number, speed: number, videoTime: number): number {
  const fromVideo = start + (videoTime - srcIn) / speed;
  return Math.abs(fromVideo - wall) < 0.5 ? fromVideo : wall;
}

/** Longest time the clock waits for a video that is not ready, before going its own way. */
export const HOLD_MAX_MS = 3000;

/**
 * Whether the sequence's clock should wait for its video. If it ran on during a seek or while the video is
 * loading it would get ever further ahead, and the seek meant to catch up would start again and again: the
 * picture stays stuck. It waits, for a limited time, so a video that never comes does not stop everything.
 */
export function holdClock(seeking: boolean, readyState: number, heldMs: number): boolean {
  return (seeking || readyState < 3) && heldMs < HOLD_MAX_MS;
}
