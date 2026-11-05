import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, AnalysisSample, TagEvent } from "../api/types";
import { handle } from "./analysisTasks";
import {
  assignRoles, cluster, codeOf, corridor, corridors, hungarian, mergeRanking, outcomeKind, outcomeValue, RANKING_DEFAULTS, RANKING_LABELS,
  rankedTag, rankTags, resample, sequenceDistance, xT, xtGain, XT_GRID, type OutcomeEvidence,
} from "./patterns";

// ---------------------------------------------------------------------------
// A synthetic match with planted build-ups: home attacks right, 5 samples a second.

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type P = [number, number];
const BACK4: P[] = [[14, 10], [10, 26], [10, 42], [14, 58], [24, 34], [32, 20], [32, 48], [48, 12], [52, 34], [48, 56]];
// Holding midfielder between the centre-backs, full-backs high.
const PIVOT: P[] = [[34, 6], [10, 22], [8, 34], [10, 46], [34, 62], [30, 26], [30, 42], [50, 14], [54, 34], [50, 54]];
const AWAY: P[] = [[95, 12], [97, 28], [97, 40], [95, 56], [80, 20], [80, 48], [74, 34], [30, 24], [30, 44], [60, 34]];

interface Plan {
  shape: P[];
  /** Ball waypoints [t s from start, x, y]. */
  route: [number, number, number][];
  /** Lost at this second (an away player takes the ball), or never. */
  lostAt?: number;
}

const LEFT_GOOD: Plan = { shape: BACK4, route: [[0, 8, 34], [3, 20, 12], [7, 50, 8], [11, 76, 10], [14, 82, 14]] };
const RIGHT_LOST: Plan = { shape: PIVOT, route: [[0, 8, 34], [3, 22, 52], [6, 38, 60], [8, 40, 60]], lostAt: 8 };
const LONG_LOST: Plan = { shape: BACK4, route: [[0, 6, 34], [1, 8, 34], [3, 62, 34], [4, 62, 34]], lostAt: 4 };

function buildMatch(plans: Plan[], seed = 3): { data: AnalysisData; starts: number[] } {
  const r = rng(seed);
  const samples: AnalysisSample[] = [];
  const starts: number[] = [];
  let t0 = 0;
  const jitter = () => (r() - 0.5) * 1.2;
  for (const plan of plans) {
    // A few seconds without play between clips (close-up): possession and play stretches restart.
    for (let k = 0; k < 20; k++) samples.push({ t: round(t0 + k * 0.2), shot: "primo_piano", cut: k === 0, q: 0, objs: [], ball: null });
    t0 += 4;
    starts.push(t0);
    const dur = 22;
    for (let k = 0; k * 0.2 <= dur; k++) {
      const s = k * 0.2;
      const ball = along(plan.route, s);
      const lost = plan.lostAt !== undefined && s >= plan.lostAt;
      const objs: AnalysisObject[] = [];
      const drift = Math.min(s, 10) * 1.5;
      plan.shape.forEach(([x, y], i) => objs.push([100 + i, 0, 0, 0, 0, 0, 0, [x + drift + jitter(), y + jitter()]]));
      AWAY.forEach(([x, y], i) => objs.push([200 + i, 0, 1, 0, 0, 0, 0, [x - drift * 0.5 + jitter(), y + jitter()]]));
      objs.push([99, 1, 0, 0, 0, 0, 0, [2, 34]], [199, 1, 1, 0, 0, 0, 0, [103, 34]]);
      // The player on the ball: home until lost, then away.
      objs.push([lost ? 290 : 190, 0, lost ? 1 : 0, 0, 0, 0, 0, [ball[0] + 0.5, ball[1]]]);
      samples.push({ t: round(t0 + s), shot: "campo_largo", cut: k === 0, q: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: [0.5, 0.5, 1, [ball[0], ball[1]]] });
    }
    t0 += dur + 0.2;
  }
  return { data: { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples }, starts };
}

function along(route: [number, number, number][], s: number): P {
  if (s >= route[route.length - 1][0]) {
    const last = route[route.length - 1];
    return [last[1], last[2]];
  }
  for (let i = 1; i < route.length; i++) {
    const [ta, xa, ya] = route[i - 1];
    const [tb, xb, yb] = route[i];
    if (s <= tb) {
      const f = (s - ta) / (tb - ta);
      return [xa + (xb - xa) * f, ya + (yb - ya) * f];
    }
  }
  return [route[0][1], route[0][2]];
}

const round = (v: number) => Math.round(v * 1000) / 1000;
const map = { "0": "home", "1": "away", home_attacks: "right" } as const;

