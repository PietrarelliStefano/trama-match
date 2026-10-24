/**
 * From the report document and the aggregates to (1) the facts sent to Claude
 * and (2) the blocks of the preview / PDF.
 */
import type { ReportBlock, ReportDoc, ReportMatch } from "../api/types";
import { MOMENTO_INFO } from "../analysis/codebook";
import type { Aggregate, Count } from "./aggregate";
import { phaseShare } from "./aggregate";

const pct = (v: number) => `${Math.round(v * 100)}%`;
const mins = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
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

export interface Averages {
  goals_for: number | null;
  goals_against: number | null;
  shots: number | null;
  shots_against: number | null;
  on_target: number | null;
  corners: number | null;
  xg: number | null;
  xga: number | null;
  ppda: number | null;
  points: number;
}

export function averages(matches: ReportMatch[]): Averages {
  return {
    goals_for: mean(matches.map((m) => m.goals_for)),
    goals_against: mean(matches.map((m) => m.goals_against)),
    shots: mean(matches.map((m) => m.for?.tiri)),
    shots_against: mean(matches.map((m) => m.against?.tiri)),
    on_target: mean(matches.map((m) => m.for?.tiri_in_porta)),
    corners: mean(matches.map((m) => m.for?.corner)),
    xg: mean(matches.map((m) => m.xg)),
    xga: mean(matches.map((m) => m.xga)),
    ppda: mean(matches.map((m) => m.ppda)),
    points: matches.reduce((s, m) => s + (m.result === "V" ? 3 : m.result === "N" ? 1 : 0), 0),
  };
}

function counts(list: Count[], withTime = false) {
  return list.map((c) => ({
    momento: c.name,
    volte: c.count,
    ...(withTime ? { minuti: Math.round(c.seconds / 6) / 10 } : {}),
    ...(Object.keys(c.outcomes).length ? { esiti: c.outcomes } : {}),
  }));
}

