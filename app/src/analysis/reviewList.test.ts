import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import type { CodeRanking, RankedClip } from "../ai/patterns";
import { buildCodebook } from "./codebook";
import {
  afterDecision, arrange, codeOptions, DEFAULT_PREFS, facetCounts, facetOf, filterItems, lastTags, MODE_KEY, readMode,
  readReviewPrefs, REVIEW_KEY, reviewItems, stepProposal, stepSelection, writeMode, writeReviewPrefs, type Facet,
} from "./reviewList";

const ev = (id: string, start: number, end: number, extra: Partial<TagEvent> = {}): TagEvent => ({
  id, video_id: "v", kind: "moment", moment: "possesso", owner: "home", attack_phase: "sviluppo_medio", defense_phase: "",
  code: "", at: null, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed", ...extra,
});
const ai = (id: string, start: number, score: number, extra: Partial<TagEvent> = {}) =>
  ev(id, start, start + 5, { origin: "ai", status: "proposed", ai_score: score, ...extra });
const imp = (id: string, start: number, extra: Partial<TagEvent> = {}) =>
  ev(id, start, start + 5, { origin: "import", status: "proposed", ai_score: null, attack_phase: "costruzione_bassa", ...extra });
const shot = (id: string, at: number, extra: Partial<TagEvent> = {}) =>
  ev(id, at - 8, at + 3, { kind: "event", moment: "", attack_phase: "", code: "tiro", at, ...extra });

const book = buildCodebook({});
const all = (): Set<Facet> => new Set(["confirmed", "ai", "import"]);

