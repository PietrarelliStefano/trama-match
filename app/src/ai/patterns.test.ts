import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, AnalysisSample, TagEvent } from "../api/types";
import { handle } from "./analysisTasks";
import type { LearnedModel } from "./learn";
import { loadMatch, type MatchLoader } from "./matchClips";
import {
  assignRoles, clipDistance, clipFeaturesOf, cluster, codeOf, dealtAtRandom, fitRoles, NEEDS_TRACKING, needsTracking, corridor, corridors, deliveryZone, describeSetPiece, extractClips, featureKey, hungarian, mergeClips, mergeRanking,
  outcomeKind, outcomeValue, parseImportanceReason, RANKING_DEFAULTS, RANKING_LABELS, rankClips, rankedTag, rankTags, resample, sequenceDistance, setOutcome, xT, xtGain, XT_GRID,
  type OutcomeEvidence,
} from "./patterns";
import { otherTeamMatches, othersMessage } from "./teamMatches";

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
    const s = mergeRanking({ routeWeight: -1, structureWeight: "x", openingS: 5, outcomeWeight: 0.5 });
    expect(s.routeWeight).toBe(RANKING_DEFAULTS.routeWeight);
    expect(s.structureWeight).toBe(RANKING_DEFAULTS.structureWeight);
    expect(s.openingS).toBe(5);
    // The outcome is no longer part of the likeness between clips: a file saved with its weight is read without it.
    expect("outcomeWeight" in s).toBe(false);
    expect("outcomeWeight" in RANKING_DEFAULTS).toBe(false);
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
    // «Situazione» says how it starts (the first seconds of the ball, the shape), nothing of how it ends.
    expect(left.description).toContain("inizio centrale, palla subito verso sinistra");
    expect(right.description).toContain("inizio centrale, palla subito verso destra");
    expect(right.description).toContain("mediano tra i centrali");
    for (const p of r.patterns) expect(p.description).not.toMatch(/uscita|metà campo|persa|tiro/);
    // Tighter than anything chance gave, in every run.
    for (const p of r.patterns) expect(p.chance).toBe(0);
    expect(r.order).toBe("costanti");
    expect(r.orderNote).toBe("");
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

