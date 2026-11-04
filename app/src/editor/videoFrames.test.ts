import { describe, expect, it } from "vitest";
import { clockFromVideo, HOLD_MAX_MS, holdClock, presentedTime } from "./videoFrames";

describe("il fotogramma sullo schermo", () => {
  it("vale il tempo del fotogramma mostrato, se è vicino all'orologio", () => {
    expect(presentedTime(10.04, 10.083)).toBe(10.04);
    expect(presentedTime(10.12, 10.1)).toBe(10.12);   // the frame can be a little ahead of the clock
    expect(presentedTime(2, 10)).toBe(10);            // an old one, after a seek: the clock counts
    expect(presentedTime(undefined, 10)).toBe(10);
  });

  it("l'orologio della sequenza segue il fotogramma, non il tempo del video", () => {
    // A clip placed at 20 s of the sequence, taken from 311.76 s of the video, at normal speed.
    expect(clockFromVideo(22.0, 20, 311.76, 1, 313.8)).toBeCloseTo(22.04, 6);
    // Two readings in the same frame of the picture give the same time: nothing trembles between them.
    const a = clockFromVideo(22.001, 20, 311.76, 1, presentedTime(313.8, 313.82));
    const b = clockFromVideo(22.02, 20, 311.76, 1, presentedTime(313.8, 313.84));
    expect(a).toBe(b);
  });

  it("al rallentatore e con un orologio troppo distante vale l'orologio", () => {
    expect(clockFromVideo(20, 10, 100, 0.5, 105)).toBeCloseTo(20, 6);   // (105-100)/0.5 = 10 s after the start
    expect(clockFromVideo(30, 20, 311.76, 1, 313.8)).toBe(30);          // far: a seek or a stall
  });
});

describe("l'orologio aspetta il video", () => {
  it("mentre cerca o carica, ma non per sempre", () => {
    expect(holdClock(true, 4, 0)).toBe(true);
    expect(holdClock(false, 2, 0)).toBe(true);
    expect(holdClock(false, 3, 0)).toBe(false);
    expect(holdClock(true, 4, HOLD_MAX_MS)).toBe(false);
  });
});
