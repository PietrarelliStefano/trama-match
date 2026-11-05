import { useCallback, useEffect, useRef } from "react";
import type { AnalysisData, AnalysisInfo, TagEvent } from "../api/types";
import type { PreviewIn, PreviewOut } from "./phasePreview.worker";
import { propose } from "./proposals";
import type { PhaseRules } from "./rules";

export interface ProposerInput {
  data: AnalysisData;
  map: AnalysisInfo["team_map"];
  names: { home: string; away: string };
}

export type Proposer = (videoId: string, existing: TagEvent[], rules: PhaseRules) => Promise<TagEvent[]>;

interface Job {
  resolve: (tags: TagEvent[]) => void;
  reject: (e: Error) => void;
}

/**
 * `propose` away from the page (a whole match takes a moment and would freeze video and buttons). The worker starts
 * at the first request and keeps the analysis document until it changes; without a worker it runs on the page.
 * `input` must be memoised by the caller: a new object means a new analysis.
 */
export function useProposer(input: ProposerInput | null): Proposer {
  const worker = useRef<Worker | null>(null);
  const failed = useRef(false);
  const jobs = useRef(new Map<number, Job>());
  const nextId = useRef(0);
  const latest = useRef(input);
  latest.current = input;

  const stop = useCallback((reason: string) => {
    worker.current?.terminate();
    worker.current = null;
    for (const job of jobs.current.values()) job.reject(new Error(reason));
    jobs.current.clear();
  }, []);

  // A new analysis (or leaving the page): the worker and its copy of the old document go.
  useEffect(() => () => stop("Pre-analisi cambiata"), [input, stop]);

  const start = useCallback((src: ProposerInput): Worker | null => {
    if (worker.current || failed.current) return worker.current;
    try {
      const w = new Worker(new URL("./phasePreview.worker.ts", import.meta.url), { type: "module" });
      w.postMessage({ type: "data", data: src.data, map: src.map, names: src.names } satisfies PreviewIn);
      w.onmessage = ({ data }: MessageEvent<PreviewOut>) => {
        const job = jobs.current.get(data.id);
        if (!job) return;
        jobs.current.delete(data.id);
        if ("tags" in data) job.resolve(data.tags);
        else job.reject(new Error("error" in data ? data.error : "Proposte non riuscite"));
      };
      w.onerror = () => {
        failed.current = true;
        stop("worker"); // what was waiting is redone on the page
      };
      worker.current = w;
    } catch {
      failed.current = true;
    }
    return worker.current;
  }, [stop]);

  return useCallback<Proposer>((videoId, existing, rules) => {
    const src = latest.current;
    if (!src) return Promise.reject(new Error("Pre-analisi non caricata"));
    const onPage = () => propose({ data: src.data, map: src.map, videoId, names: src.names, existing, rules });
    const w = start(src);
    if (!w) return new Promise((resolve) => window.setTimeout(() => resolve(onPage()), 0));
    const id = ++nextId.current;
    return new Promise<TagEvent[]>((resolve, reject) => {
      jobs.current.set(id, { resolve, reject });
      w.postMessage({ type: "propose", id, rules, videoId, existing } satisfies PreviewIn);
    }).catch((e: Error) => {
      if (e.message === "worker") return onPage();
      throw e;
    });
  }, [start]);
}
