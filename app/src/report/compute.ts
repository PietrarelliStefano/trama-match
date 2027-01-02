/**
 * Everything the team report computes from the linked matches (pure; the report worker runs it):
 * the zone maps (zones.ts), the shapes per stretch and phase (formations.ts), the mean shape figures
 * (ai/teamMetrics.ts) and the set plays read from the pre-analysis (ai/patterns.ts).
 */
import type { MatchSheet, TagEvent, TeamSide } from "../api/types";
import { isConfirmed } from "../analysis/tagging";
import { clipFeaturesOf, type RankingSource } from "../ai/patterns";
import type { PhaseRules } from "../ai/rules";
import { METRICS, phaseAverages, type Metric } from "../ai/teamMetrics";
import { anonymousSheet, matchShapes, type MatchShapes, type VideoMeta } from "./formations";
import type { SetPieceInput, SetPlay } from "./setPieces";
import { mergeZones, zones, type ZoneData, type ZoneInputAnalysis } from "./zones";

export interface LoadedMatch {
  /** The Trama Match project. */
  id: string;
  side: TeamSide;
  events: TagEvent[];
  analyses: (ZoneInputAnalysis & { secondHalf: number | null })[];
  videos: VideoMeta[];
  sheet: MatchSheet | null;
  /** The match's own rules (ruleProfiles.effectiveRules); none = the defaults. */
  rules?: Partial<PhaseRules>;
}

export interface MetricsSummary {
  values: Record<"in" | "out", Record<Metric, number | null>>;
  seconds: Record<"in" | "out", number>;
  matches: number;
}

export interface Computed {
  zones: ZoneData;
  /** The same maps from the confirmed tags only (R1 «Solo dati sicuri»); missing = no tags read. */
  zonesSafe?: ZoneData;
  shapes: Record<string, MatchShapes>;
  metrics: MetricsSummary | null;
  setPlays: SetPieceInput;
}

/** Sums of one match's shape figures: [value × seconds, seconds] per metric and phase. */
interface MetricSums {
  acc: Record<"in" | "out", number[][]>;
  seconds: Record<"in" | "out", number>;
}

/** What one match gives to the report: small, so that its pre-analysis can be let go before the next is loaded. */
export interface MatchPart {
  id: string;
  zones: ZoneData;
  zonesSafe?: ZoneData;
  shapes: MatchShapes | null;
  metrics: MetricSums | null;
  setPlays: SetPieceInput;
}

function metricSums(m: LoadedMatch): MetricSums | null {
  const acc = { in: METRICS.map(() => [0, 0]), out: METRICS.map(() => [0, 0]) };
  const seconds = { in: 0, out: 0 };
  let any = false;
  for (const a of m.analyses) {
    const r = phaseAverages(a.data, a.map, m.side, { secondHalf: a.secondHalf, ...(m.rules ? { rules: m.rules } : {}) });
    for (const ph of ["in", "out"] as const) {
      const f = r.match[ph];
      if (!f.seconds) continue;
      any = true;
      seconds[ph] += f.seconds;
      METRICS.forEach((k, j) => {
        const v = f.values[k];
        if (v == null) return;
        acc[ph][j][0] += v * f.seconds;
        acc[ph][j][1] += f.seconds;
      });
    }
  }
  return any ? { acc, seconds } : null;
}

/** Mean shape figures over the matches, weighted by the seconds measured in each. */
function mergeMetrics(list: (MetricSums | null)[]): MetricsSummary | null {
  const used = list.filter((x): x is MetricSums => !!x);
  if (!used.length) return null;
  const values = (ph: "in" | "out") => Object.fromEntries(METRICS.map((k, j) => {
    const sum = used.reduce((n, u) => n + u.acc[ph][j][0], 0);
    const sec = used.reduce((n, u) => n + u.acc[ph][j][1], 0);
    return [k, sec ? Math.round((10 * sum) / sec) / 10 : null];
  })) as Record<Metric, number | null>;
  return {
    values: { in: values("in"), out: values("out") },
    seconds: { in: used.reduce((n, u) => n + u.seconds.in, 0), out: used.reduce((n, u) => n + u.seconds.out, 0) },
    matches: used.length,
  };
}

