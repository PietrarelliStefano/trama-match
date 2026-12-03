/**
 * The background jobs of a match in one place: video preparation (proxy), pre-analysis, imports of outside data
 * and exports. One poller per match, shared by everything on screen that wants to know (the indicator in the top
 * bar, the match header, the Export page…): whoever calls `useJobs(projectId)` gets the same list and no extra
 * requests.
 *
 *   const { jobs, active } = useJobs(projectId, project.videos);   // list for this match, newest first
 *   void refreshJobs(projectId);                                   // right after starting or cancelling a job
 *   const off = onJobEnd((job, projectId) => …);                   // a job went from pending/running to done/error/cancelled
 *
 * Progress is always 0…1. A job id is `<kind>:<id of the engine>` (`rawId` is the engine's own id).
 * The engine routes are the existing ones (project videos, `/analysis` per video, `/external/jobs`, `/exports`).
 */
import { useEffect, useSyncExternalStore } from "react";
import { api } from "../api/client";
import type { AnalysisInfo, ExportJob, ExternalJob, Video } from "../api/types";
import type { Page } from "./router";

export type JobKind = "proxy" | "analysis" | "import" | "export";
export type JobStatus = "pending" | "running" | "done" | "error" | "cancelled";

export interface Job {
  /** `<kind>:<rawId>`: unique among the jobs of a match. */
  id: string;
  kind: JobKind;
  /** The engine's id: video id for proxy and analysis, job id for imports and exports. */
  rawId: string;
  /** What it is, in Italian: «Pre-analisi · primo-tempo.mp4». */
  label: string;
  status: JobStatus;
  /** 0…1. */
  progress: number;
  /** The step in progress, when the engine says it. */
  step: string;
  error: string;
  /** The page where the job is followed (and its result is). */
  page: Page;
  finishedAt: string | null;
}

export interface JobsState {
  /** Running first, then the finished ones, newest first. */
  jobs: Job[];
  /** Pending or running. */
  active: Job[];
  /** False until the first answer of the engine. */
  loaded: boolean;
}

export const isActive = (job: Pick<Job, "status">): boolean => job.status === "pending" || job.status === "running";

const KIND_NAMES: Record<JobKind, string> = {
  proxy: "Preparazione del video",
  analysis: "Pre-analisi",
  import: "Importazione",
  export: "Export",
};
export const jobKindName = (kind: JobKind): string => KIND_NAMES[kind];

const clamp = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

export interface JobSources {
  videos?: Pick<Video, "id" | "file_name" | "proxy_status" | "proxy_progress" | "proxy_error">[];
  analyses?: (AnalysisInfo | null)[];
  imports?: ExternalJob[];
  exports?: ExportJob[];
}

/** How many finished jobs of each kind stay in the list. */
export const KEEP_FINISHED = 3;

/** The engine's answers → one list. Pure. */
export function collectJobs(sources: JobSources): Job[] {
  const jobs: Job[] = [];
  const names = new Map((sources.videos ?? []).map((v) => [v.id, v.file_name]));
  for (const v of sources.videos ?? []) {
    // A playable video has no proxy ("none"); a finished one is not news.
    if (v.proxy_status !== "pending" && v.proxy_status !== "running" && v.proxy_status !== "error") continue;
    jobs.push({
      id: `proxy:${v.id}`, kind: "proxy", rawId: v.id, label: `${KIND_NAMES.proxy} · ${v.file_name}`,
      status: v.proxy_status, progress: clamp(v.proxy_progress), step: "", error: v.proxy_error ?? "", page: "gara", finishedAt: null,
    });
  }
  for (const a of sources.analyses ?? []) {
    if (!a) continue;
    const name = names.get(a.video_id);
    jobs.push({
      id: `analysis:${a.video_id}`, kind: "analysis", rawId: a.video_id, label: name ? `${KIND_NAMES.analysis} · ${name}` : KIND_NAMES.analysis,
      status: a.status, progress: a.status === "done" ? 1 : clamp(a.progress), step: "", error: a.error ?? "", page: "analisi", finishedAt: a.finished_at,
    });
  }
  for (const j of sources.imports ?? []) {
    jobs.push({
      id: `import:${j.id}`, kind: "import", rawId: j.id, label: j.label ? `${KIND_NAMES.import} · ${j.label}` : KIND_NAMES.import,
      status: j.status, progress: j.status === "done" ? 1 : clamp(j.progress), step: j.step ?? "", error: j.error ?? "", page: "gara", finishedAt: j.finished_at,
    });
  }
  for (const j of sources.exports ?? []) {
    if (j.status === "queued") continue;   // waiting for the night queue: followed in Gare › Coda
    jobs.push({
      id: `export:${j.id}`, kind: "export", rawId: j.id, label: j.name ? `${KIND_NAMES.export} · ${j.name}` : KIND_NAMES.export,
      status: j.status, progress: j.status === "done" ? 1 : clamp(j.progress), step: (j as { step?: string }).step ?? "", error: j.error ?? "", page: "export",
      finishedAt: j.finished_at,
    });
  }
  const running = jobs.filter(isActive);
  const finished = jobs
    .filter((j) => !isActive(j))
    .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
  const kept: Job[] = [];
  const perKind = new Map<JobKind, number>();
  for (const j of finished) {
    const n = perKind.get(j.kind) ?? 0;
    if (n >= KEEP_FINISHED) continue;
    perKind.set(j.kind, n + 1);
    kept.push(j);
  }
  return [...running, ...kept];
}

