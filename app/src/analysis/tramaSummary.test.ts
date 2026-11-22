import { describe, expect, it } from "vitest";
import type { TagEvent, Video } from "../api/types";
import { buildCodebook } from "./codebook";
import { readEvent } from "./perspective";
import { analyzedMinutes, buildSummary, sameSummary, tagRows, type TagMapping } from "./tramaSummary";

const book = buildCodebook();
const P1 = "6f1c1b1e-0000-4000-8000-0000000000a2";
const GONE = "6f1c1b1e-0000-4000-8000-0000000000a9";

const video = { id: "v1", part: "1T", kickoff_offset: 10, duration: 2700 } as unknown as Video;
const second = { id: "v2", part: "2T", kickoff_offset: 0, duration: 2760 } as unknown as Video;

const moment = (id: string, start: number, extra: Partial<TagEvent> = {}): TagEvent =>
  ({
    id, video_id: "v1", kind: "moment", moment: "transizione", owner: "away", attack_phase: "", defense_phase: "",
    code: "", at: null, start, end: start + 12, labels: {}, players: ["Nome Cognome"], note: "nota privata",
    origin: "manual", status: "confirmed", ...extra,
  }) as TagEvent;

const project = { home_name: "Noi", away_name: "Avversaria", match_date: "2026-11-14", competition: "Juniores", videos: [video, second] };

describe("riepilogo per Trama (match-analysis/1)", () => {
  const events = [moment("a", 70), moment("b", 500), moment("c", 900, { status: "proposed" }), moment("d", 1300, { kind: "marker" })];
  const key = readEvent(events[0]!, "home", book).rowKey;

  it("elenca i tag confermati dal lato della squadra analizzata, senza proposte né segnalibri", () => {
    const rows = tagRows(events, "home", book);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key, clips: 2, seconds: 24 });
  });

  it("conta per principio ed esito, con i minuti di gioco, e porta solo conteggi", () => {
    const mapping: TagMapping = { [key]: { principle_id: P1, outcome: "negative" } };
    const { body, unmapped, stale } = buildSummary({ project, events, team: "home", book, mapping, knownPrinciples: new Set([P1]) });
    expect(body).toEqual({
      event_id: null, opponent: "Avversaria", played_on: "2026-11-14", competition: "Juniores",
      score_for: null, score_against: null, analyzed_minutes: 91,
      findings: [{ principle_id: P1, outcome: "negative", clip_count: 2, total_seconds: 24, minutes: [2, 9] }],
    });
    expect(unmapped).toEqual([]);
    expect(stale).toEqual([]);
    const text = JSON.stringify(body);
    expect(text).not.toContain("Nome Cognome");
    expect(text).not.toContain("nota privata");
  });

  it("senza mappatura il tag resta fuori; un principio non più nel modello viene segnalato", () => {
    const none = buildSummary({ project, events, team: "home", book, mapping: {}, knownPrinciples: new Set([P1]) });
    expect(none.body.findings).toEqual([]);
    expect(none.unmapped).toHaveLength(1);
    const gone = buildSummary({
      project, events, team: "home", book, mapping: { [key]: { principle_id: GONE, outcome: "negative" } }, knownPrinciples: new Set([P1]),
    });
    expect(gone.body.findings).toEqual([]);
    expect(gone.stale).toHaveLength(1);
  });

  it("principi ed esito della clip vincono sulla mappatura del tag; più principi contano in ognuno", () => {
    const P2 = "6f1c1b1e-0000-4000-8000-0000000000a3";
    const mapping: TagMapping = { [key]: { principle_id: P1, outcome: "negative" } };
    const own = [
      moment("a", 70, { principles: [P2], outcome: "positive" }),
      moment("b", 500, { outcome: "positive" }),
      moment("e", 600, { principles: [P1, P2, P2] }),
    ];
    const { body, unmapped } = buildSummary({ project, events: own, team: "home", book, mapping, knownPrinciples: new Set([P1, P2]) });
    const byKey = Object.fromEntries(body.findings.map((f) => [`${f.principle_id}|${f.outcome}`, f.clip_count]));
    // a: only P2 positive; b: the tag's principle with the clip's outcome; e: P1 and P2 once each with the tag's outcome.
    expect(byKey).toEqual({ [`${P2}|positive`]: 1, [`${P1}|positive`]: 1, [`${P1}|negative`]: 1, [`${P2}|negative`]: 1 });
    expect(unmapped).toEqual([]);
    // Without mapping, a clip with its own principles counts; the others stay to map.
    const none = buildSummary({ project, events: own, team: "home", book, mapping: {}, knownPrinciples: new Set([P1, P2]) });
    expect(none.body.findings.reduce((n, f) => n + f.clip_count, 0)).toBe(3);
    expect(none.unmapped[0]).toMatchObject({ clips: 1 });
  });

  it("minuti analizzati tra 1 e 150 e confronto con l'ultimo invio", () => {
    expect(analyzedMinutes([])).toBe(1);
    expect(analyzedMinutes([{ duration: 99999 } as Video])).toBe(150);
    const { body } = buildSummary({ project, events, team: "home", book, mapping: {}, knownPrinciples: new Set() });
    expect(sameSummary(body, { ...body })).toBe(true);
    expect(sameSummary(null, body)).toBe(false);
    expect(sameSummary({ ...body, score_for: 1 }, body)).toBe(false);
  });
});