/** In memory, like localStorage. */
function memory(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

describe("Rivedere: un solo elenco di tag e proposte", () => {
  const events = [
    ev("t1", 0, 20),
    ai("a1", 30, 0.9, { kind: "event", moment: "", attack_phase: "", code: "tiro", at: 32 }),
    ai("a2", 40, 0.4),
    ai("a3", 50, 0.75, { kind: "event", moment: "", attack_phase: "", code: "tiro", at: 52 }),
    imp("i1", 60),
    imp("i2", 70),
    shot("t2", 90, { labels: { flag: ["rivedere"] } }),
    ai("r1", 100, 0.8, { status: "rejected" }),
    ev("open", 120, 120),
  ];

  it("ogni elemento ha la sua origine; scartate e momento in registrazione non compaiono", () => {
    expect(events.map(facetOf)).toEqual(["confirmed", "ai", "ai", "ai", "import", "import", "confirmed", null, "confirmed"]);
    const items = reviewItems(events, "home", book);
    expect(items.map((x) => x.ev.id)).toEqual(["t1", "a1", "a2", "a3", "i1", "i2", "t2"]);
  });

  it("i filtri si combinano: origine, codice o fase, segnalati, testo", () => {
    const items = reviewItems(events, "home", book);
    expect(filterItems(items, new Set(["ai"]), "").map((x) => x.ev.id)).toEqual(["a1", "a2", "a3"]);
    expect(filterItems(items, new Set(["ai", "import"]), "").map((x) => x.ev.id)).toEqual(["a1", "a2", "a3", "i1", "i2"]);
    const shots = codeOptions(items).find((o) => o.name === "Tiro")!;
    expect(shots.n).toBe(3);
    expect(filterItems(items, new Set(["ai"]), shots.value).map((x) => x.ev.id)).toEqual(["a1", "a3"]);
    expect(filterItems(items, all(), "EV").map((x) => x.ev.id)).toEqual(["a1", "a3", "t2"]);
    expect(filterItems(items, all(), "FLAG").map((x) => x.ev.id)).toEqual(["t2"]);
    expect(filterItems(items, all(), "FP").map((x) => x.ev.id)).toEqual(["t1", "a2", "i1", "i2"]);
    expect(filterItems(items, all(), "", "costruzione").map((x) => x.ev.id)).toEqual(["i1", "i2"]);
  });

  it("i numeri sui chip contano con gli altri filtri", () => {
    const items = reviewItems(events, "home", book);
    expect(facetCounts(items, "")).toEqual({ confirmed: 2, ai: 3, import: 2 });
    const shots = codeOptions(items).find((o) => o.name === "Tiro")!.value;
    expect(facetCounts(items, shots)).toEqual({ confirmed: 1, ai: 2, import: 0 });
  });

  it("codici del filtro nell'ordine della pulsantiera, eventi in fondo", () => {
    const names = codeOptions(reviewItems(events, "home", book)).map((o) => [o.momento, o.name]);
    expect(names[names.length - 1]).toEqual([null, "Tiro"]);
    expect(names.slice(0, -1).every(([m]) => m === "FP")).toBe(true);
  });

  it("sviluppo e transizioni generici: codici a sé nel filtro, letti dalle due parti", () => {
    const list = [
      ev("m", 0, 10),
      imp("g", 20, { attack_phase: "sviluppo" }),
      imp("o", 40, { owner: "away", attack_phase: "sviluppo" }),
      imp("tp", 60, { moment: "transizione", attack_phase: "transizione_pos" }),
    ];
    const items = reviewItems(list, "home", book);
    const names = codeOptions(items).map((o) => [o.momento, o.name]);
    expect(names).toEqual(expect.arrayContaining([["FP", "Sviluppo medio"], ["FP", "Sviluppo"], ["FNP", "Loro sviluppo"], ["TP", "Transizione positiva"]]));
    const only = codeOptions(items).find((o) => o.name === "Sviluppo")!.value;
    expect(filterItems(items, all(), only).map((x) => x.ev.id)).toEqual(["g"]);
  });

  it("per tempo e per affidabilità (solo quella dell'AI; il resto dopo, per tempo)", () => {
    const items = reviewItems(events, "home", book);
    expect(arrange(items, "time", null, "strengths")[0].items.map((x) => x.ev.id)).toEqual(["t1", "a1", "a2", "a3", "i1", "i2", "t2"]);
    const byScore = arrange(items, "score", null, "strengths");
    expect(byScore).toHaveLength(1);
    expect(byScore[0].items.map((x) => x.ev.id)).toEqual(["a1", "a3", "a2", "t1", "i1", "i2", "t2"]);
    // An accepted imported tag keeps its place in the importance order as ai_score: it is not a reliability.
    const kept = reviewItems([ev("x", 0, 5, { origin: "import", ai_score: 1 }), ai("y", 10, 0.5)], "home", book);
    expect(arrange(kept, "score", null, "strengths")[0].items.map((x) => x.ev.id)).toEqual(["y", "x"]);
  });

  it("per importanza: le proposte per codice come nella coda, poi i confermati (le importate ordinate prima)", () => {
    const rc = (id: string, rank: number): RankedClip => ({ id, sourceId: "v", matchId: "m", rank, score: 1 - rank / 4, reason: `r${rank}`, pattern: 0, exception: false, effective: false, E: rank === 0 ? 0.6 : null });
    const ranking = { key: "k", strengths: [rc("i2", 0), rc("i1", 1)], weaknesses: [rc("i1", 0), rc("i2", 1)] } as unknown as CodeRanking;
    const withAccepted = [...events, ev("acc", 5, 9, { origin: "import", ai_score: 0.9 })];
    const groups = arrange(reviewItems(withAccepted, "home", book), "importance", [ranking], "strengths");
    expect(groups.map((g) => [g.kind, g.items.map((x) => x.ev.id)])).toEqual([
      ["ranked", ["i2", "i1"]],
      ["rest", ["a1", "a2", "a3"]],
      ["confirmed", ["acc", "t1", "t2"]],
    ]);
    // The ranked copy carries the place in the list.
    expect(groups[0].items[0].ev.ai_score).not.toBeNull();
    expect(groups[0].figures.i2.E).toBe(0.6);
    const weak = arrange(reviewItems(events, "home", book), "importance", [ranking], "weaknesses");
    expect(weak[0].items.map((x) => x.ev.id)).toEqual(["i1", "i2"]);
    // Without a ranking yet: everything proposed in the rest, by time.
    expect(arrange(reviewItems(events, "home", book), "importance", null, "strengths")[0].items.map((x) => x.ev.id)).toEqual(["a1", "a2", "a3", "i1", "i2"]);
  });
});

describe("Rivedere: tasti", () => {
  const list = [ev("t1", 0, 5), ai("a", 10, 0.8), ev("t2", 20, 25), ai("b", 30, 0.5), ev("t3", 40, 45)];

  it("↑ ↓ passano per tutti gli elementi", () => {
    const ids = ["a", "b", "c"];
    expect(stepSelection(ids, "b", 1)).toBe(2);
    expect(stepSelection(ids, null, -1)).toBe(2);
    expect(stepSelection([], "a", 1)).toBeNull();
  });

  it("← → passano da una proposta all'altra, saltando i tag", () => {
    expect(stepProposal(list, null, 1)?.id).toBe("a");
    expect(stepProposal(list, "a", 1)?.id).toBe("b");
    expect(stepProposal(list, "b", 1)?.id).toBe("b");
    expect(stepProposal(list, "b", -1)?.id).toBe("a");
    expect(stepProposal(list, "t2", 1)?.id).toBe("b");
    expect(stepProposal(list, "t2", -1)?.id).toBe("a");
    expect(stepProposal(list, "t1", -1)).toBeNull();
    expect(stepProposal([ev("t", 0, 5)], null, 1)).toBeNull();
  });

  it("dopo accetta o scarta: la proposta dopo, o quella prima se era l'ultima", () => {
    expect(afterDecision(list, "a")?.id).toBe("b");
    expect(afterDecision(list, "b")?.id).toBe("a");
    expect(afterDecision([ai("solo", 0, 0.5)], "solo")).toBeNull();
  });
});

describe("Taggare: ultimi tag", () => {
  const events = [ev("a", 0, 5), ev("b", 10, 15), ev("c", 20, 25), ev("d", 30, 35), ev("e", 40, 45), ev("f", 50, 55), ai("p", 60, 0.9)];

  it("prima quelli fatti adesso (l'ultimo in cima), poi i più avanti nel video", () => {
    expect(lastTags(events, ["b", "a"]).map((e) => e.id)).toEqual(["a", "b", "f", "e", "d"]);
    expect(lastTags(events, []).map((e) => e.id)).toEqual(["f", "e", "d", "c", "b"]);
    expect(lastTags(events, ["gone", "p", "c"], 2).map((e) => e.id)).toEqual(["c", "f"]);
  });
});

describe("modalità e filtri ricordati", () => {
  it("la prima volta Taggare, poi l'ultima scelta", () => {
    const s = memory();
    expect(readMode(s)).toBe("tag");
    writeMode(s, "review");
    expect(s.data.get(MODE_KEY)).toBe("review");
    expect(readMode(s)).toBe("review");
    expect(readMode(memory({ [MODE_KEY]: "boh" }))).toBe("tag");
    expect(readMode(null)).toBe("tag");
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readMode(broken)).toBe("tag");
    expect(() => writeMode(broken, "review")).not.toThrow();
  });

  it("chip e ordine: solo valori validi, mai nessun chip acceso", () => {
    const s = memory();
    expect(readReviewPrefs(s)).toEqual(DEFAULT_PREFS);
    writeReviewPrefs(s, { facets: ["ai"], order: "score" });
    expect(readReviewPrefs(s)).toEqual({ facets: ["ai"], order: "score" });
    expect(readReviewPrefs(memory({ [REVIEW_KEY]: JSON.stringify({ facets: [], order: "x" }) }))).toEqual(DEFAULT_PREFS);
    expect(readReviewPrefs(memory({ [REVIEW_KEY]: "{" }))).toEqual(DEFAULT_PREFS);
    expect(readReviewPrefs(memory({ [REVIEW_KEY]: JSON.stringify({ facets: ["import", "zzz", "confirmed"] }) })).facets).toEqual(["confirmed", "import"]);
  });
});
