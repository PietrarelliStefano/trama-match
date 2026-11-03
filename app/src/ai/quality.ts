/**
 * How good the AI proposals turned out, judged by the analyst's own decisions:
 * accepted as proposed, accepted with other times, accepted as something
 * else, rejected — and what the analyst tagged where the AI proposed nothing.
 */
import type { AiOriginal, TagEvent, TeamSide } from "../api/types";
import type { Codebook } from "../analysis/codebook";
import { readEvent } from "../analysis/perspective";

/** Start and end within this many seconds of the proposal: accepted as it was. */
export const SAME_TIME_S = 2;

export type Verdict = "giusta" | "tempi" | "corretta" | "scartata" | "attesa";

export interface QualityRow {
  /** Proposal type in the analysed team's words ("Contropiede", "Tiro subito"…). */
  name: string;
  color: string;
  giusta: number;
  tempi: number;
  corretta: number;
  scartata: number;
  attesa: number;
  /** Tagged by the analyst, of this type, where the AI proposed nothing. */
  mancata: number;
}

export interface Quality {
  rows: QualityRow[];
  total: QualityRow;
}

const sameType = (a: Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code">, b: typeof a) =>
  a.kind === b.kind && a.moment === b.moment && a.owner === b.owner && a.attack_phase === b.attack_phase &&
  a.defense_phase === b.defense_phase && a.code === b.code;

const original = (e: TagEvent): AiOriginal =>
  e.ai_original ?? { kind: e.kind, moment: e.moment, owner: e.owner, attack_phase: e.attack_phase, defense_phase: e.defense_phase, code: e.code, start: e.start, end: e.end };

export function verdict(e: TagEvent): Verdict {
  if (e.status === "proposed") return "attesa";
  if (e.status === "rejected") return "scartata";
  const o = original(e);
  if (!sameType(e, o)) return "corretta";
  return Math.abs(e.start - o.start) <= SAME_TIME_S && Math.abs(e.end - o.end) <= SAME_TIME_S ? "giusta" : "tempi";
}

/** Share of the decided proposals that were right (with or without other times); null when none was decided. */
export function precision(r: Pick<QualityRow, "giusta" | "tempi" | "corretta" | "scartata">): number | null {
  const decided = r.giusta + r.tempi + r.corretta + r.scartata;
  return decided ? (r.giusta + r.tempi) / decided : null;
}

const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** Quality per proposal type, over the videos where the AI made proposals. */
export function quality(events: TagEvent[], team: TeamSide, book: Codebook): Quality {
  const ai = events.filter((e) => e.origin === "ai");
  const videos = new Set(ai.map((e) => e.video_id));
  const rows = new Map<string, QualityRow>();
  const row = (e: Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code">) => {
    const typed = { ...(e as TagEvent), id: "", video_id: "", start: 0, end: 0, at: null, labels: {}, players: [], note: "", origin: "ai", status: "confirmed" } as TagEvent;
    const reading = readEvent(typed, team, book);
    let r = rows.get(reading.name);
    if (!r) rows.set(reading.name, (r = { name: reading.name, color: reading.color, giusta: 0, tempi: 0, corretta: 0, scartata: 0, attesa: 0, mancata: 0 }));
    return r;
  };
  for (const e of ai) row(original(e))[verdict(e)]++;
  // What the analyst tagged by hand, of a type the AI proposes, with no proposal over it.
  const proposedTypes = new Set(ai.map((e) => row(original(e)).name));
  for (const m of events) {
    if (m.origin !== "manual" || m.status !== "confirmed" || !videos.has(m.video_id) || m.end <= m.start) continue;
    const r = row(m);
    if (!proposedTypes.has(r.name)) {
      rows.delete(r.name);
      continue;
    }
    const covered = ai.some((a) => a.video_id === m.video_id && overlap(a, m) > 0.5 * (m.end - m.start));
    if (!covered) r.mancata++;
  }
  const list = [...rows.values()].sort((a, b) => total(b) - total(a));
  const sum: QualityRow = { name: "Totale", color: "", giusta: 0, tempi: 0, corretta: 0, scartata: 0, attesa: 0, mancata: 0 };
  for (const r of list) for (const k of ["giusta", "tempi", "corretta", "scartata", "attesa", "mancata"] as const) sum[k] += r[k];
  return { rows: list, total: sum };
}

const total = (r: QualityRow) => r.giusta + r.tempi + r.corretta + r.scartata + r.attesa + r.mancata;