const tag = (id: string, start: number, extra: Partial<TagEvent> = {}): TagEvent => ({
  id, video_id: "v", kind: "moment", moment: "possesso", owner: "home", attack_phase: "costruzione_bassa", defense_phase: "", code: "", at: null,
  start, end: start + 15, labels: {}, players: [], note: "", origin: "import", status: "proposed", ai_score: null, ai_reason: "Da Sportscode (a.xml): CB", ...extra,
});

const planted = (() => {
  const plans: Plan[] = [];
  const names: string[] = [];
  for (let i = 0; i < 5; i++) {
    plans.push(LEFT_GOOD, RIGHT_LOST, LONG_LOST);
    names.push("left", "right", "long");
  }
  const { data, starts } = buildMatch(plans);
  const tags = starts.map((s, i) => tag(`${names[i]}${i}`, s));
  return { data, tags, names };
})();

// ---------------------------------------------------------------------------

describe("assegnazione (algoritmo ungherese)", () => {
  it("trova il costo minimo come la ricerca esaustiva", () => {
    const r = rng(11);
    const perms = (n: number): number[][] => (n === 1 ? [[0]] : perms(n - 1).flatMap((p) => Array.from({ length: n }, (_, i) => [...p.slice(0, i), n - 1, ...p.slice(i)])));
    for (let trial = 0; trial < 20; trial++) {
      const n = 2 + (trial % 5);
      const cost = Array.from({ length: n }, () => Array.from({ length: n }, () => Math.round(r() * 100)));
      const a = hungarian(cost);
      expect(new Set(a).size).toBe(n);
      const got = a.reduce((s, c, i) => s + cost[i][c], 0);
      const best = Math.min(...perms(n).map((p) => p.reduce((s, c, i) => s + cost[i][c], 0)));
      expect(got).toBe(best);
    }
  });

  it("con meno giocatori che ruoli lascia vuoti i ruoli lontani", () => {
    const roles: [number, number][] = [[0, 0], [10, 0], [20, 0]];
    expect(assignRoles([[19, 1], [1, -1]], roles)).toEqual([1, -1, 0]);
  });
});

describe("percorso della palla e minaccia (xT)", () => {
  it("la griglia xT di Karun Singh cresce verso la porta e al centro", () => {
    expect(XT_GRID).toHaveLength(8);
    expect(XT_GRID[0]).toHaveLength(12);
    expect(xT(100, 34)).toBeCloseTo(0.25745362);
    expect(xT(2, 2)).toBeCloseTo(0.00638303);
    expect(xT(60, 34)).toBeGreaterThan(xT(30, 34));
    expect(xtGain(0.01, 0.1)).toBeCloseTo(1);
    expect(xtGain(0.02, 0.01)).toBe(0);
  });

  it("ricampiona a 10 punti nel tempo e legge i corridoi", () => {
    const pts = resample([{ t: 0, x: 0, y: 0 }, { t: 9, x: 90, y: 0 }], 10);
    expect(pts).toHaveLength(10);
    expect(pts[3][0]).toBeCloseTo(30);
    expect(corridor(10, 2)).toBe(0);
    expect(corridor(50, 34)).toBe(7);
    expect(corridor(100, 67)).toBe(14);
    expect(corridors([{ x: 10, y: 34 }, { x: 12, y: 34 }, { x: 50, y: 34 }])).toEqual([2, 7]);
    expect(sequenceDistance([1, 2, 3], [1, 2, 3])).toBe(0);
    expect(sequenceDistance([1, 2], [3, 4])).toBe(1);
  });
});

