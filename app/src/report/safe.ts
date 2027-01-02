/**
 * «Solo dati sicuri» (R1, `PROGETTAZIONE.md` §3.5ter): what the report shows when only official data (ESPN) and the
 * analyst's own decisions may enter. Everything estimated from the video alone stays out: the maps filled from the
 * pre-analysis, the mean shape, the formations read from the tracking, the set-piece figures read from the players.
 */
import type { ReportDoc, SetPieceDoc } from "../api/types";
import type { Computed } from "./compute";

/** On unless the analyst turned it off (reports made before R1 too). */
export const safeOnly = (doc: Pick<ReportDoc, "safe_only">): boolean => doc.safe_only !== false;

/** The computed data the report may show. */
export function safeComputed(doc: Pick<ReportDoc, "safe_only">, computed: Computed | null): Computed | null {
  if (!computed || !safeOnly(doc)) return computed;
  return {
    ...computed,
    zones: computed.zonesSafe ?? { ...computed.zones, team: emptyTeam(), conceded: emptyTeam() },
    metrics: null,
    shapes: {},
    // The plays are read from the players' positions: their tables and the corner maps are estimates.
    setPlays: { plays: [], tags: computed.setPlays.tags },
  };
}

const emptyTeam = () => ({
  buildUp: { items: [], tag: 0, ai: 0 },
  entries: { items: [], tag: 0, ai: 0 },
  crosses: { items: [], tag: 0, ai: 0 },
  recoveries: { items: [], tag: 0, ai: 0 },
  progression: { items: [], tag: 0, ai: 0 },
});

/** Texts that come from the tags or from ESPN (takers, penalty scorers) or that only the analyst writes. */
const SAFE_TEXTS = new Set(["corner_takers", "edge", "fk_takers", "fk_direct", "penalties", "long_throw", "against_notes"]);

/**
 * The set pieces the report may show. Once the analyst edits them they are theirs (as «Ricalcola dai dati» says) and
 * all stay; the computed ones keep only what comes from the tags or ESPN: no suggested jumpers, no tables of figures
 * read from the pre-analysis.
 */
export function safeSetPieces(doc: Pick<ReportDoc, "safe_only" | "set_pieces">, pieces: SetPieceDoc): SetPieceDoc {
  if (!safeOnly(doc) || doc.set_pieces) return pieces;
  const keep = (list: SetPieceDoc["for"]) => list.filter((it) => it.kind === "text" && SAFE_TEXTS.has(it.id));
  return { for: keep(pieces.for), against: keep(pieces.against) };
}
