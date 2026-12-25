import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { AnalysisInfo } from "../api/types";
import { followAnalysis } from "./followAnalysis";

const info = (status: string, progress: number) => ({ status, progress }) as AnalysisInfo;
const lost = () => new ApiError("non risponde", 0);

describe("followAnalysis", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function follow(answers: (AnalysisInfo | Error)[]) {
    const log: string[] = [];
    const get = vi.fn(async () => {
      const a = answers.shift();
      if (!a) throw new Error("asked too many times");
      if (a instanceof Error) throw a;
      return a;
    });
    const stop = followAnalysis(get, { info: (i) => log.push(`${i?.status} ${i?.progress}`), error: (m) => log.push(m ? "errore" : "risolto") });
    return { log, get, stop };
  }

  it("goes on after a lost answer, without a word", async () => {
    const { log, get } = follow([info("running", 0), lost(), info("running", 0.2), info("done", 1)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log).toEqual(["running 0", "running 0.2", "done 1"]);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("says it after three in a row and takes it back when the engine answers", async () => {
    const { log } = follow([info("running", 0), lost(), lost(), lost(), info("done", 1)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log).toEqual(["running 0", "errore", "risolto", "done 1"]);
  });

  it("no answer from the start is said at once; a missing video is not asked for again", async () => {
    const first = follow([lost(), info("done", 1)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(first.log).toEqual(["errore", "risolto", "done 1"]);
    const gone = follow([new ApiError("Non trovato", 404)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gone.get).toHaveBeenCalledTimes(1);
  });

  it("stops when told", async () => {
    const { get, stop } = follow([info("running", 0)]);
    await vi.advanceTimersByTimeAsync(10);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
