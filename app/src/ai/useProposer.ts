import { useCallback, useEffect, useMemo, useRef } from "react";
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { handle, type PreviewIn, type PreviewOut } from "./analysisTasks";
import type { CodeRanking } from "./patterns";
import type { PhaseRules } from "./rules";

export interface ProposerInput {
  data: AnalysisData;
  map: AnalysisInfo["team_map"];
  names: { home: string; away: string };
}

export type Proposer = (videoId: string, existing: TagEvent[], rules: PhaseRules) => Promise<TagEvent[]>;

export interface RankRequest {
  videoId: string;
  /** The match (project): recurrence counts matches. */
  matchId: string;
  team: TeamSide;
  /** The tags to rank (e.g. the Sportscode import) and the video's other tags (outcome evidence). */
  tags: TagEvent[];
  context: TagEvent[];
}

export type Ranker = (req: RankRequest) => Promise<CodeRanking[]>;

type Request = Exclude<PreviewIn, { type: "data" }>;
type Body<T extends Request> = T extends unknown ? Omit<T, "id"> : never;

interface Job {
  resolve: (out: PreviewOut) => void;
  reject: (e: Error) => void;
}

/**
 * The analysis work away from the page (a whole match takes a moment and would freeze video and buttons): proposals
 * (`propose`) and the ranking of imported tags (`rank`, patterns.ts), in one worker that keeps the analysis document
 * until it changes. Without a worker the same code runs on the page (analysisTasks.handle).
 * `input` must be memoised by the caller: a new object means a new analysis.
 */
export function useAnalysisWorker(input: ProposerInput | null): { propose: Proposer; rank: Ranker } {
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
        if ("error" in data) job.reject(new Error(data.error));
        else job.resolve(data);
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

  const run = useCallback((body: Body<Request>): Promise<PreviewOut> => {
    const src = latest.current;
    if (!src) return Promise.reject(new Error("Pre-analisi non caricata"));
    const onPage = () => {
      const out = handle({ type: "data", ...src }, { ...body, id: 0 } as Request);
      if ("error" in out) throw new Error(out.error);
      return out;
    };
    const w = start(src);
    if (!w) return new Promise((resolve, reject) => window.setTimeout(() => {
      try {
        resolve(onPage());
      } catch (e) {
        reject(e);
      }
    }, 0));
    const id = ++nextId.current;
    return new Promise<PreviewOut>((resolve, reject) => {
      jobs.current.set(id, { resolve, reject });
      w.postMessage({ ...body, id } as Request);
    }).catch((e: Error) => {
      if (e.message === "worker") return onPage();
      throw e;
    });
  }, [start]);

  const propose = useCallback<Proposer>(async (videoId, existing, rules) => {
    const out = await run({ type: "propose", rules, videoId, existing });
    if (!("tags" in out)) throw new Error("Proposte non riuscite");
    return out.tags;
  }, [run]);

  const rank = useCallback<Ranker>(async (req) => {
    const out = await run({ type: "rank", ...req });
    if (!("ranking" in out)) throw new Error("Ordine non riuscito");
    return out.ranking;
  }, [run]);

  return useMemo(() => ({ propose, rank }), [propose, rank]);
}

/** Only the proposals (see useAnalysisWorker). */
export function useProposer(input: ProposerInput | null): Proposer {
  return useAnalysisWorker(input).propose;
}
