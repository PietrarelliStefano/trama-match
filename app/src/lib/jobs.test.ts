import { describe, expect, it } from "vitest";
import type { AnalysisInfo, ExportJob, ExternalJob } from "../api/types";
import { collectJobs, endedJobs, jobsSummary, KEEP_FINISHED } from "./jobs";

const video = (id: string, proxy_status: "none" | "pending" | "running" | "done" | "error", proxy_progress = 0) =>
  ({ id, file_name: `${id}.mp4`, proxy_status, proxy_progress, proxy_error: proxy_status === "error" ? "ffmpeg" : "" });
const analysis = (video_id: string, status: AnalysisInfo["status"], progress = 0): AnalysisInfo =>
  ({ video_id, status, progress, error: "", stats: {}, team_map: {}, has_data: status === "done", created_at: "2026-11-07T10:00:00+00:00", finished_at: status === "done" ? "2026-11-07T11:00:00+00:00" : null });
const imported = (id: string, status: ExternalJob["status"], finished_at: string | null = null): ExternalJob =>
  ({ id, kind: "files", label: "Metrica", status, step: "read", progress: 0.5, error: "", summary: null, created_at: "", finished_at });
const exported = (id: string, status: ExportJob["status"], finished_at: string | null = null): ExportJob =>
  ({ id, name: `Montaggio ${id}`, mode: "sequence", status, progress: 0.25, folder: "", outputs: [], error: "", created_at: "", finished_at });

describe("lavori in background", () => {
  it("mette insieme video, pre-analisi, importazioni ed export, quelli in corso per primi", () => {
    const jobs = collectJobs({
      videos: [video("a", "running", 0.4), video("b", "none")],
      analyses: [analysis("a", "done"), analysis("b", "running", 0.3), null],
      imports: [imported("i1", "pending")],
      exports: [exported("e1", "done", "2026-11-07T12:00:00+00:00")],
    });
    expect(jobs.map((j) => [j.id, j.status, j.page])).toEqual([
      ["proxy:a", "running", "gara"],
      ["analysis:b", "running", "analisi"],
      ["import:i1", "pending", "gara"],
      ["export:e1", "done", "export"],
      ["analysis:a", "done", "analisi"],
    ]);
    expect(jobs[1].label).toBe("Pre-analisi · b.mp4");
    expect(jobs[3].progress).toBe(1);
  });
  it("un video già riproducibile o preparato non è un lavoro; uno fallito sì", () => {
    expect(collectJobs({ videos: [video("a", "none"), video("b", "done")] })).toEqual([]);
    expect(collectJobs({ videos: [video("a", "error")] })[0]).toMatchObject({ kind: "proxy", status: "error", error: "ffmpeg" });
  });
  it(`tiene gli ultimi ${KEEP_FINISHED} finiti per tipo, i più recenti`, () => {
    const exports = [1, 2, 3, 4, 5].map((n) => exported(`e${n}`, "done", `2026-11-0${n}T12:00:00+00:00`));
    expect(collectJobs({ exports }).map((j) => j.rawId)).toEqual(["e5", "e4", "e3"]);
  });
  it("riconosce i lavori appena finiti", () => {
    const before = collectJobs({ imports: [imported("i1", "running")], exports: [exported("e1", "done", "x")] });
    const after = collectJobs({ imports: [imported("i1", "done", "y")], exports: [exported("e1", "done", "x")] });
    expect(endedJobs(before, after).map((j) => j.id)).toEqual(["import:i1"]);
    expect(endedJobs(after, after)).toEqual([]);
  });
  it("riassume in poche parole", () => {
    expect(jobsSummary([])).toBe("");
    const one = collectJobs({ analyses: [analysis("a", "running", 0.424)] });
    expect(jobsSummary(one)).toBe("Pre-analisi 42%");
    expect(jobsSummary(collectJobs({ imports: [imported("i", "pending")] }))).toBe("Importazione in coda");
    expect(jobsSummary([...one, ...collectJobs({ imports: [imported("i", "running")] })])).toBe("2 lavori in corso");
  });
});
