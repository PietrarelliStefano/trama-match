import { describe, expect, it } from "vitest";
import type { ProjectWork } from "../api/types";
import { nextStep } from "./workStatus";

const base: ProjectWork = {
  tags: 0, proposals: 0, sequences: 0, exports: 0, reports: 0, analysis: "none", analysis_progress: 0, analysed: 0, videos: 1, kickoffs: 1, players: 40,
};
const step = (patch: Partial<ProjectWork>) => nextStep({ ...base, ...patch });

describe("prossimo passo della gara", () => {
  it("segue l'ordine del lavoro", () => {
    expect(step({ videos: 0 })).toMatchObject({ key: "video", page: "gara", tab: "video" });
    expect(step({ kickoffs: 0 })).toMatchObject({ key: "kickoff", label: "Imposta il calcio d'inizio", page: "gara", tab: "video" });
    expect(step({ players: 0 })).toMatchObject({ key: "roster", label: "Importa le rose", page: "gara", tab: "rose" });
    expect(step({})).toMatchObject({ key: "analysis", label: "Avvia la pre-analisi", page: "analisi" });
    expect(step({ analysis: "done", proposals: 397 })).toMatchObject({ key: "proposals", label: "397 proposte da rivedere", page: "analisi", view: "review" });
    expect(step({ analysis: "none" })).toMatchObject({ key: "analysis", view: "ai" });
    expect(step({ analysis: "done", tags: 120 })).toMatchObject({ key: "montage", label: "Crea il montaggio", page: "editor" });
    expect(step({ analysis: "done", tags: 120, sequences: 1 })).toMatchObject({ key: "export", page: "editor", dialog: "export" });
    expect(step({ analysis: "done", tags: 120, sequences: 1, exports: 2 })).toMatchObject({ key: "report", page: "report" });
    expect(step({ analysis: "done", tags: 120, sequences: 1, exports: 2, reports: 1 })).toBeNull();
  });
  it("il calcio d'inizio viene prima delle rose, le rose prima della pre-analisi", () => {
    expect(step({ kickoffs: 0, players: 0 })?.key).toBe("kickoff");
    expect(step({ players: 0, analysis: "done", proposals: 3 })?.key).toBe("roster");
  });
  it("una proposta sola è al singolare, le migliaia col punto", () => {
    expect(step({ proposals: 1 })?.label).toBe("1 proposta da rivedere");
    expect(step({ proposals: 12840 })?.label).toBe("12.840 proposte da rivedere");
  });
  it("la pre-analisi in corso è un'attesa, non un compito", () => {
    expect(step({ analysis: "running", analysis_progress: 0.424 })).toMatchObject({ key: "analysing", label: "Pre-analisi in corso · 42%", tone: "run" });
  });
  it("pre-analisi fallita, a metà o fatta senza tag", () => {
    expect(step({ analysis: "error" })?.label).toBe("Riprova la pre-analisi");
    expect(step({ analysis: "partial", analysed: 1, videos: 2 })?.label).toBe("Completa la pre-analisi");
    expect(step({ analysis: "done" })).toMatchObject({ key: "tag", page: "analisi" });
  });
  it("chi ha taggato a mano non deve fare la pre-analisi", () => {
    expect(step({ tags: 30 })?.key).toBe("montage");
  });
  it("un motore vecchio (senza calci d'inizio né rose nel riepilogo) non blocca sui primi passi", () => {
    const old = { ...base, kickoffs: undefined, players: undefined };
    expect(nextStep(old)?.key).toBe("analysis");
    expect(nextStep(undefined)).toBeNull();
  });
});
