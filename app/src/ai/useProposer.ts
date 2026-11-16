import { useCallback, useEffect, useMemo, useRef } from "react";
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import { api } from "../api/client";
import { handle, handleMatch, type PreviewIn, type PreviewOut } from "./analysisTasks";
import type { MatchClips, MatchRequest } from "./matchClips";
import type { CodedClips, CodeRanking } from "./patterns";
import type { PhaseRules } from "./rules";
import type { TeamMetrics } from "./teamMetrics";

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
  /** The weights file (rankingSettings.choiceToFile); none = the defaults. */
  settings?: unknown;
  /** Clips of the team's other matches: they inform patterns and effectiveness, only this match is listed. */
  others?: CodedClips[];
  /** The match's own rules (ruleProfiles.effectiveRules), as for the proposals; none = the defaults. */
  rules?: PhaseRules;
}

export type Ranker = (req: RankRequest) => Promise<CodeRanking[]>;
/** Reads another match of the team in the worker (matchClips.ts): its analyses never reach the page. */
export type MatchReader = (req: MatchRequest) => Promise<MatchClips>;
/** Team shape over time of the held analysis (teamMetrics.ts). */
export type MetricsReader = (secondHalf: number | null, rules?: PhaseRules) => Promise<TeamMetrics>;

type Request = Exclude<PreviewIn, { type: "data" }>;
type Body<T extends Request> = T extends unknown ? Omit<T, "id"> : never;

interface Job {
  resolve: (out: PreviewOut) => void;
  reject: (e: Error) => void;
}

/**
 * The analysis work away from the page (a whole match takes a moment and would freeze video and buttons): proposals
 * (`propose`), the ranking of imported tags (`rank`, patterns.ts) and the reading of the team's other matches
 * (`match`), in one worker that keeps the analysis document until it changes. Without a worker the same code runs on
 * the page (analysisTasks).
 * `input` must be memoised by the caller: a new object means a new analysis.
 */
export function useAnalysisWorker(input: ProposerInput | null): { propose: Proposer; rank: Ranker; match: MatchReader; metrics: MetricsReader } {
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

  const start = useCallback((src: ProposerInput | null): Worker | null => {
    if (worker.current || failed.current) return worker.current;
    try {
      const w = new Worker(new URL("./phasePreview.worker.ts", import.meta.url), { type: "module" });
      if (src) w.postMessage({ type: "data", data: src.data, map: src.map, names: src.names } satisfies PreviewIn);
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
    // A ranking without a pre-analysis is the order the tags' own outcomes give: little work, done on the page.
    if (!src && body.type === "rank") {
      return new Promise((resolve, reject) => window.setTimeout(() => {
        const out = handle(null, { ...body, id: 0 });
        if ("error" in out) reject(new Error(out.error));
        else resolve(out);
      }, 0));
    }
    // Another match needs no analysis held; everything else does.
    if (!src && body.type !== "match") return Promise.reject(new Error("Pre-analisi non caricata"));
    const onPage = async () => {
      const out = body.type === "match" ? await handleMatch(api, { ...body, id: 0 }) : handle({ type: "data", ...src! }, { ...body, id: 0 } as Exclude<Request, { type: "match" }>);
      if ("error" in out) throw new Error(out.error);
      return out;
    };
    const w = start(src);
    if (!w) return new Promise((resolve, reject) => window.setTimeout(() => onPage().then(resolve, reject), 0));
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

  const match = useCallback<MatchReader>(async (req) => {
    const out = await run({ type: "match", ...req });
    if (!("match" in out)) throw new Error("Lettura della gara non riuscita");
    return out.match;
  }, [run]);

  const metrics = useCallback<MetricsReader>(async (secondHalf, rules) => {
    const out = await run({ type: "metrics", secondHalf, rules });
    if (!("metrics" in out)) throw new Error("Metriche non riuscite");
    return out.metrics;
  }, [run]);

  return useMemo(() => ({ propose, rank, match, metrics }), [propose, rank, match, metrics]);
}

/** Only the proposals (see useAnalysisWorker). */
export function useProposer(input: ProposerInput | null): Proposer {
  return useAnalysisWorker(input).propose;
}
