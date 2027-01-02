/**
 * From the PDF's page map (where the engine drew the blocks that carry a `ref`) to the editor and back:
 * the page a section starts on, the section a place on a page belongs to, the field behind a click.
 *
 * Refs (set in compose.ts): `section:<id>` (cover and section titles), `comment:<comment id>`,
 * `field:<section>:<data-field of the form>`, `moment:<id>` (a key moment, F10b), `clip:<montage>:<item>` (a clip of the video, R2).
 */
import type { ReportMark } from "../api/types";
import { COMMENT_BLOCKS } from "./compose";
import { EDITOR_SECTIONS, type EditorSection } from "./sections";

export interface Target { section: EditorSection; /** `data-field` of the control to focus, when the click was on one. */ field?: string; label: string }

const isSection = (id: string): id is EditorSection => EDITOR_SECTIONS.some((s) => s.id === id);

/** What a ref leads to in the form; null for a ref this version does not know. */
export function targetOf(ref: string): Target | null {
  const [kind, a, ...rest] = ref.split(":");
  if (kind === "section" && isSection(a)) return { section: a, label: EDITOR_SECTIONS.find((s) => s.id === a)!.title };
  if (kind === "comment") {
    const block = COMMENT_BLOCKS.find((b) => b.id === a);
    return block ? { section: block.section, field: `comment:${a}`, label: `Commento: ${block.label}` } : null;
  }
  if (kind === "moment" && a) return { section: "momenti", field: `moment-${a}`, label: "Momento chiave" };
  if (kind === "clip" && a && rest.length) return { section: "clip", field: `clip-${a}:${rest.join(":")}`, label: "Clip del video" };
  if (kind === "field" && isSection(a) && rest.length) {
    const field = rest.join(":");
    return { section: a, field, label: FIELD_LABELS[field] ?? (field.startsWith("sp-") ? "Tabella delle palle inattive" : EDITOR_SECTIONS.find((s) => s.id === a)!.title) };
  }
  return null;
}

const FIELD_LABELS: Record<string, string> = {
  squad: "Tabella della rosa", formation: "Allenatore e sistema", slots: "Probabile formazione", absences: "Infortunati, squalificati, dubbi", notes: "Note dell'analista",
};

/** Height of the band with the next match at the top of every page but the cover (report_pdf.HEADER_H / page height). */
export const HEADER_BAND = 25 / 297;

const sectionMarks = (marks: ReportMark[]) =>
  marks
    .map((m) => ({ m, t: m.ref.startsWith("section:") ? targetOf(m.ref) : null }))
    .filter((x): x is { m: ReportMark; t: Target } => !!x.t)
    .sort((a, b) => a.m.page - b.m.page || a.m.y - b.m.y);

/** Where each part of the report starts: page (from 1) and height on it (0-1). Parts not in the PDF are absent. */
export function sectionStarts(marks: ReportMark[]): Partial<Record<EditorSection, { page: number; y: number }>> {
  const out: Partial<Record<EditorSection, { page: number; y: number }>> = {};
  for (const { m, t } of sectionMarks(marks)) out[t.section] ??= { page: m.page, y: m.y };
  const notes = marks.find((m) => m.ref === "field:note:notes");
  if (notes) out.note = { page: notes.page, y: notes.y };
  return out;
}

/** The part of the report a place on a page belongs to: the last section started above it (pages before included). */
export function sectionAt(marks: ReportMark[], page: number, y = 1): EditorSection | null {
  let found: EditorSection | null = null;
  for (const { m, t } of sectionMarks(marks)) {
    if (m.page > page || (m.page === page && m.y > y)) break;
    found = t.section;
  }
  const notes = marks.find((m) => m.ref === "field:note:notes");
  if (notes && (notes.page < page || (notes.page === page && notes.y <= y))) return "note";
  return found;
}

/** The mark under a point of a page: the smallest one (a comment inside a table of columns wins over the table). */
export function hit(marks: ReportMark[], page: number, x: number, y: number): ReportMark | null {
  let best: ReportMark | null = null;
  for (const m of marks) {
    if (m.page !== page || m.ref.startsWith("section:")) continue;
    if (x < m.x || x > m.x + m.w || y < m.y || y > m.y + m.h) continue;
    if (!targetOf(m.ref)) continue;
    if (!best || m.w * m.h < best.w * best.h) best = m;
  }
  return best;
}

/**
 * What a click on a page of the preview opens: the field under it, the next match for the band at the top,
 * else the section the place belongs to. `area` is what to outline on the page.
 */
export function pick(marks: ReportMark[], page: number, x: number, y: number): (Target & { area: ReportMark | null }) | null {
  const m = hit(marks, page, x, y);
  if (m) return { ...targetOf(m.ref)!, area: m };
  const onCover = marks.some((k) => k.ref === "section:cover" && k.page === page);
  if (!onCover && y <= HEADER_BAND && marks.some((k) => k.ref === "section:cover")) {
    return { section: "cover", field: "next", label: "Prossima partita", area: { ref: "field:cover:next", page, x: 0, y: 0, w: 1, h: HEADER_BAND } };
  }
  const section = sectionAt(marks, page, y);
  return section ? { section, label: EDITOR_SECTIONS.find((s) => s.id === section)!.title, area: null } : null;
}
