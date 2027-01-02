/**
 * The «Numeri» card of a montage (R1): the team's last matches as the report's «Risultati e numeri» page counts them
 * (`report/numbers.teamNumbers`, one calculation for paper and video). A snapshot kept inside the card, so the
 * video does not change when ESPN does. Pure functions.
 */
import type { ReportMatch } from "../api/types";
import { figure, teamNumbers, type TeamNumbers } from "../report/numbers";
import type { Side } from "./theme";

export interface NumbersForm {
  result: "V" | "N" | "P" | "";
  /** "2-1", the team's goals first. */
  score: string;
  opponent: string;
  away: boolean;
}

export interface NumbersRow {
  label: string;
  team: string;
  opponents: string;
  /** The team's share of the two figures, 0..1, for the bar. */
  share: number;
}

export interface NumbersCard {
  side: Side;
  team: string;
  /** The small heading: "Ultime 5 partite". */
  label: string;
  /** Under the team: competition and the last date. */
  span: string;
  form: NumbersForm[];
  /** Points, goals scored, goals conceded. */
  kpis: { label: string; value: string }[];
  rows: NumbersRow[];
  source: string;
}

/** The comparisons a video has room for, in this order (the report shows them all). */
export const CARD_ROWS = ["possesso", "tiri", "tiri_in_porta", "corner", "passaggi_pct"];
export const MAX_FORM = 5;

const heading = (n: number) => (n === 1 ? "Ultima partita" : `Ultime ${n} partite`);

function dateIt(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

/** The card from the figures of the report's page. */
export function numbersCardFrom(n: TeamNumbers, from: { side: Side; team: string; competition: string }): NumbersCard {
  const form = n.form.slice(-MAX_FORM);
  const last = n.form.at(-1)?.date;
  return {
    side: from.side,
    team: from.team,
    label: heading(n.form.length),
    span: [from.competition, last ? `fino al ${dateIt(last)}` : ""].filter(Boolean).join(" · "),
    form: form.map((f) => ({ result: f.result, score: `${f.goals_for}-${f.goals_against}`, opponent: f.opponent, away: f.venue === "trasferta" })),
    kpis: n.form.length
      ? [{ label: "Punti", value: String(n.points) }, { label: "Gol fatti", value: String(n.goalsFor) }, { label: "Gol subiti", value: String(n.goalsAgainst) }]
      : [],
    rows: CARD_ROWS.flatMap((key) => {
      const c = n.comparisons.find((x) => x.key === key);
      if (!c) return [];
      const sum = c.team + c.opponents;
      return [{ label: c.label.replace(/ %$/, ""), team: figure(c.team, c.decimals) + (c.label.endsWith("%") ? "%" : ""), opponents: figure(c.opponents, c.decimals) + (c.label.endsWith("%") ? "%" : ""), share: sum > 0 ? c.team / sum : 0.5 }];
    }),
    source: "Fonte: ESPN · medie a partita",
  };
}

/** The card from the matches ESPN gives (`GET /api/espn/team-form`). */
export const numbersCard = (matches: ReportMatch[], from: { side: Side; team: string; competition: string }) => numbersCardFrom(teamNumbers(matches), from);

/** The name it has in the timeline. */
export const numbersLabel = (c: NumbersCard) => ["Numeri", c.team].filter(Boolean).join(" · ");

/** Make an older or partial card safe to draw. */
export function normalizeNumbers(raw: unknown): NumbersCard {
  const c = (raw ?? {}) as Partial<NumbersCard>;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    side: c.side === "away" ? "away" : "home",
    team: text(c.team),
    label: text(c.label) || "Numeri",
    span: text(c.span),
    form: list<NumbersForm>(c.form).slice(-MAX_FORM).map((f) => ({
      result: f.result === "V" || f.result === "N" || f.result === "P" ? f.result : "", score: text(f.score), opponent: text(f.opponent), away: !!f.away,
    })),
    kpis: list<{ label: string; value: string }>(c.kpis).map((k) => ({ label: text(k.label), value: text(k.value) })),
    rows: list<NumbersRow>(c.rows).map((r) => ({
      label: text(r.label), team: text(r.team), opponents: text(r.opponents), share: Number.isFinite(r.share) ? Math.min(1, Math.max(0, r.share)) : 0.5,
    })),
    source: text(c.source),
  };
}
