/**
 * The parts of the report editor (the fixed index on the left) and how far each one is: complete, to be
 * completed, or without the data it needs. Pure logic: the index only shows it.
 */
import type { ReportDoc, ReportSection, SetPieceItem } from "../api/types";
import { COMMENT_BLOCKS, hasSetPieces, hasTeamData } from "./compose";
import { teamNumbers } from "./numbers";
import type { Computed } from "./compute";
import { imageOf, unexplained, type ClipCard } from "./clips";

export type EditorSection = "setup" | "cover" | ReportSection | "note";

export const EDITOR_SECTIONS: { id: EditorSection; label: string; title: string; number?: number }[] = [
  { id: "setup", label: "Squadra e partite", title: "Squadra e partite" },
  { id: "cover", label: "Copertina", title: "Copertina e prossima partita" },
  { id: "rosa", number: 1, label: "Rosa", title: "Rosa e statistiche" },
  { id: "overview", number: 2, label: "Overview", title: "Team overview" },
  { id: "numeri", number: 3, label: "Numeri", title: "Risultati e numeri" },
  { id: "dati", number: 4, label: "Analisi dati", title: "Analisi dati" },
  { id: "formazioni", number: 5, label: "Formazioni", title: "Formazioni schierate" },
  { id: "inattive", number: 6, label: "Palle inattive", title: "Palle inattive" },
  { id: "clip", number: 7, label: "Clip del video", title: "Le clip del video" },
  { id: "momenti", number: 8, label: "Momenti chiave", title: "Momenti chiave" },
  { id: "note", label: "Note", title: "Note dell'analista" },
];

/** ok = complete · todo = something of the analyst's is missing · missing = no data · off = left out of the PDF · none = optional. */
export type SectionState = "ok" | "todo" | "missing" | "off" | "none";
export interface SectionStatus { state: SectionState; text: string }

export const STATE_LABEL: Record<SectionState, string> = {
  ok: "completa", todo: "da completare", missing: "dati mancanti", off: "non nel PDF", none: "",
};

const filled = (s: string | null | undefined) => !!s?.trim();
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface StatusInput {
  doc: ReportDoc;
  computed: Computed | null;
  /** The set pieces as shown (edited or computed). */
  setPieces: { for: SetPieceItem[]; against: SetPieceItem[] } | null;
  /** R2: the cards of the linked montages; null while they load. */
  clips?: ClipCard[] | null;
}

function missingComments(doc: ReportDoc, section: ReportSection): { missing: number; total: number } {
  const ids = COMMENT_BLOCKS.filter((b) => b.section === section).map((b) => b.id);
  return { missing: ids.filter((id) => !filled(doc.comments?.[id])).length, total: ids.length };
}

function commentStatus(doc: ReportDoc, section: ReportSection, done: string): SectionStatus {
  const { missing, total } = missingComments(doc, section);
  if (!missing) return { state: "ok", text: done };
  if (total === 1) return { state: "todo", text: "manca il commento" };
  return { state: "todo", text: `${total - missing} commenti su ${total}` };
}