describe("tabella degli esiti", () => {
  const none: OutcomeEvidence = { goal: false, shot: false, box: false, finalThird: false, halfway: false, foul: false, longBall: false, lost: false, lostAt: null, known: true };
  const S = RANKING_DEFAULTS;
  it("prende la cosa migliore raggiunta, altrimenti dove si è persa la palla", () => {
    expect(outcomeKind({ ...none, shot: true, box: true })).toBe("tiro");
    expect(outcomeKind({ ...none, box: true, lost: true, lostAt: 90 })).toBe("area");
    expect(outcomeKind({ ...none, halfway: true })).toBe("meta_campo");
    expect(outcomeKind({ ...none, foul: true })).toBe("fallo");
    expect(outcomeKind({ ...none, longBall: true, lost: true, lostAt: 60 })).toBe("palla_lunga");
    expect(outcomeKind({ ...none, lost: true, lostAt: 50 })).toBe("persa_centrocampo");
    expect(outcomeKind({ ...none, lost: true, lostAt: 20 })).toBe("persa_dietro");
    expect(outcomeKind({ ...none, known: false })).toBe("sconosciuto");
  });

  it("valori dalle impostazioni", () => {
    expect([outcomeValue("gol", S), outcomeValue("area", S), outcomeValue("ultimo_terzo", S), outcomeValue("meta_campo", S)]).toEqual([1, 0.8, 0.6, 0.4]);
    expect([outcomeValue("fallo", S), outcomeValue("palla_lunga", S), outcomeValue("persa_centrocampo", S), outcomeValue("persa_dietro", S)]).toEqual([0.3, 0.2, 0.1, 0]);
    expect(outcomeValue("sconosciuto", S)).toBeNull();
    expect(outcomeValue("area", mergeRanking({ outBox: 0.7 }))).toBe(0.7);
  });

  it("impostazioni: ogni valore ha un'etichetta in italiano, i valori non validi restano i predefiniti", () => {
    expect(Object.keys(RANKING_LABELS).sort()).toEqual(Object.keys(RANKING_DEFAULTS).sort());
    const s = mergeRanking({ routeWeight: -1, structureWeight: "x", outcomeWeight: 0.5 });
    expect(s.routeWeight).toBe(RANKING_DEFAULTS.routeWeight);
    expect(s.structureWeight).toBe(RANKING_DEFAULTS.structureWeight);
    expect(s.outcomeWeight).toBe(0.5);
  });
});

describe("codici", () => {
  it("legge il codice dal lato della squadra analizzata", () => {
    expect(codeOf(tag("a", 0), "home")).toMatchObject({ key: "mo:possesso:costruzione_bassa:o", actor: "home", defensive: false });
    expect(codeOf(tag("a", 0, { owner: "away" }), "home")).toMatchObject({ key: "mo:possesso:costruzione_bassa:x", actor: "away" });
    const press = tag("p", 0, { owner: "away", attack_phase: "", defense_phase: "pressing_alto" });
    expect(codeOf(press, "home")).toMatchObject({ key: "mo:possesso:pressing_alto:o", actor: "home", possessor: "away", defensive: true });
    expect(codeOf(tag("g", 0, { moment: "gioco_fermo", attack_phase: "" }), "home")).toBeNull();
  });
});

describe("raggruppamento", () => {
  it("collegamento medio con soglia", () => {
    const d = [
      [0, 0.1, 0.12, 0.9, 0.9],
      [0.1, 0, 0.11, 0.9, 0.9],
      [0.12, 0.11, 0, 0.9, 0.8],
      [0.9, 0.9, 0.9, 0, 0.2],
      [0.9, 0.9, 0.8, 0.2, 0],
    ];
    expect(cluster(d, 0.15)).toEqual([[0, 1, 2], [3], [4]]);
    expect(cluster(d, 0.25)).toEqual([[0, 1, 2], [3, 4]]);
  });

  it("trova le tre costanti piantate e le descrive", () => {
    const [r] = rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags }]);
    expect(r.clips).toBe(15);
    expect(r.patterns).toHaveLength(3);
    for (const p of r.patterns) {
      const kinds = new Set(p.clipIds.map((id) => id.replace(/\d+$/, "")));
      expect(kinds.size).toBe(1);
      expect(p.size).toBe(5);
    }
    const left = r.patterns.find((p) => p.clipIds[0].startsWith("left"))!;
    const right = r.patterns.find((p) => p.clipIds[0].startsWith("right"))!;
    expect(left.description).toContain("uscita a sinistra");
    expect(right.description).toContain("uscita a destra");
    expect(right.description).toContain("mediano tra i centrali");
    expect(left.successText).toBe("supera metà campo 5 volte su 5");
    expect(right.successText).toBe("supera metà campo 0 volte su 5");
  });

  it("efficacia della costante ristretta verso la media come con 3 clip medie", () => {
    const [r] = rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags }]);
    for (const p of r.patterns) expect(p.effectiveness).toBeCloseTo((p.rawMean * p.size + r.mean * 3) / (p.size + 3), 2);
    const left = r.patterns.find((p) => p.clipIds[0].startsWith("left"))!;
    expect(left.rawMean).toBeGreaterThan(left.effectiveness);
    expect(left.effectiveness).toBeGreaterThan(r.mean);
  });
});

