import { describe, expect, it } from "vitest";
import { formatBytes, formatDuration, formatTime, resolutionLabel } from "./format";

describe("formatTime", () => {
  it("formats minutes and seconds", () => {
    expect(formatTime(0)).toBe("00:00");
    expect(formatTime(754.4)).toBe("12:34");
  });
  it("adds hours past one hour", () => {
    expect(formatTime(3723)).toBe("1:02:03");
  });
  it("adds frames when fps is given", () => {
    expect(formatTime(12.52, 25)).toBe("00:12.13");
    expect(formatTime(1.999, 25)).toBe("00:01.24");
  });
  it("clamps invalid values", () => {
    expect(formatTime(-5)).toBe("00:00");
    expect(formatTime(Number.NaN)).toBe("00:00");
  });
});

describe("other formatters", () => {
  it("formats durations", () => {
    expect(formatDuration(0)).toBe("—");
    expect(formatDuration(2730)).toBe("46 min");
    expect(formatDuration(5700)).toBe("1 h 35 min");
  });
  it("formats sizes", () => {
    expect(formatBytes(3 * 1024 ** 3)).toBe("3,0 GB");
    expect(formatBytes(250 * 1024 ** 2)).toBe("250 MB");
  });
  it("labels resolutions", () => {
    expect(resolutionLabel(1920, 1080)).toBe("1080p");
    expect(resolutionLabel(3840, 2160)).toBe("4K");
  });
});