export function sectionStatus(id: EditorSection, { doc, computed, setPieces, clips }: StatusInput): SectionStatus {
  if (id !== "setup" && id !== "cover" && id !== "note" && doc.sections?.[id] === false) return { state: "off", text: STATE_LABEL.off };
  switch (id) {
    case "setup": {
      if (!filled(doc.team)) return { state: "missing", text: "manca la squadra" };
      if (!doc.matches.length) return { state: "missing", text: "nessuna partita" };
      const linked = doc.matches.filter((m) => m.project_id).length;
      return { state: "ok", text: `${plural(doc.matches.length, "partita", "partite")}, ${linked} con video` };
    }
    case "cover": {
      const n = doc.next;
      if (!n || !filled(n.home) || !filled(n.away)) return { state: "missing", text: "manca la prossima partita" };
      const lacks = [
        !filled(n.date) && "data", !filled(n.time) && "ora", !filled(n.stadium) && "stadio",
        !filled(doc.cover?.season) && "stagione", !filled(doc.cover?.coach) && !filled(doc.squad_info?.coach) && "allenatore",
      ].filter((x): x is string => !!x);
      return lacks.length ? { state: "todo", text: `manca: ${lacks.join(", ")}` } : { state: "ok", text: STATE_LABEL.ok };
    }
    case "rosa": {
      const shown = (doc.squad ?? []).filter((r) => !r.hidden).length;
      if (!shown) return { state: "missing", text: "rosa non caricata" };
      return commentStatus(doc, "rosa", plural(shown, "giocatore", "giocatori"));
    }
    case "overview": {
      const sheets = doc.matches.some((m) => m.sheet);
      if (!sheets && !doc.overview?.slots?.length) return { state: "missing", text: "servono le formazioni" };
      return commentStatus(doc, "overview", STATE_LABEL.ok);
    }
    case "numeri": {
      const n = teamNumbers(doc.matches);
      if (!n.form.length) return { state: "missing", text: "nessuna partita giocata" };
      return commentStatus(doc, "numeri", plural(n.form.length, "partita", "partite"));
    }
    case "dati": {
      if (!computed?.zones?.matches) return { state: "missing", text: "nessuna gara collegata" };
      if (!hasTeamData(computed)) return { state: "missing", text: "mancano tag e pre-analisi" };
      return commentStatus(doc, "dati", STATE_LABEL.ok);
    }
    case "formazioni": {
      const shown = doc.matches.filter((m) => m.sheet || (m.project_id && computed?.shapes[m.project_id]?.anonymous)).length;
      if (!shown) return { state: "missing", text: "nessuna distinta" };
      const lacking = doc.matches.length - shown;
      if (lacking) return { state: "todo", text: lacking === 1 ? "manca in 1 gara" : `manca in ${lacking} gare` };
      return commentStatus(doc, "formazioni", plural(shown, "gara", "gare"));
    }
    case "inattive": {
      if (!hasSetPieces(doc, setPieces)) return { state: "missing", text: "nessun dato" };
      return commentStatus(doc, "inattive", STATE_LABEL.ok);
    }
    case "clip": {
      if (!doc.clip_links?.length) return { state: "none", text: "collega un montaggio" };
      if (!clips) return { state: "none", text: "montaggi in caricamento" };
      if (!clips.length) return { state: "missing", text: "nessuna clip nei montaggi" };
      const silent = unexplained(doc, clips).length;
      if (silent) return { state: "todo", text: `${silent} clip senza spiegazione` };
      const bare = clips.filter((c) => !imageOf(doc, c)).length;
      if (bare) return { state: "todo", text: bare === 1 ? "1 clip senza immagine" : `${bare} clip senza immagine` };
      return { state: "ok", text: plural(clips.length, "clip", "clip") };
    }
    case "momenti": {
      const moments = doc.moments ?? [];
      if (!moments.length) return { state: "none", text: "dal Montaggio" };
      const silent = moments.filter((m) => !filled(m.observation) && !filled(m.implication)).length;
      if (silent) return { state: "todo", text: silent === 1 ? "1 senza osservazione" : `${silent} senza osservazione` };
      return { state: "ok", text: plural(moments.length, "momento", "momenti") };
    }
    case "note":
      return filled(doc.notes) ? { state: "ok", text: "scritte" } : { state: "none", text: "facoltative" };
  }
}

export function sectionStatuses(input: StatusInput): Record<EditorSection, SectionStatus> {
  return Object.fromEntries(EDITOR_SECTIONS.map((s) => [s.id, sectionStatus(s.id, input)])) as Record<EditorSection, SectionStatus>;
}

/**
 * What the analyst has to do for a section without data, in the panel: these sections stay out of the PDF until
 * then (compose.printedSections). Empty when there is nothing to say.
 */
export function missingAdvice(id: EditorSection, input: StatusInput): string {
  const { doc, computed } = input;
  if ((id !== "dati" && id !== "inattive") || sectionStatus(id, input).state !== "missing") return "";
  const out = "Per ora questa sezione resta fuori dal PDF (se scrivi un commento entra lo stesso). ";
  const linked = doc.matches.filter((m) => m.project_id).length;
  if (!linked) return `${out}Collega almeno una partita a una gara di Trama Match: «Squadra e partite», colonna della gara.`;
  const analysed = computed?.zones?.analysed ?? 0;
  if (id === "dati") return `${out}Le gare collegate non hanno né pre-analisi né tag: apri la gara, Analisi › Impostazioni AI, e avvia la pre-analisi.`;
  return `${out}Servono i tag delle palle inattive (corner, punizioni, rimesse) nelle gare collegate${analysed ? "" : "; con la pre-analisi si contano anche i giocatori in area e la marcatura"}. Per i battitori scegli il giocatore nella clip.`;
}

/** The part before / after one in the index (null at the ends). */
export function neighbour(id: EditorSection, step: -1 | 1): EditorSection | null {
  const i = EDITOR_SECTIONS.findIndex((s) => s.id === id);
  return EDITOR_SECTIONS[i + step]?.id ?? null;
}
