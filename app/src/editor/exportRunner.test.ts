import { describe, expect, it, vi } from "vitest";
import type { ExportJob } from "../api/types";
import { cancelPreparing, preparing } from "../lib/preparing";
import { startExport, type ExportStart, type RunnerDeps } from "./exportRunner";

const project = { id: "p1", name: "Gara 1", home_name: "Casa", away_name: "Ospite", analysis_team: "home", home_color: "", away_color: "", home_logo: "", away_logo: "" } as ExportStart["project"];
const start = (over: Partial<ExportStart> = {}): ExportStart => ({
  project, items: [], name: "Pressing", mode: "sequence", folder: "/tmp/x",
  output: { width: 1920, height: 1080, fps: 25, quality: "alta" } as ExportStart["output"], queued: false, ...over,
});

/** A build that draws `layers` layers, waiting for `step` between them, and then gives an empty request. */
function deps(step: (done: number) => Promise<void> = async () => undefined, layers = 3) {
  const created: unknown[] = [];
  const notices: string[] = [];
  const d: RunnerDeps = {
    build: (async (_items: unknown, _opts: unknown, _render: unknown, onProgress?: (done: number, total: number) => void) => {
      for (let done = 0; done <= layers; done++) {
        onProgress?.(done, layers);
        if (done < layers) await step(done);
      }
      return { items: [] };
    }) as unknown as RunnerDeps["build"],
    renderer: (() => async () => "") as unknown as RunnerDeps["renderer"],
    api: {
      groundPlane: vi.fn(),
      createLayerBatch: async () => ({ batch: "b1" }),
      putLayer: vi.fn(),
      createExport: async (_p: string, req: unknown) => {
        created.push(req);
        return { id: "e1" } as ExportJob;
      },
    } as unknown as RunnerDeps["api"],
    refresh: vi.fn(),
    notify: ((text: string) => notices.push(text)) as RunnerDeps["notify"],
  };
  return { d, created, notices };
}

describe("export avviato dalla finestra", () => {
  it("si vede nel centro mentre disegna le grafiche e poi passa al motore", async () => {
    let seen: ReturnType<typeof preparing> = [];
    const { d, created } = deps(async () => { seen = preparing(); });
    await startExport(start(), d);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ projectId: "p1", projectName: "Gara 1", name: "Pressing" });
    expect(created).toHaveLength(1);
    expect(preparing()).toHaveLength(0);
  });

  it("chiudere la finestra non lo ferma: va avanti da solo fino al motore", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { d, created } = deps(async (done) => { if (done === 1) await gate; });
    const running = startExport(start(), d); // the window would close here, without waiting
    await Promise.resolve();
    expect(preparing()).toHaveLength(1);
    release();
    await running;
    expect(created).toHaveLength(1);
  });

  it("«Annulla» durante la preparazione: nessun export al motore e un avviso", async () => {
    const { d, created, notices } = deps(async (done) => { if (done === 1) cancelPreparing(preparing()[0].id); });
    await startExport(start(), d);
    expect(created).toHaveLength(0);
    expect(notices).toEqual(["Export annullato: non è stato scritto nessun file"]);
    expect(preparing()).toHaveLength(0);
  });

  it("un errore lo dice con un avviso, perché la finestra può essere chiusa", async () => {
    const { d, created, notices } = deps(async () => { throw new Error("disco pieno"); });
    await startExport(start(), d);
    expect(created).toHaveLength(0);
    expect(notices[0]).toBe("«Pressing»: export non avviato (disco pieno)");
  });

  it("in coda per la notte: va al motore con queue e lo dice", async () => {
    const { d, created, notices } = deps();
    await startExport(start({ queued: true }), d);
    expect(created[0]).toMatchObject({ queue: true, layers: "b1" });
    expect(notices[0]).toContain("coda delle gare");
  });
});