/** The jobs that were going in `before` and are over in `after`. Pure. */
export function endedJobs(before: Job[], after: Job[]): Job[] {
  const going = new Set(before.filter(isActive).map((j) => j.id));
  return after.filter((j) => going.has(j.id) && !isActive(j));
}

/** «Pre-analisi 42%», «2 lavori in corso», «» with nothing going. Pure. */
export function jobsSummary(active: Job[]): string {
  if (active.length === 0) return "";
  if (active.length > 1) return `${active.length} lavori in corso`;
  const job = active[0];
  return job.status === "pending" ? `${KIND_NAMES[job.kind]} in coda` : `${KIND_NAMES[job.kind]} ${Math.round(job.progress * 100)}%`;
}

// -- the shared poller ---------------------------------------------------------------------------------------

/** With something going, and with nothing going (a page may start a job without telling: `refreshJobs`). */
export const ACTIVE_MS = 1500;
export const IDLE_MS = 6000;

const EMPTY: JobsState = { jobs: [], active: [], loaded: false };

type EndListener = (job: Job, projectId: string) => void;
const endListeners = new Set<EndListener>();

/** Called once for every job that ends while someone is watching its match. Returns the way to stop listening. */
export function onJobEnd(listener: EndListener): () => void {
  endListeners.add(listener);
  return () => void endListeners.delete(listener);
}

class Watch {
  state: JobsState = EMPTY;
  videos: JobSources["videos"];
  private listeners = new Set<() => void>();
  private timer = 0;
  private busy: Promise<void> | null = null;
  private again = false;

  constructor(readonly projectId: string) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) void this.refresh();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        window.clearTimeout(this.timer);
        this.timer = 0;
      }
    };
  };

  snapshot = (): JobsState => this.state;

  setVideos(videos: JobSources["videos"]): void {
    this.videos = videos;
    if (this.state.loaded) this.apply({ ...this.last, videos });
  }

  refresh(): Promise<void> {
    if (this.busy) {
      // An answer already on its way may be older than what the caller just did: ask once more after it.
      this.again = true;
      return this.busy;
    }
    this.busy = this.load().finally(() => {
      this.busy = null;
      if (this.again) {
        this.again = false;
        void this.refresh();
      } else this.schedule();
    });
    return this.busy;
  }

  private last: JobSources = {};

  private async load(): Promise<void> {
    const id = this.projectId;
    const quiet = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    // The videos come from whoever has the project on screen; without them, ask (rare: only outside the workspace).
    const videos: NonNullable<JobSources["videos"]> = this.videos ?? (await quiet(api.getProject(id).then((p) => p.videos), [] as Video[]));
    const [imports, exports, analyses] = await Promise.all([
      quiet(api.externalJobs(id), this.last.imports ?? []),
      quiet(api.listExports(id), this.last.exports ?? []),
      Promise.all(videos.map((v) => quiet(api.getAnalysis(id, v.id), null))),
    ]);
    this.apply({ videos: this.videos ?? videos, analyses, imports, exports });
  }

  private apply(sources: JobSources): void {
    this.last = sources;
    const jobs = collectJobs(sources);
    const before = this.state.jobs;
    const same = this.state.loaded && JSON.stringify(before) === JSON.stringify(jobs);
    if (same) return;
    this.state = { jobs, active: jobs.filter(isActive), loaded: true };
    this.listeners.forEach((l) => l());
    for (const job of endedJobs(before, jobs)) endListeners.forEach((l) => l(job, this.projectId));
  }

  private schedule(): void {
    window.clearTimeout(this.timer);
    if (this.listeners.size === 0) return;
    this.timer = window.setTimeout(() => {
      // A hidden window does not need the numbers: look again when it comes back.
      if (typeof document !== "undefined" && document.hidden) this.schedule();
      else void this.refresh();
    }, this.state.active.length ? ACTIVE_MS : IDLE_MS);
  }
}

const watches = new Map<string, Watch>();
function watchOf(projectId: string): Watch {
  let w = watches.get(projectId);
  if (!w) watches.set(projectId, (w = new Watch(projectId)));
  return w;
}

/** Asks the engine now (after starting, cancelling or retrying a job): everyone watching the match gets the news. */
export function refreshJobs(projectId: string): Promise<void> {
  const w = watches.get(projectId);
  return w ? w.refresh() : Promise.resolve();
}

/** The last known jobs of a match, without subscribing. */
export function jobsOf(projectId: string): JobsState {
  return watches.get(projectId)?.state ?? EMPTY;
}

const noSubscribe = () => () => {};
const emptySnapshot = () => EMPTY;

/**
 * The background jobs of a match, kept up to date while the component is on screen.
 * `videos` (the project's, when the caller has them) gives the proxy jobs and the file names without another request.
 */
export function useJobs(projectId: string | null | undefined, videos?: JobSources["videos"]): JobsState {
  const watch = projectId ? watchOf(projectId) : null;
  useEffect(() => {
    if (watch && videos) watch.setVideos(videos);
  }, [watch, videos]);
  return useSyncExternalStore(watch ? watch.subscribe : noSubscribe, watch ? watch.snapshot : emptySnapshot);
}
