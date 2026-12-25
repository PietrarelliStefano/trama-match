import { describe, expect, it, vi } from "vitest";
import type { AnalysisData, AnalysisObject, Project } from "../api/types";

const project = {
  id: "p1",
  videos: [{ id: "v1", second_half: 100 }],
} as unknown as Project;

// Ten players spread over the pitch, at the same places in both halves of the video.
function analysis(): AnalysisData {
  const objs = (): AnalysisObject[] => Array.from({ length: 10 }, (_, i): AnalysisObject => [i, 0, i % 2, 0, 0, 0, 0, [10 + i * 8, 10 + i * 4]]);
  // At t = 50 every player is in the same spot: a broken calibration that dropBadPositions must clear.
  const broken: AnalysisObject[] = Array.from({ length: 10 }, (_, i): AnalysisObject => [i, 0, i % 2, 0, 0, 0, 0, [30, 30]]);
  return {
    version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null },
    samples: [
      { t: 10, shot: "campo_largo", cut: false, q: 1, objs: objs(), ball: [0.5, 0.5, 1, [20, 20]] },
      { t: 50, shot: "campo_largo", cut: false, q: 1, objs: broken, ball: null },
      { t: 150, shot: "campo_largo", cut: false, q: 1, objs: objs(), ball: [0.5, 0.5, 1, [20, 20]] },
    ],
  };
}

vi.mock("../api/client", () => ({
  api: {
    getProject: vi.fn(async () => project),
    listEvents: vi.fn(async () => [{ id: "e1", players: ["274E20642FC4", "sparito"] }]),
    listPlayers: vi.fn(async () => [{ id: "274E20642FC4", name: "Nikola Vlasic" }]),
    getAnalysis: vi.fn(async () => ({ has_data: true, team_map: { "0": "home", "1": "away" } })),
    analysisData: vi.fn(async () => analysis()),
  },
}));

describe("analisi per il report", () => {
  it("come in Analisi: posizioni impossibili tolte e 2° tempo di una partita intera ribaltato", async () => {
    const { loadMatch } = await import("./load");
    const { api } = await import("../api/client");
    const input = await loadMatch(api, { project_id: "p1", side: "home", sheet: null });
    const [first, broken, second] = input.analyses[0].data.samples;
    expect(first.objs[0][7]).toEqual([10, 10]);
    expect(second.objs[0][7]).toEqual([105 - 10, 68 - 10]); // turned round, as if the teams had not changed ends
    expect(second.ball?.[3]).toEqual([85, 48]);
    expect(broken.objs.every((o) => o[7] === null)).toBe(true);
    expect(broken.q).toBe(0);
    // Without the rule profiles nothing is said: the defaults.
    expect(input.rules).toBeUndefined();
  });

  it("i giocatori dei tag arrivano per nome; chi non è più in rosa resta fuori, mai il suo codice", async () => {
    const { loadMatch } = await import("./load");
    const { api } = await import("../api/client");
    const input = await loadMatch(api, { project_id: "p1", side: "home", sheet: null });
    expect(input.events[0].players).toEqual(["Nikola Vlasic"]);
  });

  it("le regole della gara: profilo e valori propri, come «Rifai le proposte»", async () => {
    const { loadMatch } = await import("./load");
    const { api } = await import("../api/client");
    const { readRulesSettings } = await import("../ai/ruleProfiles");
    const { DEFAULT_RULES } = await import("../ai/rules");
    const settings = readRulesSettings({ version: 2, default: "predefinito", profiles: [{ id: "predefinito", name: "Predefinito", values: {} }, { id: "alto", name: "Pressing alto", values: { stopMinS: DEFAULT_RULES.stopMinS + 2 } }] });
    (project as unknown as { rules_profile: string; rules_overrides: string }).rules_profile = "alto";
    (project as unknown as { rules_profile: string; rules_overrides: string }).rules_overrides = JSON.stringify({ crossS: DEFAULT_RULES.crossS + 1 });
    const input = await loadMatch(api, { project_id: "p1", side: "home", sheet: null }, settings);
    expect(input.rules?.stopMinS).toBe(DEFAULT_RULES.stopMinS + 2);
    expect(input.rules?.crossS).toBe(DEFAULT_RULES.crossS + 1);
    expect(input.rules?.stopOutS).toBe(DEFAULT_RULES.stopOutS);
  });
});