describe("costanti solo se più strette del caso", () => {
  const source = { id: "v", matchId: "m1", data: planted.data, map, team: "home" as const, tags: planted.tags };

  it("l'esito non entra nella somiglianza: stesso inizio ed esiti opposti restano vicini", () => {
    const clips = clipFeaturesOf([source]).get("mo:possesso:costruzione_bassa:o")!;
    fitRoles(clips);
    const [a, b] = clips.filter((c) => c.id.startsWith("left"));
    const S = mergeRanking();
    const same = clipDistance(a, b, S);
    expect(same.parts).toEqual(["percorso", "struttura"]);
    const lost = clipDistance(a, { ...b, outcome: "persa_dietro", outcomeValue: 0, E: 0 }, S);
    expect(lost.d).toBe(same.d);
    // The opening is the first 4 s of the route, in 5 points.
    expect(a.opening).toHaveLength(5);
    expect(a.opening![4][1]).toBeLessThan(a.opening![0][1] - 10);
  });

  it("le stesse clip coi pezzi dell'inizio rimescolati non hanno costanti", () => {
    const clips = clipFeaturesOf([source]).get("mo:possesso:costruzione_bassa:o")!;
    fitRoles(clips);
    const code = codeOf(planted.tags[0], "home")!;
    let withPatterns = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const dealt = dealtAtRandom(clips, rng(seed)).map((c) => ({ ...c, players: c.roles!.filter((p): p is [number, number] => !!p), roles: null }));
      const [r] = rankClips([{ key: code.key, code, clips: dealt }]);
      if (r.patterns.length) withPatterns++;
      else expect(r.order).toBe("efficacia");
    }
    // Not never: these made-up clips have only three routes and two shapes, so the same pieces meet again by luck
    // more often than on real clips (there, about one code in ten: scripts/eval/patterns_diag.ts).
    expect(withPatterns).toBeLessThanOrEqual(3);
    // Asked not to compare with chance (patternChance 1), the old groups come back on the same dealt clips.
    const dealt = dealtAtRandom(clips, rng(1)).map((c) => ({ ...c, players: c.roles!.filter((p): p is [number, number] => !!p), roles: null }));
    const [old] = rankClips([{ key: code.key, code, clips: dealt }], { patternChance: 1 });
    expect(old.patterns.length).toBeGreaterThan(0);
  });

  it("poche clip (da 3 a 17): mai un errore, sempre due liste complete, e sotto le 8 lo dice", () => {
    for (let n = 3; n <= 15; n++) {
      const [r] = rankTags([{ ...source, tags: planted.tags.slice(0, n) }]);
      expect(r.strengths).toHaveLength(n);
      expect(new Set(r.weaknesses.map((x) => x.id))).toEqual(new Set(r.strengths.map((x) => x.id)));
      if (n < 8) {
        expect(r.order).toBe("efficacia");
        expect(r.orderNote).toBe(`Poche clip (${n}): ordine per efficacia`);
        expect(r.patterns).toEqual([]);
        expect(r.strengths[0].parts).toMatchObject({ title: "Poche clip: ordine per efficacia", pattern: null, recurs: "" });
        // Best first, worst first.
        const E = r.strengths.map((x) => x.E!);
        expect([...E].sort((a, b) => b - a)).toEqual(E);
        expect(r.weaknesses[0].E).toBe(Math.min(...E));
      } else if (!r.patterns.length) {
        expect(r.order).toBe("efficacia");
        expect(r.orderNote).toContain("Nessuna situazione si ripete");
        expect(r.strengths[0].parts!.title).toBe("Nessuna situazione ricorrente: ordine per efficacia");
      } else expect(r.order).toBe("costanti");
    }
    // 17 clips of the analyst's kind: 9 that start the same way and 8 that do not repeat.
    const lone: Plan[] = Array.from({ length: 8 }, (_, i) => ({ shape: i % 2 ? PIVOT : BACK4, route: [[0, 6 + i * 3, 8 + i * 7], [4, 30 - i * 2, 60 - i * 6], [9, 55, 30 + (i % 3) * 10]] as [number, number, number][] }));
    const { data, starts } = buildMatch([...Array.from({ length: 9 }, () => LEFT_GOOD), ...lone], 9);
    const [r17] = rankTags([{ id: "v", matchId: "m", data, map, team: "home", tags: starts.map((t, i) => tag(`${i < 9 ? "same" : "lone"}${i}`, t)) }]);
    expect(r17.order).toBe("costanti");
    const big = [...r17.patterns].sort((a, b) => b.size - a.size)[0];
    expect(big.clipIds.filter((id) => id.startsWith("same")).length).toBeGreaterThanOrEqual(8);
    expect(big.clipIds.filter((id) => id.startsWith("lone")).length).toBeLessThanOrEqual(1);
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
    // Four clips are too few to look for patterns by default: here the search is forced (and chance is not asked).
    const [x] = rankTags([{ id: "v", matchId: "m", data, map, team: "home", tags, context: [shot] }], { minCodeClips: 3, patternChance: 1 });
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

describe("motivo in tre parti (Situazione / Si ripete / Questa clip)", () => {
  const [r] = rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags }]);

  it("ogni clip ordinata porta le parti, e il testo le mette in ordine fisso", () => {
    const first = r.strengths[0];
    expect(first.parts).toBeTruthy();
    expect(first.parts!.title).toMatch(/^Costante /);
    expect(first.parts!.pattern).toBe(r.patterns[first.pattern!].description);
    // How it usually ends is said here, worked out after the clips were grouped by how they start.
    expect(first.parts!.recurs).toMatch(/^5 volte; supera metà campo 5 volte su 5; efficacia media \d+%; uscita a sinistra 5 volte$/);
    expect(first.parts!.clip).toMatch(/^la più tipica; questa: .+; efficacia \d+%/);
    expect(first.reason).toBe(`${first.parts!.title} · Situazione: ${first.parts!.pattern} · Si ripete: ${first.parts!.recurs} · Questa clip: ${first.parts!.clip}`);
    // Inside a part the pieces never use the separator of the parts.
    for (const x of [...r.strengths, ...r.weaknesses]) for (const part of [x.parts!.pattern ?? "", x.parts!.recurs, x.parts!.clip]) expect(part).not.toContain(" · ");
  });

  it("dal tag accettato si rileggono lista, posto, parti ed efficacia", () => {
    const x = r.strengths[3];
    const t = rankedTag(planted.tags.find((e) => e.id === x.id)!, x, "strengths");
    const back = parseImportanceReason(t.ai_reason)!;
    expect(back).toEqual({
      origin: "Da Sportscode (a.xml): CB", list: "forza", position: 4,
      title: x.parts!.title, pattern: x.parts!.pattern, recurs: x.parts!.recurs, clip: x.parts!.clip,
      effectiveness: Math.round(x.E! * 100) / 100, chosen: null,
    });
    const weak = parseImportanceReason(rankedTag(t, r.weaknesses[0], "weaknesses").ai_reason)!;
    expect([weak.origin, weak.list, weak.position]).toEqual(["Da Sportscode (a.xml): CB", "deboli", 1]);
    // Without an origin, and with the learned share at the end.
    const bare = parseImportanceReason(`Punti di forza n. 2 · ${x.reason} · dalle tue scelte: 73% (era n. 5)`)!;
    expect([bare.origin, bare.position, bare.chosen, bare.clip]).toEqual(["", 2, 0.73, x.parts!.clip]);
  });

  it("eccezioni senza «Situazione»; ciò che non è un ordine per importanza dà null", () => {
    const { data, starts } = buildMatch([LEFT_GOOD, LEFT_GOOD, LEFT_GOOD, RIGHT_LOST], 5);
    const tags = starts.map((s, i) => tag(`c${i}`, s));
    const [x] = rankTags([{ id: "v", matchId: "m", data, map, team: "home", tags }], { minCodeClips: 3, patternChance: 1 });
    const last = x.strengths[x.strengths.length - 1];
    expect(last.parts).toMatchObject({ title: "Eccezione", pattern: null, recurs: "situazione che non si ripete" });
    const back = parseImportanceReason(rankedTag(tags[3], last, "strengths").ai_reason)!;
    expect([back.title, back.pattern, back.recurs]).toEqual(["Eccezione", null, "situazione che non si ripete"]);
    expect(parseImportanceReason("Da Sportscode (a.xml): CB")).toBeNull();
    expect(parseImportanceReason("Palla a Casa (100% dei tocchi), nel terzo difensivo per 24 s")).toBeNull();
    expect(parseImportanceReason("Punti di forza n. 1 · Costante efficace · uscita a sinistra · 5 volte")).toBeNull(); // the layout of before
    expect(parseImportanceReason(undefined)).toBeNull();
  });
});

