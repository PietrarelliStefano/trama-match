/**
 * Exports started from the export window (A1), prepared outside any page: the graphics are drawn here and then the
 * job goes to the engine. Closing the window, changing page or changing match does not stop it (closing the app
 * does, as before: no file is written). While it draws, the job centre shows it (`lib/preparing.ts`), with «Annulla».
 *
 * The steps are those of the old Export page (`ExportPage.start`), moved here unchanged.
 */
import { api } from "../api/client";
import type { Project, ReportMoment, Sequence } from "../api/types";
import { refreshJobs } from "../lib/jobs";
import { notify } from "../lib/notify";
import { addPreparing, forgetStopped, isStopped, removePreparing, updatePreparing, type Preparing } from "../lib/preparing";
import type { VideoFormat } from "./crop";
import { prepProgress, prepShare, prepText, PrepCancelled, rememberShare, renderCost } from "./exportProgress";
import { groundView, type GroundView } from "./ground";
import { bannerInfos, normalizeDoc, type BannerInfo, type Item } from "./model";
import { buildRequest, canvasRenderer, type ExportMode, type OutputOptions } from "./plan";
import { studioLook } from "./theme";

export interface ExportStart {
  project: Pick<Project, "id" | "name" | "home_name" | "away_name" | "analysis_team" | "home_color" | "away_color" | "home_logo" | "away_logo">;
  items: Item[];
  /** The montage the items come from: its banner and look. None for the clips made straight from the tags. */
  sequence?: Sequence;
  name: string;
  mode: ExportMode;
  /** With mode "still": where the playhead is in the freeze, the instant of its graphics. */
  stillAt?: number;
  folder: string;
  output: OutputOptions;
  format?: VideoFormat;
  /** «Metti in coda»: the night queue renders it (F7). */
  queued: boolean;
  /** F10b: a freeze that goes to a report as a key moment, not to the folder. */
  report?: { report_id: string; moment: ReportMoment } | { report_id: string; clip: string };
}

/** The parts that talk to the outside, replaced in the tests. */
export interface RunnerDeps {
  build: typeof buildRequest;
  renderer: typeof canvasRenderer;
  api: Pick<typeof api, "groundPlane" | "createLayerBatch" | "putLayer" | "createExport">;
  refresh: (projectId: string) => void;
  notify: typeof notify;
}

const defaults: RunnerDeps = {
  build: buildRequest,
  renderer: canvasRenderer,
  api,
  refresh: (id) => void refreshJobs(id),
  notify,
};

/** The bar of an export being prepared, 0…1, and its step in words. */
export const preparingProgress = (p: Preparing): number => prepProgress(p.done, p.total, p.share);
export const preparingText = (p: Preparing): string => prepText(p.done, p.total);

let counter = 0;

/**
 * Prepares the graphics and hands the job to the engine. The caller has already checked the folder (the window
 * says that problem itself); anything going wrong after is said with a notice, since the window may be closed.
 * Resolves when the engine has the job, or when it was cancelled or failed.
 */
export async function startExport(start: ExportStart, deps: RunnerDeps = defaults): Promise<void> {
  const { project, items, sequence, name, mode, stillAt, folder, output, format, queued, report } = start;
  const id = `prep-${++counter}`;
  addPreparing({ id, projectId: project.id, projectName: project.name, name, done: 0, total: 0, share: 0 });
  deps.refresh(project.id);
  try {
    const cost = renderCost(items);
    // The same view of the pitch as in the editor, for what lies on the ground.
    const views = new Map<string, GroundView>();
    await Promise.all(items.map(async (it) => {
      if (it.kind === "card" || !it.graphics.some((g) => g.ground !== undefined)) return;
      const [a, b] = it.kind === "clip" ? [it.src_in, it.src_out] : [it.at, it.at];
      const res = await deps.api.groundPlane(project.id, it.video_id, a, b);
      if (res.available) views.set(it.id, groundView(res.samples));
    }));
    const viewOf = (it: Item) => views.get(it.id) ?? null;
    // Clips made directly from the tags belong to no montage, so they have no banner.
    const doc = sequence ? normalizeDoc(sequence.doc) : undefined;
    const look = studioLook(doc?.theme, project as Project);
    const banners = doc ? bannerInfos(doc, look) : new Map<string, BannerInfo>();
    const bannerOf = (it: Item) => banners.get(it.id) ?? null;
    const { batch } = await deps.api.createLayerBatch(project.id);
    const request = await deps.build(
      items, { name, mode, folder, output, format, stillAt }, deps.renderer(output.width, output.height, viewOf, bannerOf, look, format),
      (done, total) => {
        if (isStopped(id)) throw new PrepCancelled();
        updatePreparing(id, { done, total, share: prepShare(total, cost) });
      },
      (file, png) => deps.api.putLayer(project.id, batch, file, png as Blob),
      viewOf,
      bannerOf,
    );
    if (isStopped(id)) throw new PrepCancelled();
    const layers = request.items.reduce((n, it) => n + it.overlays.length + it.under.length + (it.post?.length ?? 0), 0);
    const job = await deps.api.createExport(project.id, { ...request, layers: batch, queue: queued, ...(report ? { report } : {}) });
    rememberShare(job.id, prepShare(layers, cost));
    if (queued) deps.notify(`«${name}» è nella coda delle gare: parte quando la avvii da Gare › Coda.`);
  } catch (e) {
    if (e instanceof PrepCancelled) deps.notify("Export annullato: non è stato scritto nessun file", { subtle: true });
    else deps.notify(`«${name}»: export non avviato (${(e as Error).message})`, { tone: "error", ms: 12000 });
  } finally {
    forgetStopped(id);
    removePreparing(id);
    deps.refresh(project.id);
  }
}
