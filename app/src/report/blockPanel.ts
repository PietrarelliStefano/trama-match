/**
 * The panel beside the preview (A7, PROGETTAZIONE.md §14.A7): from a click on a block of the preview (a `Target`
 * of pageMap) to the few fields of that block, and the blocks of a section listed in its panel. Pure logic.
 *
 * Blocks too wide for the panel (the squad table, the formations' summary) and the parts outside the PDF open the
 * full form of their section instead («Tutti i campi»).
 */
import type { ReportDoc, SetPieceDoc } from "../api/types";
import { COMMENT_BLOCKS, momentHeading } from "./compose";
import type { Target } from "./pageMap";
import { EDITOR_SECTIONS, type EditorSection } from "./sections";

export type BlockPanel =
  | { kind: "comment"; section: EditorSection; id: string; label: string }
  | { kind: "xi"; section: "overview"; label: string }
  | { kind: "absences"; section: "overview"; label: string }
  | { kind: "setpiece"; section: "inattive"; side: "for" | "against"; id: string; label: string }
  | { kind: "match"; section: "formazioni"; index: number; label: string }
  | { kind: "notes"; section: "note"; label: string }
  | { kind: "moment"; section: "momenti"; id: string; label: string }
  | { kind: "clip"; section: "clip"; key: string; label: string }
  | { kind: "section"; section: EditorSection; label: string }
  | { kind: "all"; section: EditorSection; label: string };

const sectionTitle = (id: EditorSection) => EDITOR_SECTIONS.find((s) => s.id === id)!.title;
/** Sections whose fields are all in the panel of their title: the rest open «Tutti i campi». */
const WIDE: EditorSection[] = ["setup", "cover", "clip"];

/** What the panel shows for a click on the preview (or a choice in a section's list). */
export function panelOf(t: Target): BlockPanel {
  const f = t.field ?? "";
  if (f.startsWith("comment:")) {
    const id = f.slice("comment:".length);
    const block = COMMENT_BLOCKS.find((b) => b.id === id);
    if (block) return { kind: "comment", section: block.section, id, label: `Commento: ${block.label}` };
  }
  if (t.section === "overview" && (f === "formation" || f === "slots")) return { kind: "xi", section: "overview", label: "Probabile formazione" };
  if (t.section === "overview" && f === "absences") return { kind: "absences", section: "overview", label: "Infortunati, squalificati, dubbi" };
  const sp = /^sp-(for|against)-(.+)$/.exec(f);
  if (t.section === "inattive" && sp) return { kind: "setpiece", section: "inattive", side: sp[1] as "for" | "against", id: sp[2], label: t.label };
  const match = /^match-(\d+)$/.exec(f);
  if (t.section === "formazioni" && match) return { kind: "match", section: "formazioni", index: Number(match[1]), label: "Formazione della gara" };
  if (t.section === "note") return { kind: "notes", section: "note", label: "Note dell'analista" };
  const moment = /^moment-([a-z0-9]+)$/.exec(f);
  if (t.section === "momenti" && moment) return { kind: "moment", section: "momenti", id: moment[1], label: "Momento chiave" };
  const clip = /^clip-([a-z0-9]+:[a-z0-9]+)$/.exec(f);
  if (t.section === "clip" && clip) return { kind: "clip", section: "clip", key: clip[1], label: "Clip del video" };
  // The squad table, the formations' summary, cover and setup: wider than the panel.
  if (f || WIDE.includes(t.section)) return { kind: "all", section: t.section, label: f ? t.label : sectionTitle(t.section) };
  return { kind: "section", section: t.section, label: sectionTitle(t.section) };
}

/** The panel of a section's title: opened from the index too. */
export const sectionPanel = (section: EditorSection): BlockPanel =>
  WIDE.includes(section) ? { kind: "all", section, label: sectionTitle(section) } : section === "note" ? panelOf({ section, label: "" }) : { kind: "section", section, label: sectionTitle(section) };

/** The blocks of a section, in the order of the PDF, for the list in its panel. */
export function sectionBlocks(section: EditorSection, doc: Pick<ReportDoc, "matches" | "team" | "moments">, setPieces: SetPieceDoc | null): BlockPanel[] {
  if (section === "momenti") return (doc.moments ?? []).map((m): BlockPanel => ({ kind: "moment", section, id: m.id, label: momentHeading(m) }));
  const comments = COMMENT_BLOCKS.filter((b) => b.section === section).map((b): BlockPanel => ({ kind: "comment", section, id: b.id, label: `Commento: ${b.label}` }));
  if (section === "rosa") return [{ kind: "all", section, label: "Tabella della rosa" }, ...comments];
  if (section === "overview") return [{ kind: "xi", section, label: "Probabile formazione" }, ...comments, { kind: "absences", section, label: "Infortunati, squalificati, dubbi" }];
  if (section === "formazioni")
    return [...doc.matches.map((m, index): BlockPanel => ({ kind: "match", section, index, label: `${m.venue === "trasferta" ? `${m.opponent} – ${doc.team}` : `${doc.team} – ${m.opponent}`}` })), ...comments];
  if (section === "inattive") {
    const items = (side: "for" | "against") => (setPieces?.[side] ?? []).map((it): BlockPanel => ({ kind: "setpiece", section, side, id: it.id, label: `${side === "for" ? "A favore" : "Contro"}: ${it.title}` }));
    return [...items("for"), ...items("against"), ...comments];
  }
  return comments;
}

/** A panel's identity: the same block clicked again keeps the panel (and the field being written) as it is. */
export function panelKey(p: BlockPanel): string {
  switch (p.kind) {
    case "comment": return `comment:${p.id}`;
    case "setpiece": return `sp:${p.side}:${p.id}`;
    case "match": return `match:${p.index}`;
    case "moment": return `moment:${p.id}`;
    case "clip": return `clip:${p.key}`;
    default: return `${p.kind}:${p.section}`;
  }
}