describe("le due liste", () => {
  const [r] = rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags }]);
  const patternOf = (id: string) => r.patterns.find((p) => p.clipIds.includes(id))!.index;

  it("punti di forza: prima la costante che funziona, poi a turno una clip per costante", () => {
    expect(r.strengths[0].id.startsWith("left")).toBe(true);
    expect(r.strengths[0].reason).toContain("la più tipica");
    const firstRound = r.strengths.slice(0, 3).map((x) => patternOf(x.id));
    expect(new Set(firstRound).size).toBe(3);
    const second = r.strengths.slice(3, 6).map((x) => patternOf(x.id));
    expect(second).toEqual(firstRound);
    expect(r.strengths[0].score).toBe(1);
    expect(r.strengths.map((x) => x.rank)).toEqual(r.strengths.map((_, i) => i));
  });

  it("punti deboli: prima una costante che non rende", () => {
    expect(r.weaknesses[0].id.startsWith("left")).toBe(false);
    expect(r.weaknesses[0].reason).toMatch(/Costante (che non rende|a rischio)/);
    expect(new Set(r.weaknesses.map((x) => x.id))).toEqual(new Set(r.strengths.map((x) => x.id)));
  });

  it("eccezioni in fondo, quella con tiro «Eccezione efficace»", () => {
    const { data, starts } = buildMatch([LEFT_GOOD, LEFT_GOOD, LEFT_GOOD, RIGHT_LOST], 5);
    const tags = starts.map((s, i) => tag(`c${i}`, s));
    const shot: TagEvent = { ...tag("shot", starts[3] + 5), kind: "event", moment: "", attack_phase: "", code: "tiro", at: starts[3] + 5, status: "confirmed" };
    const [x] = rankTags([{ id: "v", matchId: "m", data, map, team: "home", tags, context: [shot] }]);
    expect(x.patterns).toHaveLength(1);
    const last = x.strengths[x.strengths.length - 1];
    expect(last.id).toBe("c3");
    expect(last.exception).toBe(true);
    expect(last.effective).toBe(true);
    expect(last.reason).toContain("Eccezione efficace");
    expect(last.reason).toContain("dai tuoi tag");
  });

  it("più partite: la ricorrenza conta le partite", () => {
    const half = planted.tags.length / 2;
    const [r2] = rankTags([
      { id: "v1", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags.slice(0, 8) },
      { id: "v2", matchId: "m2", data: planted.data, map, team: "home", tags: planted.tags.slice(8) },
    ]);
    expect(half).toBeGreaterThan(0);
    expect(r2.matches).toBe(2);
    expect(r2.patterns.every((p) => p.matches === 2)).toBe(true);
    expect(r2.strengths[0].reason).toContain("in 2 partite");
  });

  it("codice difensivo: efficacia dal lato di chi difende", () => {
    const tags = planted.tags.map((t) => ({ ...t, attack_phase: "", defense_phase: "pressing_alto" }));
    const [d] = rankTags([{ id: "v", matchId: "m", data: planted.data, map, team: "away", tags }]);
    expect(d.defensive).toBe(true);
    expect(d.key).toBe("mo:possesso:pressing_alto:o");
    const right = d.patterns.find((p) => p.clipIds[0].startsWith("right"))!;
    expect(right.successText).toBe("li ferma prima di metà campo 5 volte su 5");
    expect(d.strengths[0].id.startsWith("left")).toBe(false);
  });

  it("il punteggio scritto sul tag tiene l'origine dell'importazione", () => {
    const t = rankedTag(planted.tags[0], r.strengths[0], "strengths");
    expect(t.ai_score).toBe(1);
    expect(t.ai_reason!.startsWith("Da Sportscode (a.xml): CB · Punti di forza n. 1 · ")).toBe(true);
    expect(rankedTag(t, r.weaknesses[0], "weaknesses").ai_reason!.startsWith("Da Sportscode (a.xml): CB · Punti deboli n. 1")).toBe(true);
  });
});

describe("worker", () => {
  it("dà lo stesso ordine del calcolo sulla pagina, anche dopo la copia dei messaggi", () => {
    const held = structuredClone({ type: "data" as const, data: planted.data, map, names: { home: "A", away: "B" } });
    const msg = structuredClone({ type: "rank" as const, id: 7, videoId: "v", matchId: "m1", team: "home" as const, tags: planted.tags, context: [] });
    const out = handle(held, msg, () => 0);
    expect("ranking" in out).toBe(true);
    const direct = rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags, context: [] }]);
    expect(structuredClone((out as { ranking: unknown }).ranking)).toEqual(direct);
    expect(handle(null, msg)).toEqual({ id: 7, error: "Pre-analisi non caricata" });
  });
});
