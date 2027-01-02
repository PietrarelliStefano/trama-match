/**
 * «Risultati e numeri» (R1): what the report and the video's «Numeri» card say about the last matches, only from
 * ESPN (results, box score, goals of the match sheet). Pure: the same figures on paper and in the video.
 */
import type { EspnBox, MatchSheet, ReportMatch } from "../api/types";

export interface Comparison {
  key: string;
  label: string;
  /** Average per match of the team and of its opponents (percentages for the `%` rows). */
  team: number;
  opponents: number;
  /** Decimals to show. */
  decimals: number;
  /** Matches the average is over. */
  matches: number;
}

export interface FormEntry {
  date: string;
  opponent: string;
  venue: ReportMatch["venue"];
  result: ReportMatch["result"];
  goals_for: number;
  goals_against: number;
}

export interface GoalHow {
  how: string;
  label: string;
  count: number;
}

export interface TeamNumbers {
  /** Played matches with a score, oldest first. */
  form: FormEntry[];
  points: number;
  goalsFor: number;
  goalsAgainst: number;
  comparisons: Comparison[];
  /** Goals scored and conceded in 1–15', 16–30'… 76–90' (stoppage time in the band of its half). */
  bands: { label: string; scored: number; conceded: number }[];
  /** Matches whose goals are all in the sheet: the bands and `how` are over these. */
  bandMatches: number;
  /** How the team's goals were scored (only the kinds ESPN says; the rest under «azione»). */
  how: GoalHow[];
  scorers: { name: string; goals: number }[];
}

const AVERAGES: { key: keyof EspnBox; label: string; decimals: number }[] = [
  { key: "possesso", label: "Possesso %", decimals: 0 },
  { key: "tiri", label: "Tiri", decimals: 1 },
  { key: "tiri_in_porta", label: "Tiri in porta", decimals: 1 },
  { key: "corner", label: "Corner", decimals: 1 },
  { key: "cross", label: "Cross", decimals: 1 },
];
const RATIOS: { key: string; label: string; made: keyof EspnBox; total: keyof EspnBox }[] = [
  { key: "passaggi_pct", label: "Passaggi riusciti %", made: "passaggi_riusciti", total: "passaggi" },
];
const LATE: { key: keyof EspnBox; label: string; decimals: number }[] = [
  { key: "lanci", label: "Lanci", decimals: 1 },
  { key: "falli", label: "Falli", decimals: 1 },
  { key: "gialli", label: "Ammonizioni", decimals: 1 },
];

export const BAND_LABELS = ["1–15'", "16–30'", "31–45'", "46–60'", "61–75'", "76–90'"];
const HOW_LABELS: Record<string, string> = { azione: "Su azione", testa: "Di testa", punizione: "Su punizione", rigore: "Su rigore", autogol: "Autogol a favore" };

const played = (m: ReportMatch) => typeof m.goals_for === "number" && typeof m.goals_against === "number";

/** "45'+6'" → [45, true], "63'" → [63, false]. */
export function minuteOf(text: string): number | null {
  const m = /^(\d+)/.exec(text.trim());
  return m ? Number(m[1]) : null;
}

/** 0..5: the 15-minute band of a goal; stoppage time stays in its half's last band. */
export function bandOf(minute: number): number {
  if (minute <= 0) return 0;
  return Math.min(5, Math.floor((Math.min(minute, 90) - 1) / 15));
}

/** The goals of a match as ESPN gave them (the analyst edits line-ups, never goals). */
const goalsSheet = (m: ReportMatch): MatchSheet | null => {
  const s = m.sheet_auto ?? m.sheet ?? null;
  return s && !s.source ? s : null;
};

function howOf(g: MatchSheet["goals"][number]): string {
  if (g.own) return "autogol";
  if (g.penalty) return "rigore";
  return g.how && HOW_LABELS[g.how] ? g.how : "azione";
}

function average(values: (number | undefined)[]): [number, number] {
  const ok = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return [ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : 0, ok.length];
}

