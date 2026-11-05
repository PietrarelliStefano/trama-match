/**
 * From the report document and the aggregates to (1) the facts sent to Claude
 * and (2) the blocks of the preview / PDF.
 */
import type { EspnBox, OpenStats, ReportBlock, ReportDoc, ReportMatch } from "../api/types";
import { MOMENTO_INFO } from "../analysis/codebook";
import type { Aggregate, Count } from "./aggregate";
import { phaseShare } from "./aggregate";

const pct = (v: number) => `${Math.round(v * 100)}%`;
/** m:ss of a duration, rounded to the second before splitting (59.6 s is "1:00", never "0:60"). */
export const mins = (s: number) => {
  const total = Math.round(s);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const num = (v: number | null | undefined, digits = 0) => (v == null ? "–" : v.toFixed(digits).replace(".", ","));

export function dateIt(iso: string): string {
  const [y, m, d] = iso.split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

export function score(m: ReportMatch): string {
  return m.goals_for == null || m.goals_against == null ? "–" : `${m.goals_for}-${m.goals_against}`;
}

function mean(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/** A figure of a match for the team ("for") or its opponents ("against"): football-data first, then ESPN's box score. */
export function stat(m: ReportMatch, side: "for" | "against", key: keyof OpenStats & keyof EspnBox): number | null {
  const open = m[side]?.[key];
  if (open != null) return open;
  return (side === "for" ? m.box_for : m.box_against)?.[key] ?? null;
}

export interface Averages {
  goals_for: number | null;
  goals_against: number | null;
  shots: number | null;
  shots_against: number | null;
  on_target: number | null;
  corners: number | null;
  possession: number | null;
  xg: number | null;
  xga: number | null;
  ppda: number | null;
  points: number;
}

export function averages(matches: ReportMatch[]): Averages {
  return {
    goals_for: mean(matches.map((m) => m.goals_for)),
    goals_against: mean(matches.map((m) => m.goals_against)),
    shots: mean(matches.map((m) => stat(m, "for", "tiri"))),
    shots_against: mean(matches.map((m) => stat(m, "against", "tiri"))),
    on_target: mean(matches.map((m) => stat(m, "for", "tiri_in_porta"))),
    corners: mean(matches.map((m) => stat(m, "for", "corner"))),
    possession: mean(matches.map((m) => m.box_for?.possesso)),
    xg: mean(matches.map((m) => m.xg)),
    xga: mean(matches.map((m) => m.xga)),
    ppda: mean(matches.map((m) => m.ppda)),
    points: matches.reduce((s, m) => s + (m.result === "V" ? 3 : m.result === "N" ? 1 : 0), 0),
  };
}

/** ESPN team figures, averaged per match: [label, team, opponents, digits]. A share (x of y) is a percentage. */
const BOX_ROWS: [string, keyof EspnBox, (keyof EspnBox)?][] = [
  ["Possesso %", "possesso"],
  ["Passaggi", "passaggi"],
  ["Precisione passaggi %", "passaggi_riusciti", "passaggi"],
  ["Lanci lunghi", "lanci"],
  ["Cross", "cross"],
  ["Cross riusciti %", "cross_riusciti", "cross"],
  ["Contrasti", "contrasti"],
  ["Contrasti vinti %", "contrasti_vinti", "contrasti"],
  ["Intercetti", "intercetti"],
  ["Respinte", "respinte"],
  ["Falli", "falli"],
  ["Fuorigioco", "fuorigioco"],
  ["Parate", "parate"],
  ["Ammonizioni", "gialli"],
];

export interface BoxAverage {
  label: string;
  team: number | null;
  opponents: number | null;
  share: boolean;
}

export function boxAverages(matches: ReportMatch[]): BoxAverage[] {
  const value = (box: EspnBox | undefined, key: keyof EspnBox, of?: keyof EspnBox) => {
    const v = box?.[key];
    if (v == null) return null;
    if (!of) return v;
    const total = box?.[of];
    return total ? (100 * v) / total : null;
  };
  return BOX_ROWS.map(([label, key, of]) => ({
    label,
    team: mean(matches.map((m) => value(m.box_for, key, of))),
    opponents: mean(matches.map((m) => value(m.box_against, key, of))),
    share: !!of,
  })).filter((r) => r.team != null || r.opponents != null);
}

/** "4-3-3 (3), 4-2-3-1 (2)". */
export function formationsText(list: string[]): string {
  const counts = new Map<string, number>();
  for (const f of list) if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([f, n]) => (list.length > 1 ? `${f} (${n})` : f)).join(", ");
}

/** Players shown in the squad table (most minutes first). */
export const SQUAD_ROWS = 18;

function counts(list: Count[], withTime = false) {
  return list.map((c) => ({
    momento: c.name,
    volte: c.count,
    ...(withTime ? { minuti: Math.round(c.seconds / 6) / 10 } : {}),
    ...(Object.keys(c.outcomes).length ? { esiti: c.outcomes } : {}),
  }));
}

const round1 = (v: number | null) => (v == null ? null : Math.round(v * 10) / 10);
const pair = (m: ReportMatch, key: keyof OpenStats & keyof EspnBox) => {
  const a = stat(m, "for", key);
  const b = stat(m, "against", key);
  return a == null && b == null ? undefined : `${a ?? "?"}-${b ?? "?"}`;
};

/** What Claude receives: figures only, in Italian, with the coverage spelled out. */
export function facts(doc: ReportDoc, agg: Aggregate | null): Record<string, unknown> {
  const avg = averages(doc.matches);
  return {
    squadra: doc.team,
    campionato: doc.league || undefined,
    modulo_piu_usato: doc.formation || undefined,
    moduli: doc.formations?.length ? formationsText(doc.formations) : undefined,
    partite: doc.matches.map((m) => ({
      data: m.date,
      avversario: m.opponent,
      campo: m.venue,
      risultato: `${score(m)} ${m.result}`.trim(),
      modulo: m.formation || undefined,
      marcatori: m.scorers?.length ? m.scorers : undefined,
      possesso: m.box_for?.possesso ?? undefined,
      tiri: pair(m, "tiri"),
      tiri_in_porta: pair(m, "tiri_in_porta"),
      corner: pair(m, "corner"),
      xg: m.xg ?? undefined,
      xg_subiti: m.xga ?? undefined,
      ppda: m.ppda ?? undefined,
      analizzata_in_matchmind: !!m.project_id,
    })),
    medie_per_partita: avg,
    statistiche_espn_medie: boxAverages(doc.matches).map((r) => ({ voce: r.label, squadra: round1(r.team), avversari: round1(r.opponents) })),
    rosa_per_minuti: doc.players?.slice(0, SQUAD_ROWS).map((p) => ({
      nome: p.name, ruolo: p.role || undefined, titolare: p.starts, presenze: p.apps, minuti: p.minutes, gol: p.goals || undefined,
    })),
    analisi_video:
      agg && agg.matches
        ? {
            partite_analizzate: agg.matches,
            minuti_taggati: Math.round(agg.seconds / 60),
            fasi: Object.fromEntries(
              (["FP", "FNP", "TP", "TN"] as const).map((p) => [
                MOMENTO_INFO[p].long,
                { quota_del_tempo: pct(phaseShare(agg, p)), momenti: counts(agg.phases[p].moments, true) },
              ]),
            ),
            palle_inattive_a_favore: counts(agg.setPieces.for),
            palle_inattive_contro: counts(agg.setPieces.against),
            eventi_fatti: counts(agg.events.for),
            eventi_subiti: counts(agg.events.against),
          }
        : "nessuna partita analizzata in MatchMind: solo dati aperti",
    note_dell_analista: doc.notes || undefined,
  };
}

function outcomesText(c: Count): string {
  const parts = Object.entries(c.outcomes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`);
  return parts.join(", ") || "–";
}

function momentRows(list: Count[], withTime: boolean): string[][] {
  return list.map((c) => [c.name, String(c.count), withTime ? mins(c.seconds) : "", outcomesText(c)]);
}

export interface ReportImages {
  heatFP?: string;
  heatFNP?: string;
  /** Team logo as a data URL. */
  logo?: string;
}

const TOP_MOMENTS = 5;

/** ESPN team figures per match, as a short table: the team and its opponents, a column per figure ("323 (74%)"). */
const FIGURE_COLUMNS: [string, keyof EspnBox, (keyof EspnBox)?][] = [
  ["Passaggi (prec.)", "passaggi", "passaggi_riusciti"],
  ["Lanci (prec.)", "lanci", "lanci_riusciti"],
  ["Cross (prec.)", "cross", "cross_riusciti"],
  ["Contrasti (vinti)", "contrasti", "contrasti_vinti"],
  ["Interc.", "intercetti"],
  ["Resp.", "respinte"],
  ["Falli", "falli"],
  ["Fuorig.", "fuorigioco"],
  ["Parate", "parate"],
  ["Gialli", "gialli"],
];

function teamFigures(matches: ReportMatch[], name: string): ReportBlock | null {
  const columns = FIGURE_COLUMNS.filter(([, key]) => matches.some((m) => m.box_for?.[key] != null));
  if (!columns.length) return null;
  const cell = (side: "box_for" | "box_against", key: keyof EspnBox, of?: keyof EspnBox) => {
    const v = mean(matches.map((m) => m[side]?.[key]));
    if (v == null) return "–";
    const base = num(v, v >= 100 ? 0 : 1);
    if (!of) return base;
    const share = mean(matches.map((m) => { const x = m[side]; return x?.[key] ? (100 * (x[of] ?? 0)) / x[key]! : null; }));
    return share == null ? base : `${base} (${Math.round(share)}%)`;
  };
  const first = 0.14;
  return {
    type: "table",
    columns: ["Media ESPN", ...columns.map(([label]) => label)],
    widths: [first, ...columns.map(([, , of]) => (of ? 1.6 : 1)).map((w, _, all) => ((1 - first) * w) / all.reduce((a, b) => a + b, 0))],
    rows: [
      [name || "Squadra", ...columns.map(([, key, of]) => cell("box_for", key, of))],
      ["Avversari", ...columns.map(([, key, of]) => cell("box_against", key, of))],
    ],
  };
}
const pairText = (m: ReportMatch, key: keyof OpenStats & keyof EspnBox) => pair(m, key)?.replace(/\?/g, "–") ?? "–";

/**
 * The report in three pages: (1) results, numbers and synthesis, (2) the game
 * by phases from the video analysis, (3) squad, ESPN team figures, indications.
 */
export function blocks(doc: ReportDoc, agg: Aggregate | null, images: ReportImages, today: string): ReportBlock[] {
  const s = doc.summary;
  const avg = averages(doc.matches);
  const analysed = agg?.matches ?? 0;
  const n = doc.matches.length;
  const out: ReportBlock[] = [
    {
      type: "title",
      text: doc.team || "Squadra",
      subtitle: [n === 1 ? "Ultima partita" : `Ultime ${n} partite`, doc.league, doc.formation ? `modulo ${doc.formation}` : "", dateIt(today)]
        .filter(Boolean).join(" · "),
      ...(images.logo ? { logo: images.logo } : {}),
    },
  ];

  // Page 1: the matches, the averages, the synthesis.
  const xg = doc.matches.some((m) => m.xg != null);
  const poss = doc.matches.some((m) => m.box_for?.possesso != null);
  const columns = ["Data", "Avversario", "Ris.", "Modulo", ...(poss ? ["Poss."] : []), "Tiri", "In porta", "Angoli", ...(xg ? ["xG", "xGA", "PPDA"] : []), "Video"];
  const widths = [0.09, 0.23, 0.07, 0.09, ...(poss ? [0.07] : []), 0.08, 0.09, 0.08, ...(xg ? [0.06, 0.06, 0.07] : []), 0.07];
  const sum = widths.reduce((a, b) => a + b, 0);
  out.push({
    type: "table",
    columns,
    widths: widths.map((w) => w / sum),
    rows: doc.matches.map((m) => [
      dateIt(m.date).replace(/\/(\d\d)(\d\d)$/, "/$2"),
      `${m.opponent}${m.venue ? ` (${m.venue === "casa" ? "c" : "t"})` : ""}`,
      `${score(m)} ${m.result}`.trim(),
      m.formation || "–",
      ...(poss ? [m.box_for?.possesso != null ? `${Math.round(m.box_for.possesso)}%` : "–"] : []),
      pairText(m, "tiri"),
      pairText(m, "tiri_in_porta"),
      pairText(m, "corner"),
      ...(xg ? [num(m.xg, 2), num(m.xga, 2), num(m.ppda, 1)] : []),
      m.project_id ? "sì" : "–",
    ]),
  });
  if (doc.matches.some((m) => m.goals_for != null)) {
    out.push({
      type: "note",
      text:
        `Media: gol ${num(avg.goals_for, 1)} fatti, ${num(avg.goals_against, 1)} subiti · tiri ${num(avg.shots, 1)} (subiti ${num(avg.shots_against, 1)})` +
        (avg.possession != null ? ` · possesso ${Math.round(avg.possession)}%` : "") +
        (avg.xg != null ? ` · xG ${num(avg.xg, 2)}, xGA ${num(avg.xga, 2)}` : "") +
        (avg.ppda != null ? ` · PPDA ${num(avg.ppda, 1)}` : "") +
        ` · ${avg.points} punti su ${3 * n}. (c) casa, (t) trasferta; tiri, tiri in porta e angoli: fatti-subiti.`,
    });
  }
  const team = teamFigures(doc.matches, doc.team);
  if (team) out.push(team);
  const scorers = new Map<string, number>();
  for (const m of doc.matches) for (const p of m.scorers ?? []) scorers.set(p, (scorers.get(p) ?? 0) + 1);
  if (scorers.size) {
    out.push({ type: "note", text: `Marcatori: ${[...scorers].sort((a, b) => b[1] - a[1]).map(([p, k]) => (k > 1 ? `${p} ${k}` : p)).join(", ")}.` });
  }
  if (s) {
    out.push({ type: "heading", text: "Sintesi" }, { type: "paragraph", text: s.sintesi });
    if (s.punti_forza.length) out.push({ type: "heading", text: "Punti di forza" }, { type: "bullets", items: s.punti_forza });
    if (s.punti_deboli.length) out.push({ type: "heading", text: "Punti deboli" }, { type: "bullets", items: s.punti_deboli });
  }

  // Page 2: the game by phases (tags of the analyst, heat maps of the AI pre-analysis).
  const phaseRows = (p: "FP" | "FNP" | "TP" | "TN") => (agg ? momentRows(agg.phases[p].moments.slice(0, TOP_MOMENTS), true) : []);
  const share = (p: "FP" | "FNP" | "TP" | "TN") => (agg && analysed ? ` (${pct(phaseShare(agg, p))} del tempo taggato)` : "");
  const phase = (title: string, text: string | undefined, rows: string[][]) => {
    if (!text && !rows.length) return;
    out.push({ type: "heading", text: title });
    if (text) out.push({ type: "paragraph", text });
    if (rows.length) out.push({ type: "table", columns: ["Momento", "Volte", "Tempo", "Esiti"], widths: [0.3, 0.1, 0.1, 0.5], rows });
  };
  if (analysed || s) {
    out.push({ type: "pagebreak" });
    phase(`Fase di possesso${share("FP")}`, s?.fase_possesso, phaseRows("FP"));
    phase(`Fase di non possesso${share("FNP")}`, s?.fase_non_possesso, phaseRows("FNP"));
    const heat = [
      images.heatFP && { src: images.heatFP, caption: "Heat map in possesso (attacco verso destra)" },
      images.heatFNP && { src: images.heatFNP, caption: "Heat map in non possesso (attacco verso destra)" },
    ].filter((x): x is { src: string; caption: string } => !!x);
    if (heat.length) out.push({ type: "images", items: heat });
    phase("Transizioni", s?.transizioni, [...phaseRows("TP"), ...phaseRows("TN")]);
    const setPieces = !!agg && (agg.setPieces.for.length > 0 || agg.setPieces.against.length > 0);
    if (s?.palle_inattive || setPieces) out.push({ type: "heading", text: "Palle inattive" });
    if (s?.palle_inattive) out.push({ type: "paragraph", text: s.palle_inattive });
    if (agg && setPieces) {
      out.push({
        type: "table",
        columns: ["Palla inattiva", "Volte", "Esiti"],
        widths: [0.35, 0.1, 0.55],
        rows: [...agg.setPieces.for, ...agg.setPieces.against].slice(0, 2 * TOP_MOMENTS).map((c) => [c.name, String(c.count), outcomesText(c)]),
      });
    }
  }

  // Page 3: the squad, the team figures, the indications.
  const players = doc.players ?? [];
  const events = agg ? [...agg.events.for, ...agg.events.against] : [];
  const third = players.length || events.length || s?.indicazioni.length || doc.notes;
  if (third) out.push({ type: "pagebreak" });
  if (players.length) {
    out.push({ type: "heading", text: `Rosa${doc.formations?.length ? ` · moduli: ${formationsText(doc.formations)}` : ""}` });
    out.push({
      type: "table",
      columns: ["N.", "Giocatore", "Ruolo", "Titolare", "Presenze", "Minuti", "Gol"],
      widths: [0.07, 0.37, 0.1, 0.12, 0.12, 0.12, 0.1],
      rows: players.slice(0, SQUAD_ROWS).map((p) => [
        p.number == null ? "" : String(p.number), p.name, p.role || "–", String(p.starts), String(p.apps), String(p.minutes), p.goals ? String(p.goals) : "",
      ]),
    });
  }
  if (events.length) {
    out.push({ type: "heading", text: "Eventi taggati" }, {
      type: "table",
      columns: ["Evento", "Volte", "Esiti"],
      widths: [0.35, 0.1, 0.55],
      rows: events.slice(0, 2 * TOP_MOMENTS).map((c) => [c.name, String(c.count), outcomesText(c)]),
    });
  }
  if (s?.indicazioni.length) out.push({ type: "heading", text: "Indicazioni per la partita" }, { type: "bullets", items: s.indicazioni });
  if (doc.notes) out.push({ type: "heading", text: "Note dell'analista" }, { type: "paragraph", text: doc.notes });
  const coverage = analysed
    ? `Dati video: ${analysed} partit${analysed === 1 ? "a analizzata" : "e analizzate"} in MatchMind su ${n}${agg?.heat.matches ? `, heat map da ${agg.heat.matches} con pre-analisi AI` : ""}.`
    : "Nessuna partita analizzata in MatchMind: report sui soli dati partita.";
  out.push({
    type: "note",
    text: `${coverage} Fonti: ${[...doc.sources, analysed ? "tag dell'analista" : ""].filter(Boolean).join(", ") || "–"}.${s?._model ? " Testi di sintesi scritti con Claude (Anthropic) dai dati del report." : ""}`,
  });
  return out;
}