export function metricsOver(matches: LoadedMatch[]): MetricsSummary | null {
  return mergeMetrics(matches.map(metricSums));
}

const SET_CODES = new Set(["corner", "punizione", "rimessa_laterale", "rigore"]);

export function setPlaysOf(matches: LoadedMatch[]): SetPieceInput {
  const plays: SetPlay[] = [];
  const tags: SetPieceInput["tags"] = [];
  for (const m of matches) {
    const confirmed = m.events.filter((e) => isConfirmed(e) && e.kind === "moment" && e.moment === "palla_inattiva" && SET_CODES.has(e.attack_phase));
    for (const e of confirmed) tags.push({ code: e.attack_phase, own: e.owner === m.side, players: e.players ?? [], labels: e.labels ?? {} });
    const sources: RankingSource[] = m.analyses.map((a) => {
      // The match's rules go with the source (read by patterns.ts where it takes them).
      const src = {
        id: a.videoId, matchId: m.id, data: a.data, map: a.map, team: m.side,
        tags: confirmed.filter((e) => e.video_id === a.videoId && e.attack_phase !== "rigore"),
        context: m.events.filter((e) => e.video_id === a.videoId),
        ...(m.rules ? { rules: m.rules } : {}),
      };
      return src;
    }).filter((s) => s.tags.length);
    if (!sources.length) continue;
    for (const clips of clipFeaturesOf(sources).values()) {
      for (const c of clips) {
        const sp = c.setPlay;
        if (!sp) continue;
        plays.push({ kind: sp.kind, own: c.own, side: sp.side, zone: sp.zone, attBox: sp.attBox, attEdge: sp.attEdge, defBox: sp.defBox, defEdge: sp.defEdge, marking: sp.marking });
      }
    }
  }
  return { plays, tags };
}

/** Everything the report needs from one match (the heavy part: reads the whole pre-analysis). */
export function matchPart(m: LoadedMatch): MatchPart {
  let shapes: MatchShapes | null = null;
  if (m.sheet) shapes = matchShapes({ ...m.sheet, side: m.side }, m.analyses, m.videos, m.rules);
  else if (m.analyses.length) {
    const anon = matchShapes(anonymousSheet(m.side), m.analyses, m.videos, m.rules);
    if (anon.analysed) shapes = { ...anon, anonymous: true };
  }
  const input = { events: m.events, side: m.side, analyses: m.analyses, ...(m.rules ? { rules: m.rules } : {}) };
  return {
    id: m.id,
    zones: zones([input]),
    zonesSafe: zones([input], true),
    shapes,
    metrics: metricSums(m),
    setPlays: setPlaysOf([m]),
  };
}

/** No episode, the same match counts: what a part without `zonesSafe` gives. */
const zonesOfNothing = (z: ZoneData): ZoneData => ({ ...zones([]), matches: z.matches, analysed: z.analysed });

/** The parts of the matches, in the report's order, into what the report shows. */
export function mergeParts(parts: MatchPart[]): Computed {
  const shapes: Record<string, MatchShapes> = {};
  for (const p of parts) if (p.shapes) shapes[p.id] = p.shapes;
  return {
    zones: mergeZones(parts.map((p) => p.zones)),
    zonesSafe: mergeZones(parts.map((p) => p.zonesSafe ?? zonesOfNothing(p.zones))),
    shapes,
    metrics: mergeMetrics(parts.map((p) => p.metrics)),
    setPlays: { plays: parts.flatMap((p) => p.setPlays.plays), tags: parts.flatMap((p) => p.setPlays.tags) },
  };
}

export function computeReport(matches: LoadedMatch[]): Computed {
  return mergeParts(matches.map(matchPart));
}
