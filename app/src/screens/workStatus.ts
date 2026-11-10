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