describe("regole della gara nell'ordine per importanza", () => {
  it("possessi, gioco fermo ed eventi AI si leggono con le regole date; il worker le passa", () => {
    const rules = { stopStillS: 0, stopOutS: 0, stopMinS: 15, shotMs: 25, entryGapS: 0 };
    const direct = rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags, rules }]);
    const held = { type: "data" as const, data: planted.data, map, names: { home: "A", away: "B" } };
    const out = handle(held, { type: "rank", id: 1, videoId: "v", matchId: "m1", team: "home", tags: planted.tags, context: [], rules });
    expect("ranking" in out && out.ranking).toEqual(JSON.parse(JSON.stringify(direct)));
    // Without rules: the defaults, as before.
    const plain = handle(held, { type: "rank", id: 2, videoId: "v", matchId: "m1", team: "home", tags: planted.tags, context: [] });
    expect("ranking" in plain && plain.ranking).toEqual(JSON.parse(JSON.stringify(rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags }]))));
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
    expect((out as { tracking?: boolean }).tracking).toBe(true);
    expect(handle(null, { type: "run", id: 8, rules: {} })).toEqual({ id: 8, error: "Pre-analisi non caricata" });
  });

  it("senza pre-analisi risponde lo stesso: ordine dai soli esiti dei tag, e lo dice", () => {
    const tags = planted.tags.slice(0, 6).map((t, i): TagEvent => ({ ...t, labels: i === 4 ? { esito: "tiro" } : i === 1 ? { esito: "palla_persa" } : {} }));
    const goal: TagEvent = { ...tag("g", tags[2].start + 6), kind: "event", moment: "", attack_phase: "", code: "gol", at: tags[2].start + 6, status: "confirmed" };
    const chance: TagEvent = { ...tag("o", tags[3].start + 4), kind: "event", moment: "", attack_phase: "", code: "occasione", at: tags[3].start + 4, status: "confirmed" };
    const out = handle(null, structuredClone({ type: "rank" as const, id: 9, videoId: "v", matchId: "m1", team: "home" as const, tags, context: [goal, chance] }), () => 0) as { ranking: ReturnType<typeof rankTags>; tracking: boolean };
    expect(out.tracking).toBe(false);
    expect(needsTracking(out.ranking)).toBe(true);
    const [r] = out.ranking;
    expect(r.order).toBe("esiti");
    expect(r.orderNote).toBe(`${NEEDS_TRACKING}: ordine dai soli esiti dei tag (4 clip su 6 con un esito)`);
    expect(r.patterns).toEqual([]);
    // Goal and shots first (in time order among equals), the ball lost after them, the clips with no outcome last in time order.
    expect(r.strengths.map((x) => x.id)).toEqual([tags[2].id, tags[3].id, tags[4].id, tags[1].id, tags[0].id, tags[5].id]);
    expect(r.weaknesses.map((x) => x.id)).toEqual([tags[1].id, tags[2].id, tags[3].id, tags[4].id, tags[0].id, tags[5].id]);
    expect(r.strengths[0].reason).toBe("Ordine dai soli esiti dei tag · Questa clip: questa: gol (dai tuoi tag); efficacia 100%");
    expect(r.strengths[5].reason).toBe("Ordine dai soli esiti dei tag · Questa clip: esito non indicato nei tag");
    // The reason still reads back from an accepted tag.
    expect(parseImportanceReason(rankedTag(tags[2], r.strengths[0], "strengths").ai_reason)).toMatchObject({ title: "Ordine dai soli esiti dei tag", pattern: null, recurs: "", effectiveness: 1 });
  });

  it("senza pre-analisi e senza esiti nei tag: ordine di tempo, uguale nelle due liste", () => {
    const tags = [planted.tags[4], planted.tags[0], planted.tags[2]];
    const [r] = rankTags([{ id: "v", matchId: "m1", data: null, map: {}, team: "home", tags }]);
    expect(r.order).toBe("tempo");
    expect(r.orderNote).toBe(`${NEEDS_TRACKING}: clip in ordine di tempo`);
    const inTime = [planted.tags[0].id, planted.tags[2].id, planted.tags[4].id];
    expect(r.strengths.map((x) => x.id)).toEqual(inTime);
    expect(r.weaknesses.map((x) => x.id)).toEqual(inTime);
    expect(r.strengths.every((x) => x.E === null && !x.exception)).toBe(true);
    // An analysis with no samples is no analysis.
    const [empty] = rankTags([{ id: "v", matchId: "m1", data: { ...planted.data, samples: [] }, map, team: "home", tags }]);
    expect(empty.order).toBe("tempo");
    // With a pre-analysis the answer is never «serve la pre-analisi».
    expect(needsTracking(rankTags([{ id: "v", matchId: "m1", data: planted.data, map, team: "home", tags: planted.tags }]))).toBe(false);
    expect(needsTracking([])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Several matches: the others inform patterns and effectiveness, only this one is listed

describe("ultime gare della squadra", () => {
  const src = (id: string, matchId: string, tags: TagEvent[]) => ({ id, matchId, data: planted.data, map, team: "home" as const, tags });
  // This match: two «left» and one «right» (no pattern alone); the other two matches have the rest.
  const here = planted.tags.filter((t) => ["left0", "left3", "right1"].includes(t.id));
  const rest = planted.tags.filter((t) => !here.includes(t));
  const mine = () => extractClips([src("v", "m1", here)]);
  const others = () => [...extractClips([src("v2", "m2", rest.slice(0, 6))]), ...extractClips([src("v3", "m3", rest.slice(6))])];

  it("da sola questa gara non ha costanti; con le altre sì, e la ricorrenza conta le partite", () => {
    const [alone] = rankClips(mine());
    expect(alone.patterns).toHaveLength(0);
    expect(alone.listed).toBe(3);
    const [r] = rankClips(mergeClips(mine(), others()), undefined, { listMatch: "m1" });
    expect(r.matches).toBe(3);
    expect(r.clips).toBe(15);
    expect(r.listed).toBe(3);
    expect(r.patterns).toHaveLength(3);
    const left = r.patterns.find((p) => p.clipIds.includes("left0"))!;
    expect([left.size, left.matches, left.matchesAll, left.here]).toEqual([5, 3, 3, 2]);
    const long = r.patterns.find((p) => p.clipIds[0].startsWith("long"))!;
    expect(long.here).toBe(0);
    expect(long.matches).toBe(2);
    // A pattern seen in 2 matches out of 3 recurs less than one seen in all three with the same number of clips.
    expect(long.recurrence).toBeCloseTo((5 / 15) * (2 / 3), 6);
    expect(left.recurrence).toBeCloseTo(5 / 15, 6);
  });

  it("in elenco solo le clip di questa gara, numerate tra loro, con «in 3 partite su 3»", () => {
    const [r] = rankClips(mergeClips(mine(), others()), undefined, { listMatch: "m1" });
    for (const list of [r.strengths, r.weaknesses]) {
      expect(new Set(list.map((x) => x.id))).toEqual(new Set(["left0", "left3", "right1"]));
      expect(list.map((x) => x.rank)).toEqual([0, 1, 2]);
      expect(list.every((x) => x.matchId === "m1" && !x.exception)).toBe(true);
    }
    expect(r.strengths[0].id.startsWith("left")).toBe(true);
    expect(r.strengths[0].reason).toContain("5 volte in 3 partite su 3");
    expect(r.strengths[0].E).toBeGreaterThan(0.5);
    expect(r.weaknesses[0].id).toBe("right1");
  });

  it("i codici che questa gara non ha non entrano, e senza altre gare non cambia nulla", () => {
    const foreign = extractClips([src("v2", "m2", rest.map((t) => ({ ...t, attack_phase: "sviluppo_alto" })))]);
    expect(mergeClips(mine(), foreign).map((g) => [g.key, g.clips.length])).toEqual([["mo:possesso:costruzione_bassa:o", 3]]);
    expect(rankClips(mergeClips(mine(), []))).toEqual(rankClips(mine()));
  });

  it("le clip tenute seguono i pesi del momento; la chiave dice quando vanno rilette", () => {
    const kept = structuredClone(others());
    const [a] = rankClips(mergeClips(mine(), kept), { outHalfway: 0.4 }, { listMatch: "m1" });
    const [b] = rankClips(mergeClips(mine(), kept), { outHalfway: 0.9, outFinalThird: 0.95 }, { listMatch: "m1" });
    expect(b.mean).not.toBe(a.mean);
    const [fresh] = rankTags([src("v", "m1", here), src("v2", "m2", rest.slice(0, 6)), src("v3", "m3", rest.slice(6))], { outHalfway: 0.9, outFinalThird: 0.95 }, { listMatch: "m1" });
    expect(b).toEqual(fresh);
    expect(featureKey({ outHalfway: 0.9 })).toBe(featureKey({}));
    expect(featureKey({ windowS: 14 })).not.toBe(featureKey({}));
  });

  it("worker: con le altre gare dà ciò che darebbe il calcolo diretto", () => {
    const held = structuredClone({ type: "data" as const, data: planted.data, map, names: { home: "A", away: "B" } });
    const msg = structuredClone({ type: "rank" as const, id: 3, videoId: "v", matchId: "m1", team: "home" as const, tags: here, context: [], settings: { outBox: 0.9 }, others: others() });
    const out = handle(held, msg, () => 0) as { ranking: unknown };
    expect(out.ranking).toEqual(rankClips(mergeClips(mine(), others()), { outBox: 0.9 }, { listMatch: "m1" }));
  });

  it("una gara letta dal worker: solo i video con tag importati e pre-analisi, un documento alla volta", async () => {
    const asked: string[] = [];
    const ev = (t: TagEvent, video: string, extra: Partial<TagEvent> = {}): TagEvent => ({ ...t, video_id: video, ...extra });
    const events = [
      ...planted.tags.slice(0, 9).map((t, i) => ev(t, "a", i < 6 ? { status: "confirmed", labels: i === 0 ? { flag: ["chiave"] } : {} } : {})),
      ev(planted.tags[9], "a", { status: "rejected" }),
      ev(planted.tags[10], "b"),
      ev(planted.tags[11], "c", { origin: "manual", status: "confirmed" }),
    ];
    const loader: MatchLoader = {
      getProject: async (id) => ({ id, videos: [{ id: "a", second_half: null }, { id: "b", second_half: null }, { id: "c", second_half: null }] }) as never,
      listEvents: async () => events,
      getAnalysis: async (_p, v) => ({ has_data: v !== "b", team_map: map }) as never,
      analysisData: async (_p, v) => {
        asked.push(v);
        return structuredClone(planted.data);
      },
      listSequences: async () => [{ id: "s", name: "", doc: { items: [{ kind: "clip", event_id: planted.tags[1].id }] }, position: 0, created_at: "", updated_at: "" }],
    };
    const match = await loadMatch(loader, { projectId: "p2", team: "home", examples: true });
    // "b" has no pre-analysis, "c" no imported tags: neither document is downloaded.
    expect(asked).toEqual(["a"]);
    expect([match.videos, match.tags]).toEqual([1, 9]);
    expect(match.groups).toHaveLength(1);
    expect(match.groups[0].clips.map((c) => c.matchId)).toEqual(new Array(9).fill("p2"));
    expect(match.groups[0].clips.every((c) => !("data" in c))).toBe(true);
    // Examples: the 6 accepted ones; chosen = flagged or used in a montage.
    expect(match.examples!.map((e) => e.chosen)).toEqual([true, true, false, false, false, false]);
    expect((await loadMatch(loader, { projectId: "p2", team: "home" })).examples).toBeUndefined();
  });

  it("quali gare: stessa squadra per nome, le più recenti fino a questa, mai questa", () => {
    const p = (id: string, home: string, away: string, date: string) =>
      ({ id, name: "", competition: "", match_date: date, venue: "", home_name: home, away_name: away, home_color: "", away_color: "", created_at: `${date}T10:00:00`, updated_at: `u${id}`, analysis_team: "", video_count: 1, duration: 0 }) as const;
    const all = [p("now", "Frosinone", "Sassuolo", "2026-10-16"), p("a", "Inter", "Frosinone Calcio", "2026-10-04"), p("b", "Frosinone", "Lecce", "2026-09-20"), p("c", "Milan", "Lecce", "2026-10-01"), p("later", "Frosinone", "Roma", "2026-10-25")];
    const found = otherTeamMatches(all[0], "home", [...all]);
    expect(found.map((m) => [m.projectId, m.side, m.label, m.stamp])).toEqual([["a", "away", "Inter (04/10)", "ua"], ["b", "home", "Lecce (20/09)", "ub"]]);
    expect(otherTeamMatches(all[0], "away", [...all])).toEqual([]);
    expect(otherTeamMatches(all[0], "home", [...all], 1)).toHaveLength(1);
  });

  it("messaggi della coda: lettura in corso, nessun'altra gara, gare senza tag, gare usate", () => {
    expect(othersMessage({ status: "off" }, "Frosinone")).toBe("");
    expect(othersMessage({ status: "loading", done: 1, total: 4 }, "Frosinone")).toBe("Leggo le altre gare (2 di 4)…");
    expect(othersMessage({ status: "ready", used: 0, found: 0, labels: [] }, "Frosinone")).toBe("Nessun'altra gara di Frosinone in Trama Match: l'ordine usa solo questa.");
    expect(othersMessage({ status: "ready", used: 0, found: 2, labels: [] }, "Frosinone")).toContain("non hanno tag importati con la pre-analisi");
    expect(othersMessage({ status: "ready", used: 2, found: 3, labels: ["Inter (04/10)", "Lecce (20/09)"] }, "Frosinone"))
      .toBe("Costanti su 3 gare: questa e Inter (04/10), Lecce (20/09). Un'altra è senza tag importati o pre-analisi.");
  });
});

// ---------------------------------------------------------------------------
// The analyst's choices blended into the order (learn.ts)

describe("ordine con le scelte imparate", () => {
  const source = { id: "v", matchId: "m1", data: planted.data, map, team: "home" as const, tags: planted.tags };
  const zero = { outcome: 0, progression: 0, bypassed: 0, typicality: 0, recurrence: 0, patternEffectiveness: 0, residual: 0 };
  const model = (weights: Partial<typeof zero>, bias = 0): LearnedModel => ({ weights: { ...zero, ...weights }, bias, examples: 100, positives: 40, auc: 0.7, validation: "partita" });

  it("spento: l'ordine è quello di prima", () => {
    expect(rankTags([source], undefined, { learned: null })).toEqual(rankTags([source]));
  });

  it("acceso: chi l'analista sceglierebbe sale, i posti restano 1, 2, 3… e il motivo lo dice", () => {
    const [base] = rankTags([source]);
    // An analyst who picks the clips that end badly: the «right» ones (lost) come first even among the strengths.
    const [r] = rankTags([source], { learnedShare: 1 }, { learned: model({ outcome: -8 }, 2) });
    expect(base.strengths[0].id.startsWith("left")).toBe(true);
    expect(r.strengths[0].id.startsWith("left")).toBe(false);
    expect(r.strengths.map((x) => x.rank)).toEqual(r.strengths.map((_, i) => i));
    expect(r.strengths[0].score).toBe(1);
    expect(r.strengths[0].chosen!).toBeGreaterThan(r.strengths[r.strengths.length - 1].chosen!);
    expect(r.strengths[0].reason).toMatch(/dalle tue scelte: \d+% \(era n\. \d+\)$/);
    expect(new Set(r.strengths.map((x) => x.id))).toEqual(new Set(base.strengths.map((x) => x.id)));
    // Share 0: the model is shown but does not move anything.
    const [same] = rankTags([source], { learnedShare: 0 }, { learned: model({ outcome: -8 }, 2) });
    expect(same.strengths.map((x) => x.id)).toEqual(base.strengths.map((x) => x.id));
  });

  it("i numeri dietro l'ordine: tipica della costante, ricorrenza ed efficacia della costante", () => {
    const [r] = rankTags([source]);
    const inPattern = r.signals[r.patterns[0].clipIds[0]];
    expect(inPattern.recurrence).toBeCloseTo(r.patterns[0].recurrence, 6);
    expect(inPattern.patternEffectiveness).toBeCloseTo(r.patterns[0].effectiveness, 2);
    expect(inPattern.typicality).toBeGreaterThan(0);
    expect(inPattern.typicality).toBeLessThanOrEqual(1);
    expect(Object.keys(r.signals)).toHaveLength(planted.tags.length);
  });
});

// ---------------------------------------------------------------------------
// Set pieces: synthetic corners by the home team (attacking right), from the right (y = 68)

interface CornerPlan {
  /** Where the ball goes and how long it flies (s). */
  target: P;
  flight: number;
  /** Attackers who run into the box in the 2 s before the kick (final positions). */
  runners: P[];
  marking: "zona" | "uomo";
  first: "att" | "def";
  /** After the first contact: where the ball goes, and whose player is there. */
  then?: { to: P; by: "att" | "def"; carryTo?: P };
  right?: boolean;
}

const RUNNERS: P[] = [[96, 30], [97, 36], [99, 40], [95, 33], [98, 27]];
const ZONE_DEF: P[] = [[100, 30], [100, 34], [100, 38], [96, 31], [96, 37], [93, 34], [102, 33]];

function buildCorners(plans: CornerPlan[]): { data: AnalysisData; kicks: number[] } {
  const samples: AnalysisSample[] = [];
  const kicks: number[] = [];
  let t0 = 0;
  for (const plan of plans) {
    for (let k = 0; k < 20; k++) samples.push({ t: round(t0 + k * 0.2), shot: "primo_piano", cut: k === 0, q: 0, objs: [], ball: null });
    t0 += 4;
    const kick = t0 + 4;
    kicks.push(kick);
    const spot: P = [104.6, plan.right === false ? 0.4 : 67.6];
    const land = kick + plan.flight;
    const later = plan.then ? land + 1.4 : Infinity;
    for (let k = 0; k * 0.2 <= 22; k++) {
      const t = round(t0 + k * 0.2);
      const run = Math.max(0, Math.min(1, (t - (kick - 2)) / 1));
      let ball: P;
      if (t <= kick) ball = spot;
      else if (t <= land) ball = mix(spot, plan.target, (t - kick) / plan.flight);
      else if (!plan.then) ball = plan.target;
      else if (t <= later) ball = mix(plan.target, plan.then.to, (t - land) / 1.4);
      else if (plan.then.carryTo) ball = mix(plan.then.to, plan.then.carryTo, Math.min(1, (t - later) / 7));
      else ball = plan.then.to;
      const objs: AnalysisObject[] = [];
      const home = (id: number, p: P) => objs.push([100 + id, 0, 0, 0, 0, 0, 0, p]);
      const away = (id: number, p: P) => objs.push([200 + id, 0, 1, 0, 0, 0, 0, p]);
      home(0, [spot[0] - 0.4, spot[1]]); // the taker
      plan.runners.forEach((p, i) => home(1 + i, [p[0] - 7 * (1 - run), p[1]]));
      home(7, [84, 30]);
      home(8, [84, 42]);
      home(9, [55, 34]);
      if (plan.marking === "uomo") {
        plan.runners.forEach((p, i) => away(i, [p[0] - 7 * (1 - run) + 1, p[1] + 0.6]));
        away(5, [101, 33]);
        away(6, [101, 36]);
      } else ZONE_DEF.forEach((p, i) => away(i, p));
      away(8, [80, 34]);
      away(9, [60, 30]);
      // Who gets to the ball first stands where it lands; who gets the second ball stands where it goes next.
      (plan.first === "att" ? home : away)(20, [plan.target[0] + 0.4, plan.target[1]]);
      if (plan.then) (plan.then.by === "att" ? home : away)(21, t > later && plan.then.carryTo ? [ball[0] + 0.4, ball[1]] : [plan.then.to[0] + 0.4, plan.then.to[1]]);
      objs.push([99, 1, 0, 0, 0, 0, 0, [2, 34]], [199, 1, 1, 0, 0, 0, 0, [104, 34]]);
      samples.push({ t, shot: "campo_largo", cut: k === 0, q: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1], objs, ball: [0.5, 0.5, 1, [ball[0], ball[1]]] });
    }
    t0 += 22.2;
  }
  return { data: { version: 1, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples }, kicks };
}

const mix = (a: P, b: P, f: number): P => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
const corner = (id: string, kick: number, extra: Partial<TagEvent> = {}): TagEvent =>
  tag(id, kick - 2, { moment: "palla_inattiva", attack_phase: "corner", end: kick + 12, ai_reason: "Da Sportscode (a.xml): Corner", ...extra });

const FAR: P = [97, 28];
const NEAR: P = [99, 41];
const FAR_CLEARED: CornerPlan = { target: FAR, flight: 1.6, runners: RUNNERS, marking: "zona", first: "def", then: { to: [72, 22], by: "def" } };
const FAR_SECOND: CornerPlan = { ...FAR_CLEARED, then: { to: [82, 30], by: "att" } };
const FAR_COUNTER: CornerPlan = { ...FAR_CLEARED, then: { to: [72, 22], by: "def", carryTo: [30, 22] } };
const NEAR_WON: CornerPlan = { target: NEAR, flight: 1.2, runners: RUNNERS.slice(0, 3), marking: "uomo", first: "att" };
const SHORT: CornerPlan = { target: [96, 60], flight: 0.8, runners: RUNNERS.slice(0, 4), marking: "zona", first: "att" };

describe("palle inattive", () => {
  const plans = [FAR_CLEARED, NEAR_WON, FAR_SECOND, NEAR_WON, FAR_COUNTER, NEAR_WON, FAR_CLEARED, SHORT, NEAR_WON, FAR_CLEARED];
  const { data, kicks } = buildCorners(plans);
  const tags = kicks.map((k, i) => corner(`k${i}`, k));
  const shot: TagEvent = { ...tag("tiro", kicks[3] + 3), kind: "event", moment: "", attack_phase: "", code: "tiro", at: kicks[3] + 3, status: "confirmed", origin: "manual" };
  const source = { id: "v", matchId: "m", data, map, team: "home" as const, tags, context: [shot] };
  const clips = clipFeaturesOf([source]).get("mo:palla_inattiva:corner:o")!;
  const of = (i: number) => clips.find((c) => c.id === `k${i}`)!;

  it("zona della battuta vista da dove si batte", () => {
    const right = { x: 105, y: 68 };
    expect(deliveryZone(right, { x: 99, y: 41 })).toBe("primo_palo");
    expect(deliveryZone(right, { x: 99, y: 34 })).toBe("centro");
    expect(deliveryZone(right, { x: 97, y: 28 })).toBe("secondo_palo");
    expect(deliveryZone({ x: 105, y: 0 }, { x: 97, y: 28 })).toBe("primo_palo");
    expect(deliveryZone(right, { x: 84, y: 36 })).toBe("limite");
    expect(deliveryZone(right, { x: 96, y: 60 })).toBe("corto");
    expect(deliveryZone({ x: 60, y: 10 }, { x: 40, y: 30 })).toBe("indietro");
    expect(deliveryZone({ x: 40, y: 10 }, { x: 70, y: 30 })).toBe("lungo");
  });

  it("battuta, lato, giocatori in area, marcatura e primo contatto dalla pre-analisi", () => {
    const far = of(0).setPlay!;
    expect(far.kickAt).toBeCloseTo(kicks[0], 1);
    expect([far.kind, far.side, far.zone]).toEqual(["corner", 2, "secondo_palo"]);
    // 5 runners in the box against the 7 of the zone plus the one who heads it away.
    expect([far.attBox, far.defBox]).toEqual([5, 8]);
    expect(far.attEdge).toBe(2);
    expect(far.marking).toBe("zona");
    expect([far.firstContact, far.secondBall, far.counter]).toEqual(["def", "def", false]);
    const near = of(1).setPlay!;
    expect([near.side, near.zone, near.marking, near.firstContact]).toEqual([2, "primo_palo", "uomo", "att"]);
    expect(near.attBox).toBe(4);
    expect(of(7).setPlay!.zone).toBe("corto");
    expect(of(2).setPlay!.secondBall).toBe("att");
    expect(of(4).setPlay!.counter).toBe(true);
    expect(of(0).missing).toEqual([]);
    const { data: left, kicks: lk } = buildCorners([{ ...FAR_CLEARED, right: false, target: [97, 40] }]);
    const [c] = clipFeaturesOf([{ id: "v", matchId: "m", data: left, map, team: "home", tags: [corner("l", lk[0])] }]).get("mo:palla_inattiva:corner:o")!;
    expect([c.setPlay!.side, c.setPlay!.zone]).toEqual([0, "secondo_palo"]);
  });

  it("conta i giocatori, non le tracce: con gli id che cambiano i numeri in area restano quelli", () => {
    // As in a video pre-analysis: every track gets a new id every 1.8 s, not all at the same moment.
    const broken: AnalysisData = { ...data, samples: data.samples.map((s, i) => ({ ...s, objs: s.objs.map((o): AnalysisObject => [o[0] + 1000 * Math.floor((i + (o[0] % 9)) / 9), o[1], o[2], o[3], o[4], o[5], o[6], o[7]]) })) };
    const again = clipFeaturesOf([{ ...source, data: broken }]).get("mo:palla_inattiva:corner:o")!;
    for (const i of [0, 1, 2, 4, 7]) {
      const a = of(i).setPlay!;
      const b = again.find((c) => c.id === `k${i}`)!.setPlay!;
      expect([b.attBox, b.defBox, b.attEdge, b.defEdge, b.marking], `k${i}`).toEqual([a.attBox, a.defBox, a.attEdge, a.defEdge, a.marking]);
    }
  });

  it("efficacia: tiro entro 8 s 1, primo contatto 0,6, seconda palla 0,4, respinta 0,1, contropiede subito 0", () => {
    expect([of(3).outcome, of(3).E, of(3).outcomeByAnalyst]).toEqual(["tiro", 1, true]);
    expect([of(1).outcome, of(1).E]).toEqual(["pi_primo_contatto", 0.6]);
    expect([of(2).outcome, of(2).E]).toEqual(["pi_seconda_palla", 0.4]);
    expect([of(0).outcome, of(0).E]).toEqual(["pi_respinta", 0.1]);
    expect([of(4).outcome, of(4).E]).toEqual(["pi_contropiede", 0]);
    // A shot later than 8 s after the kick is another action.
    const late = { ...shot, at: kicks[3] + 11, start: kicks[3] + 11 };
    const [again] = clipFeaturesOf([{ ...source, context: [late] }]).get("mo:palla_inattiva:corner:o")!.filter((c) => c.id === "k3");
    expect(again.outcome).toBe("pi_primo_contatto");
    // Nobody tagged it, the AI's ball events miss it: a header that sends the ball fast to the goal mouth is a shot.
    const headed: CornerPlan = { target: [93, 36], flight: 1.4, runners: RUNNERS, marking: "zona", first: "att", then: { to: [104.6, 34], by: "def" } };
    const { data: hd, kicks: hk } = buildCorners([headed, { ...headed, first: "def" }]);
    const hs = clipFeaturesOf([{ id: "v", matchId: "m", data: hd, map, team: "home", tags: [corner("h0", hk[0]), corner("h1", hk[1])] }]).get("mo:palla_inattiva:corner:o")!;
    expect([hs[0].setPlay!.struck, hs[0].outcome, hs[0].outcomeByAnalyst]).toEqual([true, "tiro", false]);
    expect([hs[1].setPlay!.struck, hs[1].outcome]).toEqual([false, "pi_respinta"]);
    expect(setOutcome({ firstContact: null, secondBall: null, counter: false }, false, false)).toBe("sconosciuto");
    expect(setOutcome({ firstContact: null, secondBall: null, counter: false }, false, false, "seconda_nostra")).toBe("pi_seconda_palla");
    expect(setOutcome({ firstContact: "att", secondBall: null, counter: true }, false, false)).toBe("pi_contropiede");
    expect(setOutcome({ firstContact: "def", secondBall: null, counter: true }, true, true)).toBe("gol");
    expect(outcomeValue("pi_primo_contatto", mergeRanking({ outSetFirst: 0.7 }))).toBe(0.7);
  });

  it("le etichette dell'analista (battuta, marcatura, esito) contano più della lettura", () => {
    const labelled = corner("k0", kicks[0], { labels: { battuta: "limite", marcatura: "mista", esito_pi: "gol" } });
    const [c] = clipFeaturesOf([{ ...source, tags: [labelled], context: [] }]).get("mo:palla_inattiva:corner:o")!;
    expect([c.setPlay!.zone, c.setPlay!.marking, c.outcome, c.outcomeByAnalyst]).toEqual(["limite", "mista", "gol", true]);
  });

  it("descrizione in italiano, «nostro» è la squadra analizzata", () => {
    const sp = of(0).setPlay!;
    expect(describeSetPiece(sp, true)).toBe("corner da destra sul secondo palo, 5 in area contro 8 (2 al limite), marcatura a zona, primo contatto loro");
    expect(describeSetPiece(sp, false)).toContain("primo contatto nostro");
    expect(describeSetPiece({ ...sp, zone: "corto", attEdge: 0, marking: null, firstContact: null }, true)).toBe("corner da destra battuto corto, 5 in area contro 8");
    expect(describeSetPiece({ ...sp, kind: "punizione", side: 1, zone: "limite", attBox: null }, true)).toBe("punizione centrale al limite dell'area, marcatura a zona, primo contatto loro");
    expect(describeSetPiece({ ...sp, kind: "rimessa_laterale", side: 0, zone: "lungo", attBox: null, marking: null, firstContact: "att" }, true)).toBe("rimessa laterale da sinistra lunga in avanti, primo contatto nostro");
  });

  it("costanti anche sui corner: secondo palo contro primo palo, la corta è un'eccezione", () => {
    const [r] = rankTags([source]);
    expect(r.setPiece).toBe(true);
    expect(r.patterns).toHaveLength(2);
    const far = r.patterns.find((p) => p.clipIds.includes("k0"))!;
    const near = r.patterns.find((p) => p.clipIds.includes("k1"))!;
    expect(far.clipIds).toEqual(["k0", "k2", "k4", "k6", "k9"]);
    expect(near.clipIds).toEqual(["k1", "k3", "k5", "k8"]);
    expect(far.description).toContain("corner da destra sul secondo palo");
    expect(near.description).toContain("sul primo palo");
    expect(near.successText).toBe("primo contatto o tiro 4 volte su 4");
    expect(far.successText).toBe("primo contatto o tiro 0 volte su 5");
    expect(near.effectiveness).toBeGreaterThan(far.effectiveness);
    expect(r.strengths[0].id.startsWith("k")).toBe(true);
    expect(near.clipIds).toContain(r.strengths[0].id);
    expect(far.clipIds).toContain(r.weaknesses[0].id);
    expect(r.weaknesses[0].reason).toContain("1 contropiede subito");
    const short = r.strengths.find((x) => x.id === "k7")!;
    expect(short.exception).toBe(true);
  });

  it("corner contro: stesso codice visto dall'altra squadra, rigori ancora solo per efficacia", () => {
    const [r] = rankTags([{ ...source, team: "away" }]);
    expect(r.key).toBe("mo:palla_inattiva:corner:x");
    // Who gets to the ball first is how it ended: said of the pattern in «Si ripete», not in its description.
    const withK0 = r.patterns.find((p) => p.clipIds.includes("k0"))!;
    expect(withK0.description).not.toContain("primo contatto");
    expect(r.strengths.find((x) => x.pattern === withK0.index)!.parts!.recurs).toContain("primo contatto nostro");
    const pens = tags.slice(0, 3).map((t) => ({ ...t, attack_phase: "rigore" }));
    const [p] = rankTags([{ ...source, tags: pens }]);
    expect(p.patterns).toEqual([]);
    expect(p.strengths[0].reason).toContain("Palla inattiva, ordinata per efficacia");
  });
});
