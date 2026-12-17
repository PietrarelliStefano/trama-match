/** Work status of a match for its card in the list: short chips, each with a full sentence as tooltip. */
import type { ProjectWork } from "../api/types";

export interface WorkChip {
  key: "start" | "tags" | "proposals" | "analysis" | "sequences" | "exports" | "reports";
  label: string;
  /** Full sentence for the tooltip. */
  title: string;
  tone: "" | "ok" | "warn" | "danger" | "run";
}

/** Italian thousands, written by hand (the same everywhere): 1284, 12.840. */
export function thousands(n: number): string {
  const digits = String(Math.round(n));
  return digits.length < 5 ? digits : digits.replace(/\B(?=(\d{3})+$)/g, ".");
}

const count = (n: number, one: string, many: string) => `${thousands(n)} ${n === 1 ? one : many}`;

/** Nothing done yet: no tags or proposals, no pre-analysis, no montage, export or report. */
export function isUntouched(work: ProjectWork | undefined): boolean {
  if (!work) return true;
  return work.analysis === "none" && !(work.tags || work.proposals || work.sequences || work.exports || work.reports);
}

export function workChips(work: ProjectWork | undefined): WorkChip[] {
  if (!work || isUntouched(work)) {
    return [{ key: "start", label: "Da iniziare", title: "Nessun tag, pre-analisi o montaggio ancora", tone: "" }];
  }
  const chips: WorkChip[] = [];
  if (work.tags > 0) {
    chips.push({ key: "tags", label: `${thousands(work.tags)} tag`, title: count(work.tags, "tag confermato", "tag confermati"), tone: "ok" });
  }
  if (work.proposals > 0) {
    chips.push({
      key: "proposals",
      label: count(work.proposals, "proposta", "proposte"),
      title: `${count(work.proposals, "proposta", "proposte")} in attesa di revisione`,
      tone: "warn",
    });
  }
  chips.push(analysisChip(work));
  if (work.sequences > 0) {
    chips.push({ key: "sequences", label: count(work.sequences, "montaggio", "montaggi"), title: `${count(work.sequences, "montaggio", "montaggi")} nell'editor`, tone: "" });
  }
  if (work.exports > 0) {
    chips.push({ key: "exports", label: "Esportata", title: count(work.exports, "export completato", "export completati"), tone: "ok" });
  }
  if (work.reports > 0) {
    chips.push({ key: "reports", label: count(work.reports, "report", "report"), title: `Usata in ${count(work.reports, "report", "report")}`, tone: "" });
  }
  return chips;
}

function analysisChip(work: ProjectWork): WorkChip {
  const percent = Math.round(Math.min(1, Math.max(0, work.analysis_progress)) * 100);
  switch (work.analysis) {
    case "done":
      return { key: "analysis", label: "Pre-analisi fatta", title: "Pre-analisi AI fatta su tutti i video della gara", tone: "ok" };
    case "running":
      return { key: "analysis", label: `Pre-analisi ${percent}%`, title: `Pre-analisi AI in corso: ${percent}% dei video della gara`, tone: "run" };
    case "partial":
      return {
        key: "analysis",
        label: `Pre-analisi ${work.analysed} di ${work.videos}`,
        title: `Pre-analisi AI fatta su ${work.analysed} video su ${work.videos}`,
        tone: "warn",
      };
    case "error":
      return { key: "analysis", label: "Pre-analisi fallita", title: "La pre-analisi AI si è fermata con un errore: riprova da Analisi", tone: "danger" };
    default:
      return { key: "analysis", label: "Pre-analisi non fatta", title: "Pre-analisi AI non ancora fatta", tone: "" };
  }
}

/**
 * How far the work has gone, for the «Stato» order: 0 to start, 1 pre-analysis
 * only, 2 proposals to review, 3 tagged, 4 montage, 5 exported, 6 in a report.
 */
export function workStage(work: ProjectWork | undefined): number {
  if (!work || isUntouched(work)) return 0;
  if (work.reports > 0) return 6;
  if (work.exports > 0) return 5;
  if (work.sequences > 0) return 4;
  if (work.tags > 0) return 3;
  if (work.proposals > 0) return 2;
  return 1;
}

