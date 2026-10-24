/**
 * The opponent's matches analysed in MatchMind, summed up from the opponent's
 * point of view: time and count per phase and moment, outcomes, set pieces,
 * events, and heat maps in and out of possession (attacking to the right).
 */
import type { AnalysisData, AnalysisInfo, TagEvent, TeamSide } from "../api/types";
import type { Codebook, Momento } from "../analysis/codebook";
import { outcomeGroup } from "../analysis/derive";
import { readEvent, valueName } from "../analysis/perspective";
import { isConfirmed } from "../analysis/tagging";
import { heatGrid, PITCH_LENGTH, PITCH_WIDTH } from "../ai/ai";
import { phaseRanges } from "../ai/phases";

export interface ReportMatchInput {
  /** Confirmed and proposed items of the project (only confirmed ones count). */
  events: TagEvent[];
  /** The opponent's side in that project. */
  side: TeamSide;
  /** AI pre-analysis of each video of the project, when available. */
  analyses: { videoId: string; data: AnalysisData; map: AnalysisInfo["team_map"] }[];
}

export interface Count {
  name: string;
  count: number;
  seconds: number;
  /** Outcome name -> count (only items with an outcome). */
  outcomes: Record<string, number>;
}

export interface PhaseStats {
  seconds: number;
  count: number;
  moments: Count[];
}

export interface Aggregate {
  /** Matches with at least one confirmed tag. */
  matches: number;
  /** Seconds of tagged moments (all phases). */
  seconds: number;
  phases: Record<"FP" | "FNP" | "TP" | "TN", PhaseStats>;
  setPieces: { for: Count[]; against: Count[] };
  events: { for: Count[]; against: Count[] };
  heat: { FP: Float32Array; FNP: Float32Array; matches: number };
}

const PHASES = ["FP", "FNP", "TP", "TN"] as const;

function bump(list: Count[], name: string, seconds: number, outcomes: string[]) {
  let c = list.find((x) => x.name === name);
  if (!c) list.push((c = { name, count: 0, seconds: 0, outcomes: {} }));
  c.count += 1;
  c.seconds += seconds;
  for (const o of outcomes) c.outcomes[o] = (c.outcomes[o] ?? 0) + 1;
}

function outcomes(ev: TagEvent, team: TeamSide, book: Codebook): string[] {
  const groupId = ev.kind === "moment" ? outcomeGroup(ev) : book.byId.get(ev.code)?.groups.find((g) => g.endsWith("esito"));
  if (!groupId) return [];
  const group = book.groups.get(groupId);
  const raw = ev.labels[groupId];
  if (!group || raw == null) return [];
  return (Array.isArray(raw) ? raw : [raw]).map((v) => valueName(group, v, ev, team));
}

const byCount = (a: Count, b: Count) => b.count - a.count || b.seconds - a.seconds;

export function aggregate(inputs: ReportMatchInput[], book: Codebook): Aggregate {
  const empty = (): PhaseStats => ({ seconds: 0, count: 0, moments: [] });
  const out: Aggregate = {
    matches: 0,
    seconds: 0,
    phases: { FP: empty(), FNP: empty(), TP: empty(), TN: empty() },
    setPieces: { for: [], against: [] },
    events: { for: [], against: [] },
    heat: { FP: new Float32Array(PITCH_LENGTH * PITCH_WIDTH), FNP: new Float32Array(PITCH_LENGTH * PITCH_WIDTH), matches: 0 },
  };
  for (const input of inputs) {
    const team = input.side;
    const tags = input.events.filter((e) => isConfirmed(e) && !(e.kind === "moment" && e.end <= e.start));
    if (tags.length) out.matches += 1;
    for (const ev of tags) {
      const r = readEvent(ev, team, book);
      const len = ev.kind === "moment" ? ev.end - ev.start : 0;
      if (ev.kind === "moment") out.seconds += len;
      if (r.momento && (PHASES as readonly string[]).includes(r.momento)) {
        const p = out.phases[r.momento as (typeof PHASES)[number]];
        p.seconds += len;
        p.count += 1;
        bump(p.moments, r.name, len, outcomes(ev, team, book));
      } else if (r.momento === "PI") {
        bump(r.own ? out.setPieces.for : out.setPieces.against, r.name, len, outcomes(ev, team, book));
      } else if (ev.kind === "event") {
        bump(ev.owner === team ? out.events.for : out.events.against, r.name, 0, outcomes(ev, team, book));
      }
    }
    // Heat maps: the opponent's players, in its own tagged phases, attacking to the right.
    let withAi = false;
    for (const a of input.analyses) {
      for (const momento of ["FP", "FNP"] as const) {
        const ranges = phaseRanges(tags, a.videoId, team, book, { momento, rowKey: null }) ?? [];
        if (!ranges.length) continue;
        const grid = heatGrid(a.data, a.map, { side: team, attackRight: true, ranges });
        for (let i = 0; i < grid.length; i++) out.heat[momento][i] += grid[i];
        withAi = true;
      }
    }
    if (withAi) out.heat.matches += 1;
  }
  for (const p of PHASES) out.phases[p].moments.sort(byCount);
  for (const list of [out.setPieces.for, out.setPieces.against, out.events.for, out.events.against]) list.sort(byCount);
  return out;
}

/** "12 (58%)" style share of the possession phases' time. */
export function phaseShare(agg: Aggregate, phase: Momento): number {
  const total = PHASES.reduce((s, p) => s + agg.phases[p].seconds, 0);
  const p = (agg.phases as Record<string, PhaseStats>)[phase];
  return total && p ? p.seconds / total : 0;
}