/** What Claude receives: figures only, in Italian, with the coverage spelled out. */
export function facts(doc: ReportDoc, agg: Aggregate | null): Record<string, unknown> {
  const avg = averages(doc.matches);
  return {
    squadra: doc.team,
    campionato: doc.league,
    partite: doc.matches.map((m) => ({
      data: m.date,
      avversario: m.opponent,
      campo: m.venue,
      risultato: `${score(m)} ${m.result}`.trim(),
      tiri: m.for && m.against ? `${m.for.tiri ?? "?"}-${m.against.tiri ?? "?"}` : undefined,
      tiri_in_porta: m.for && m.against ? `${m.for.tiri_in_porta ?? "?"}-${m.against.tiri_in_porta ?? "?"}` : undefined,
      corner: m.for && m.against ? `${m.for.corner ?? "?"}-${m.against.corner ?? "?"}` : undefined,
      xg: m.xg ?? undefined,
      xg_subiti: m.xga ?? undefined,
      ppda: m.ppda ?? undefined,
      analizzata_in_matchmind: !!m.project_id,
    })),
    medie_per_partita: avg,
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
}

export function blocks(doc: ReportDoc, agg: Aggregate | null, images: ReportImages, today: string): ReportBlock[] {
  const s = doc.summary;
  const avg = averages(doc.matches);
  const analysed = agg?.matches ?? 0;
  const out: ReportBlock[] = [
    {
      type: "title",
      text: doc.team || "Avversario",
      subtitle: `Report avversario · ${doc.matches.length === 1 ? "ultima partita" : `ultime ${doc.matches.length} partite`}${doc.league ? ` · ${doc.league}` : ""} · ${dateIt(today)}`,
    },
    {
      type: "table",
      columns: ["Data", "Avversario", "Campo", "Ris.", "Tiri", "In porta", "Angoli", "xG", "xGA", "PPDA", "Video"],
      widths: [0.12, 0.19, 0.1, 0.08, 0.07, 0.08, 0.08, 0.06, 0.06, 0.08, 0.08],
      rows: doc.matches.map((m) => [
        dateIt(m.date),
        m.opponent,
        m.venue,
        `${score(m)} ${m.result}`.trim(),
        m.for && m.against ? `${m.for.tiri ?? "–"}-${m.against.tiri ?? "–"}` : "–",
        m.for && m.against ? `${m.for.tiri_in_porta ?? "–"}-${m.against.tiri_in_porta ?? "–"}` : "–",
        m.for && m.against ? `${m.for.corner ?? "–"}-${m.against.corner ?? "–"}` : "–",
        num(m.xg, 2),
        num(m.xga, 2),
        num(m.ppda, 1),
        m.project_id ? "sì" : "–",
      ]),
    },
  ];
  if (doc.matches.some((m) => m.goals_for != null)) {
    out.push({
      type: "note",
      text:
        `Media: gol ${num(avg.goals_for, 1)} fatti, ${num(avg.goals_against, 1)} subiti · tiri ${num(avg.shots, 1)} (subiti ${num(avg.shots_against, 1)})` +
        (avg.xg != null ? ` · xG ${num(avg.xg, 2)}, xGA ${num(avg.xga, 2)}` : "") +
        (avg.ppda != null ? ` · PPDA ${num(avg.ppda, 1)}` : "") +
        ` · ${avg.points} punti. Tiri, tiri in porta e angoli: fatti-subiti.`,
    });
  }
  if (s) {
    out.push({ type: "heading", text: "Sintesi" }, { type: "paragraph", text: s.sintesi });
    const cols: ReportBlock[] = [];
    if (s.punti_forza.length) cols.push({ type: "heading", text: "Punti di forza" }, { type: "bullets", items: s.punti_forza });
    if (s.punti_deboli.length) cols.push({ type: "heading", text: "Punti deboli" }, { type: "bullets", items: s.punti_deboli });
    out.push(...cols);
  }

  const phase = (title: string, text: string | undefined, rows: string[][], img?: string, caption?: string) => {
    if (!text && !rows.length && !img) return;
    out.push({ type: "heading", text: title });
    if (text) out.push({ type: "paragraph", text });
    if (rows.length) out.push({ type: "table", columns: ["Momento", "Volte", "Tempo", "Esiti"], widths: [0.3, 0.1, 0.1, 0.5], rows });
    if (img) out.push({ type: "image", src: img, caption, width: 0.75 });
  };
  if (analysed || s) {
    out.push({ type: "pagebreak" });
    const share = (p: "FP" | "FNP" | "TP" | "TN") => (agg ? ` (${pct(phaseShare(agg, p))} del tempo taggato)` : "");
    phase(`Fase di possesso${share("FP")}`, s?.fase_possesso, agg ? momentRows(agg.phases.FP.moments, true) : [], images.heatFP,
      "Heat map in fase di possesso, attacco verso destra");
    phase(`Fase di non possesso${share("FNP")}`, s?.fase_non_possesso, agg ? momentRows(agg.phases.FNP.moments, true) : [], images.heatFNP,
      "Heat map in fase di non possesso, attacco verso destra");
    phase("Transizioni", s?.transizioni, agg ? [...momentRows(agg.phases.TP.moments, true), ...momentRows(agg.phases.TN.moments, true)] : []);
    const setPieces = !!agg && (agg.setPieces.for.length > 0 || agg.setPieces.against.length > 0);
    if (s?.palle_inattive || setPieces) out.push({ type: "heading", text: "Palle inattive" });
    if (s?.palle_inattive) out.push({ type: "paragraph", text: s.palle_inattive });
    if (agg && setPieces) {
      out.push({
        type: "table",
        columns: ["Palla inattiva", "Volte", "Esiti"],
        widths: [0.35, 0.1, 0.55],
        rows: [...agg.setPieces.for, ...agg.setPieces.against].map((c) => [c.name, String(c.count), outcomesText(c)]),
      });
    }
    if (agg && (agg.events.for.length || agg.events.against.length)) {
      out.push({ type: "heading", text: "Eventi" }, {
        type: "table",
        columns: ["Evento", "Volte", "Esiti"],
        widths: [0.35, 0.1, 0.55],
        rows: [...agg.events.for, ...agg.events.against].map((c) => [c.name, String(c.count), outcomesText(c)]),
      });
    }
  }
  if (s?.indicazioni.length) out.push({ type: "heading", text: "Indicazioni per la partita" }, { type: "bullets", items: s.indicazioni });
  if (doc.notes) out.push({ type: "heading", text: "Note dell'analista" }, { type: "paragraph", text: doc.notes });
  const coverage = analysed
    ? `Dati video: ${analysed} partit${analysed === 1 ? "a analizzata" : "e analizzate"} in MatchMind su ${doc.matches.length}${agg?.heat.matches ? `, heat map da ${agg.heat.matches} con pre-analisi AI` : ""}.`
    : "Nessuna partita analizzata in MatchMind: report sui soli dati aperti.";
  out.push({
    type: "note",
    text: `${coverage} Fonti: ${[...doc.sources, analysed ? "tag dell'analista" : ""].filter(Boolean).join(", ") || "–"}.${s?._model ? " Testi di sintesi scritti con Claude (Anthropic) dai dati del report." : ""}`,
  });
  return out;
}