export function teamNumbers(matches: ReportMatch[]): TeamNumbers {
  const list = matches.filter(played).slice().sort((a, b) => a.date.localeCompare(b.date));
  const form = list.map((m) => ({
    date: m.date, opponent: m.opponent, venue: m.venue, result: m.result,
    goals_for: m.goals_for as number, goals_against: m.goals_against as number,
  }));
  const points = form.reduce((p, m) => p + (m.goals_for > m.goals_against ? 3 : m.goals_for === m.goals_against ? 1 : 0), 0);
  const goalsFor = form.reduce((p, m) => p + m.goals_for, 0);
  const goalsAgainst = form.reduce((p, m) => p + m.goals_against, 0);

  const comparisons: Comparison[] = [];
  if (list.length) {
    comparisons.push({ key: "gol", label: "Gol", team: goalsFor / list.length, opponents: goalsAgainst / list.length, decimals: 1, matches: list.length });
  }
  const withBox = list.filter((m) => m.box_for && Object.keys(m.box_for).length && m.box_against && Object.keys(m.box_against).length);
  const push = (key: string, label: string, decimals: number, team: [number, number], opp: [number, number]) => {
    if (team[1] && opp[1]) comparisons.push({ key, label, team: team[0], opponents: opp[0], decimals, matches: Math.min(team[1], opp[1]) });
  };
  for (const a of AVERAGES) push(a.key, a.label, a.decimals, average(withBox.map((m) => m.box_for?.[a.key])), average(withBox.map((m) => m.box_against?.[a.key])));
  for (const r of RATIOS) {
    const ratio = (side: "box_for" | "box_against"): [number, number] => {
      const rows = withBox.filter((m) => typeof m[side]?.[r.made] === "number" && (m[side]?.[r.total] ?? 0) > 0);
      const made = rows.reduce((p, m) => p + (m[side]?.[r.made] ?? 0), 0);
      const total = rows.reduce((p, m) => p + (m[side]?.[r.total] ?? 0), 0);
      return [total ? (100 * made) / total : 0, rows.length];
    };
    push(r.key, r.label, 0, ratio("box_for"), ratio("box_against"));
  }
  for (const a of LATE) push(a.key, a.label, 1, average(withBox.map((m) => m.box_for?.[a.key])), average(withBox.map((m) => m.box_against?.[a.key])));

  // Bands and kinds only over matches whose sheet has every goal of the score: otherwise they would not add up.
  const bands = BAND_LABELS.map((label) => ({ label, scored: 0, conceded: 0 }));
  const how = new Map<string, number>();
  const scorers = new Map<string, number>();
  let bandMatches = 0;
  for (const m of list) {
    const sheet = goalsSheet(m);
    if (!sheet) continue;
    const mine = sheet.goals.filter((g) => g.side === sheet.side);
    const theirs = sheet.goals.filter((g) => g.side && g.side !== sheet.side);
    if (mine.length !== m.goals_for || theirs.length !== m.goals_against) continue;
    const minutes = [...mine, ...theirs].map((g) => minuteOf(g.minute));
    if (minutes.some((x) => x === null)) continue;
    bandMatches += 1;
    for (const g of mine) {
      bands[bandOf(minuteOf(g.minute) as number)].scored += 1;
      const h = howOf(g);
      how.set(h, (how.get(h) ?? 0) + 1);
      if (!g.own) scorers.set(g.player, (scorers.get(g.player) ?? 0) + 1);
    }
    for (const g of theirs) bands[bandOf(minuteOf(g.minute) as number)].conceded += 1;
  }
  return {
    form, points, goalsFor, goalsAgainst, comparisons, bands, bandMatches,
    how: Object.keys(HOW_LABELS).filter((k) => how.get(k)).map((k) => ({ how: k, label: HOW_LABELS[k], count: how.get(k) as number })),
    scorers: [...scorers.entries()].map(([name, goals]) => ({ name, goals })).sort((a, b) => b.goals - a.goals || a.name.localeCompare(b.name)),
  };
}

/** "13,6" (Italian decimal comma). */
export function figure(value: number, decimals: number): string {
  return value.toFixed(decimals).replace(".", ",");
}

/** True when there is something to print: at least one played match. */
export const hasNumbers = (n: TeamNumbers) => n.form.length > 0;

/** The same figures, as plain facts for the written comments. */
export function numbersFacts(n: TeamNumbers): Record<string, unknown> {
  return {
    forma_dalla_piu_vecchia: n.form.map((f) => `${f.result} ${f.goals_for}-${f.goals_against} ${f.venue === "trasferta" ? "in casa di" : "contro"} ${f.opponent}`),
    punti: n.points,
    gol_fatti: n.goalsFor,
    gol_subiti: n.goalsAgainst,
    medie_a_partita: n.comparisons.map((c) => ({ voce: c.label, squadra: figure(c.team, c.decimals), avversari: figure(c.opponents, c.decimals), partite: c.matches })),
    gol_per_quarto_d_ora: n.bandMatches ? { partite: n.bandMatches, fasce: n.bands } : undefined,
    come_nascono_i_gol: n.how.length ? n.how.map((h) => `${h.label}: ${h.count}`) : undefined,
    marcatori: n.scorers.length ? n.scorers.map((s) => `${s.name} ${s.goals}`) : undefined,
  };
}