export type GaraTab = "video" | "rose" | "dati" | "trama";

export interface NextStep {
  key: "video" | "kickoff" | "roster" | "analysis" | "analysing" | "proposals" | "tag" | "montage" | "export" | "report";
  /** Short, as on a button: «Imposta il calcio d'inizio». */
  label: string;
  /** Why, in a sentence (tooltip). */
  title: string;
  /** Where the step is done. */
  page: "gara" | "analisi" | "editor" | "report";
  /** The export window of the Montaggio (A1: Export is no longer a page), when the step is there. */
  dialog?: "export";
  /** The section of Prepara, when the step is there. */
  tab?: GaraTab;
  /** The view of Analisi, when the step is there: «Rivedere» for proposals, «Impostazioni AI» for the pre-analysis. */
  view?: "tag" | "review" | "ai";
  /** `run` = something is going by itself: nothing to do but wait. */
  tone: "" | "warn" | "run";
}

/**
 * What to do next on a match, from its work summary: video → kickoff → rosters → pre-analysis → proposals to
 * review → montage → export → report. Null when everything has been done (or the summary is not there).
 * A match tagged by hand does not need the pre-analysis: with tags and no proposals the next step is the montage.
 */
export function nextStep(work: ProjectWork | undefined): NextStep | null {
  if (!work) return null;
  if (work.videos === 0) {
    return { key: "video", label: "Collega il video", title: "Nessun video ancora: collega il file della partita in Prepara", page: "gara", tab: "video", tone: "warn" };
  }
  if (work.kickoffs === 0) {
    return { key: "kickoff", label: "Imposta il calcio d'inizio", title: "Senza il calcio d'inizio non si calcolano i minuti di gioco né si mettono sul video gli eventi della partita", page: "gara", tab: "video", tone: "warn" };
  }
  if (work.players === 0) {
    return { key: "roster", label: "Importa le rose", title: "Rose vuote: cercale da ESPN o incollale in Prepara", page: "gara", tab: "rose", tone: "" };
  }
  if (work.analysis === "running") {
    const percent = Math.round(Math.min(1, Math.max(0, work.analysis_progress)) * 100);
    return { key: "analysing", label: `Pre-analisi in corso · ${percent}%`, title: "La pre-analisi AI va avanti da sola: intanto puoi taggare", page: "analisi", tone: "run" };
  }
  if (work.proposals > 0) {
    return {
      key: "proposals",
      label: `${count(work.proposals, "proposta", "proposte")} da rivedere`,
      title: `${count(work.proposals, "proposta", "proposte")} in attesa nella coda di Analisi`,
      page: "analisi",
      view: "review",
      tone: "warn",
    };
  }
  if (work.tags === 0) {
    if (work.analysis === "none") return { key: "analysis", label: "Avvia la pre-analisi", title: "La pre-analisi AI trova giocatori e pallone e prepara le proposte di tag (Analisi › Impostazioni AI)", page: "analisi", view: "ai", tone: "" };
    if (work.analysis === "error") return { key: "analysis", label: "Riprova la pre-analisi", title: "La pre-analisi AI si è fermata con un errore: riprova da Analisi › Impostazioni AI", page: "analisi", view: "ai", tone: "warn" };
    if (work.analysis === "partial") return { key: "analysis", label: "Completa la pre-analisi", title: `Pre-analisi AI fatta su ${work.analysed} video su ${work.videos}`, page: "analisi", view: "ai", tone: "" };
    return { key: "tag", label: "Proponi i tag", title: "Pre-analisi fatta: fai le proposte o inizia a taggare in Analisi", page: "analisi", view: "ai", tone: "" };
  }
  if (work.sequences === 0) return { key: "montage", label: "Crea il montaggio", title: `${count(work.tags, "tag confermato", "tag confermati")}: monta le clip nel Montaggio`, page: "editor", tone: "" };
  if (work.exports === 0) return { key: "export", label: "Esporta il montaggio", title: "Il montaggio non è ancora stato esportato", page: "editor", dialog: "export", tone: "" };
  if (work.reports === 0) return { key: "report", label: "Prepara il report", title: "Nessun report usa ancora questa gara", page: "report", tone: "" };
  return null;
}
