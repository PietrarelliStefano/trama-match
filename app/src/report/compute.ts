/**
 * Everything the team report computes from the linked matches (pure; the report worker runs it):
 * the zone maps (zones.ts), the shapes per stretch and phase (formations.ts), the mean shape figures
 * (ai/teamMetrics.ts) and the set plays read from the pre-analysis (ai/patterns.ts).
 */
import type { MatchSheet, TagEvent, TeamSide } from "../api/types";
import { isConfirmed } from "../analysis/tagging";
import { clipFeaturesOf, type RankingSource } from "../ai/patterns";
import { METRICS, phaseAverages, type Metric } from "../ai/teamMetrics";
import { anonymousSheet, matchShapes, type MatchShapes, type VideoMeta } from "./formations";
import type { SetPieceInput, SetPlay } from "./setPieces";
import { zones, type ZoneData, type ZoneInputAnalysis } from "./zones";

export interface LoadedMatch {
  /** The MatchMind project. */
  id: string;
  side: TeamSide;
  events: TagEvent[];
  analyses: (ZoneInputAnalysis & { secondHalf: number | null })[];
  videos: VideoMeta[];
  sheet: MatchSheet | null;
}

export interface MetricsSummary {
  values: Record<"in" | "out", Record<Metric, number | null>>;
  seconds: Record<"in" | "out", number>;
  matches: number;
}

export interface Computed {
  zones: ZoneData;
  shapes: Record<string, MatchShapes>;
  metrics: MetricsSummary | null;
  setPlays: SetPieceInput;
}

/** Mean shape figures over the matches, weighted by the seconds measured in each. */
export function metricsOver(matches: LoadedMatch[]): MetricsSummary | null {
  const acc = { in: METRICS.map(() => [0, 0]), out: METRICS.map(() => [0, 0]) };
  const seconds = { in: 0, out: 0 };
  let used = 0;
  for (const m of matches) {
    let any = false;
    for (const a of m.analyses) {
      const r = phaseAverages(a.data, a.map, m.side, { secondHalf: a.secondHalf });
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
    if (any) used += 1;
  }
  if (!used) return null;
  const values = (ph: "in" | "out") => Object.fromEntries(METRICS.map((k, j) => [k, acc[ph][j][1] ? Math.round((10 * acc[ph][j][0]) / acc[ph][j][1]) / 10 : null])) as Record<Metric, number | null>;
  return { values: { in: values("in"), out: values("out") }, seconds, matches: used };
}

const SET_CODES = new Set(["corner", "punizione", "rimessa_laterale", "rigore"]);

export function setPlaysOf(matches: LoadedMatch[]): SetPieceInput {
  const plays: SetPlay[] = [];
  const tags: SetPieceInput["tags"] = [];
  for (const m of matches) {
    const confirmed = m.events.filter((e) => isConfirmed(e) && e.kind === "moment" && e.moment === "palla_inattiva" && SET_CODES.has(e.attack_phase));
    for (const e of confirmed) tags.push({ code: e.attack_phase, own: e.owner === m.side, players: e.players ?? [], labels: e.labels ?? {} });
    const sources: RankingSource[] = m.analyses.map((a) => ({
      id: a.videoId, matchId: m.id, data: a.data, map: a.map, team: m.side,
      tags: confirmed.filter((e) => e.video_id === a.videoId && e.attack_phase !== "rigore"),
      context: m.events.filter((e) => e.video_id === a.videoId),
    })).filter((s) => s.tags.length);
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

export function computeReport(matches: LoadedMatch[]): Computed {
  const shapes: Record<string, MatchShapes> = {};
  for (const m of matches) {
    if (m.sheet) shapes[m.id] = matchShapes({ ...m.sheet, side: m.side }, m.analyses, m.videos);
    else if (m.analyses.length) {
      const anon = matchShapes(anonymousSheet(m.side), m.analyses, m.videos);
      if (anon.analysed) shapes[m.id] = { ...anon, anonymous: true };
    }
  }
  return {
    zones: zones(matches.map((m) => ({ events: m.events, side: m.side, analyses: m.analyses }))),
    shapes,
    metrics: metricsOver(matches),
    setPlays: setPlaysOf(matches),
  };
}
