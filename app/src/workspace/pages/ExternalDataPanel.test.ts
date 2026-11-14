import { describe, expect, it } from "vitest";
import type { ExternalJob } from "../../api/types";
import { jobActive, summaryText } from "./ExternalDataPanel";

const job = (over: Partial<ExternalJob>): ExternalJob => ({
  id: "j",
  kind: "files",
  label: "Metrica Sports (EPTS)",
  status: "done",
  step: "save",
  progress: 1,
  error: "",
  summary: null,
  created_at: "",
  finished_at: null,
  ...over,
});

describe("import jobs", () => {
  it("is active while pending or running", () => {
    expect(jobActive(job({ status: "pending" }))).toBe(true);
    expect(jobActive(job({ status: "running" }))).toBe(true);
    expect(jobActive(job({ status: "cancelled" }))).toBe(false);
    expect(jobActive(null)).toBe(false);
  });

  it("tells what was imported", () => {
    const summary = { source: "Metrica Sports (EPTS)", home: "A", away: "B", videos: 1, samples: 28746, tags: 135, players: 35 };
    expect(summaryText(job({ summary }))).toBe("Importati da Metrica Sports (EPTS): 28.746 posizioni su 1 video, 135 tag, 35 giocatori in rosa.");
    const events = { ...summary, source: "StatsBomb (solo eventi)", videos: 0, samples: 0, players: 0, tags: 152 };
    expect(summaryText(job({ summary: events }))).toBe("Importati da StatsBomb (solo eventi): 152 tag.");
  });
});
