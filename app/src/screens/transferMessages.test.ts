import { describe, expect, it } from "vitest";
import { archiveName, importedMessage, relinkedMessage } from "./transferMessages";

describe("matchTransfer", () => {
  it("names the file as the engine does", () => {
    expect(archiveName({ home_name: "Roma", away_name: "Lazio", match_date: "2026-11-30" })).toBe("Gara Roma–Lazio 30-11-2026.zip");
    expect(archiveName({ home_name: "A/C: Milan", away_name: "Inter", match_date: "" })).toBe("Gara A C Milan–Inter.zip");
  });

  it("says what came along and what is left to do", () => {
    const project = { name: "Roma – Lazio" };
    expect(importedMessage({ project, reports: 0, missing_videos: 0 })).toBe("Gara «Roma – Lazio» importata.");
    expect(importedMessage({ project, reports: 1, missing_videos: 1 })).toBe(
      "Gara «Roma – Lazio» importata con 1 report. Ricollega il video con «Trova il file…».",
    );
    expect(importedMessage({ project, reports: 2, missing_videos: 2 })).toBe(
      "Gara «Roma – Lazio» importata con 2 report. Ricollega i 2 video con «Trova il file…».",
    );
  });

  it("tells when the siblings came along", () => {
    expect(relinkedMessage(1)).toBe("Video ricollegato.");
    expect(relinkedMessage(2)).toBe("Ricollegati 2 video: gli altri erano nella stessa cartella.");
  });
});
