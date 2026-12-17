import { describe, expect, it } from "vitest";
import type { AnalysisInfo, ExportJob, ExternalJob, MatchExportJob } from "../api/types";
import { collectJobs, endedJobs, jobsSummary, KEEP_FINISHED, otherJobs } from "./jobs";
import type { Preparing } from "./preparing";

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
      ["export:e1", "done", "editor"],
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

  it("gli export in coda per la notte restano visibili dopo quelli in corso e non contano tra i finiti", () => {
    const jobs = collectJobs({ exports: [exported("q", "queued"), exported("r", "running"), exported("d", "done", "2026-11-07T12:00:00+00:00")] });
    expect(jobs.map((j) => [j.rawId, j.status])).toEqual([["r", "running"], ["q", "queued"], ["d", "done"]]);
    expect(jobs.every((j) => j.page === "editor")).toBe(true);
    expect(jobsSummary(jobs.filter((j) => j.status === "running"))).toBe("Export 25%");
  });

  it("un export che sta disegnando le grafiche è già nel centro, in corso, con il suo passo", () => {
    const prep: Preparing = { id: "prep-1", projectId: "p1", projectName: "Gara 1", name: "Pressing", done: 2, total: 10, share: 0.5 };
    const [job] = collectJobs({ preparing: [prep] });
    expect(job).toMatchObject({ id: "export:prep-1", kind: "export", status: "running", prepId: "prep-1", page: "editor" });
    expect(job.progress).toBeGreaterThan(0);
    expect(job.progress).toBeLessThan(0.5);
    expect(job.step).not.toBe("");
  });

  it("le altre gare: solo i loro export, prima quelli che vanno, con il nome della gara", () => {
    const all: MatchExportJob[] = [
      { ...exported("mine", "running"), project_id: "p1", project_name: "Questa" },
      { ...exported("old", "done", "2026-11-07T12:00:00+00:00"), project_id: "p2", project_name: "Altra" },
      { ...exported("go", "running"), project_id: "p2", project_name: "Altra" },
    ];
    const prep: Preparing[] = [
      { id: "prep-1", projectId: "p1", projectName: "Questa", name: "A", done: 0, total: 3, share: 0.4 },
      { id: "prep-2", projectId: "p3", projectName: "Terza", name: "B", done: 1, total: 3, share: 0.4 },
    ];
    const others = otherJobs("p1", all, prep);
    expect(others.map((j) => [j.rawId, j.projectId, j.projectName])).toEqual([
      ["prep-2", "p3", "Terza"], ["go", "p2", "Altra"], ["old", "p2", "Altra"],
    ]);
  });
});
