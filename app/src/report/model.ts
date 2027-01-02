/**
 * The team report document (version 2, on the analyst's model): defaults, migration of older documents,
 * the sections and their colours. Same rules as engine/trama_match/reports.py `normalize`.
 */
import type { ReportClipLink, ReportClipNote, ReportDoc, ReportMoment, ReportSection, SquadRow } from "../api/types";

export const REPORT_VERSION = 2;

/** The sections in the PDF's order. R1: one colour for all (the team's), so no colour of their own here. */
export const SECTIONS: { id: ReportSection; number: number; label: string; title: string; source: string }[] = [
  { id: "rosa", number: 1, label: "Rosa e statistiche", title: "La rosa", source: "ESPN" },
  { id: "overview", number: 2, label: "Team overview", title: "Team overview", source: "ESPN e analista" },
  { id: "numeri", number: 3, label: "Risultati e numeri", title: "Risultati e numeri", source: "ESPN" },
  { id: "dati", number: 4, label: "Analisi dati", title: "Analisi dati", source: "Tag confermati" },
  { id: "formazioni", number: 5, label: "Formazioni schierate", title: "Formazioni", source: "ESPN" },
  { id: "inattive", number: 6, label: "Palle inattive", title: "Palle inattive", source: "Tag ed ESPN" },
  { id: "clip", number: 7, label: "Le clip del video", title: "Le clip del video", source: "Montaggio e analista" },
  { id: "momenti", number: 8, label: "Momenti chiave", title: "Momenti chiave", source: "Scelti dall'analista" },
];

/** At most this many key moments in a report (F10b), as reports.MAX_MOMENTS. */
export const MAX_MOMENTS = 12;
const MOMENT_ID = /^[a-z0-9]{1,24}$/;
const text = (v: unknown, limit: number) => (typeof v === "string" ? v.slice(0, limit) : "");

/** One key moment with every field, or null if it cannot be one: the same rules as reports._moment. */
export function normalizeMoment(raw: unknown): ReportMoment | null {
  if (!isObj(raw) || typeof raw.id !== "string" || !MOMENT_ID.test(raw.id)) return null;
  const id = raw.id;
  if (raw.still !== `moment-${id}-fermo.jpg`) return null;
  return {
    id, project_id: text(raw.project_id, 64), video_id: text(raw.video_id, 64), t: typeof raw.t === "number" ? raw.t : 0,
    match: text(raw.match, 200), date: text(raw.date, 20), minute: text(raw.minute, 12),
    score: typeof raw.score === "string" && raw.score ? raw.score.slice(0, 12) : null,
    title: text(raw.title, 120), observation: text(raw.observation, 2000), implication: text(raw.implication, 1000),
    still: raw.still, field: raw.field === `moment-${id}-campo.jpg` ? raw.field : null,
  };
}

function normalizeMoments(raw: unknown): ReportMoment[] {
  const seen = new Set<string>();
  const out: ReportMoment[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const m = normalizeMoment(item);
    if (m && !seen.has(m.id)) {
      seen.add(m.id);
      out.push(m);
    }
  }
  return out.slice(0, MAX_MOMENTS);
}

/** R2, as reports.py: the montages explained (at most 6), the key of a clip and the name of its picture. */
export const MAX_CLIP_LINKS = 6;
export const CLIP_KEY = /^[a-z0-9]{1,32}:[a-z0-9]{1,32}$/;
const CLIP_FILE = /^clip-[0-9a-f]{12}\.jpg$/;
const LINK_ID = /^[A-Za-z0-9]{1,64}$/;

function normalizeClipLinks(raw: unknown): ReportClipLink[] {
  const out: ReportClipLink[] = [];
  for (const l of Array.isArray(raw) ? raw : []) {
    if (!isObj(l) || typeof l.project_id !== "string" || typeof l.sequence_id !== "string") continue;
    if (!LINK_ID.test(l.project_id) || !LINK_ID.test(l.sequence_id)) continue;
    if (out.some((o) => o.project_id === l.project_id && o.sequence_id === l.sequence_id)) continue;
    out.push({ project_id: l.project_id, sequence_id: l.sequence_id });
  }
  return out.slice(0, MAX_CLIP_LINKS);
}

function normalizeClipNotes(raw: unknown): Record<string, ReportClipNote> {
  const out: Record<string, ReportClipNote> = {};
  for (const [key, n] of Object.entries(isObj(raw) ? raw : {})) {
    if (!CLIP_KEY.test(key) || !isObj(n)) continue;
    const note = { explanation: text(n.explanation, 4000), lesson: text(n.lesson, 2000) };
    if (note.explanation.trim() || note.lesson.trim()) out[key] = note;
  }
  return out;
}

function normalizeClipImages(raw: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(isObj(raw) ? raw : {}).filter(([k, v]) => CLIP_KEY.test(k) && typeof v === "string" && CLIP_FILE.test(v))) as Record<string, string>;
}

export function emptyRow(name = ""): SquadRow {
  return {
    name, number: null, position: "", role: "", birth: null, age: null, country: "", nationality: "", height: null, foot: "",
    apps: 0, starts: 0, minutes: 0, goals: 0, assists: 0, shots: 0, on_target: 0, fouls_won: 0, yellow: 0, red: 0, injured: "",
    edited: [],
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Every field of the current version; a version-1 summary becomes the comments of the blocks it spoke about. */
export function normalizeDoc(raw: ReportDoc): ReportDoc {
  const doc: ReportDoc = { ...raw };
  // Always text, as in reports.normalize: a report without them took the whole Report page down (A0).
  doc.name = typeof doc.name === "string" ? doc.name : "";
  doc.team = typeof doc.team === "string" ? doc.team : "";
  doc.matches = Array.isArray(doc.matches) ? doc.matches : [];
  doc.warnings = Array.isArray(doc.warnings) ? doc.warnings : [];
  doc.sources = Array.isArray(doc.sources) ? doc.sources : [];
  doc.notes = typeof doc.notes === "string" ? doc.notes : "";
  doc.summary = doc.summary ?? null;
  doc.summary_at = doc.summary_at ?? null;
  doc.squad = Array.isArray(doc.squad) ? doc.squad.map((r) => ({ ...emptyRow(), ...r })) : [];
  doc.squad_info = doc.squad_info ?? null;
  doc.next = doc.next ?? null;
  doc.cover = { season: "", coach: "", color: "", ...(isObj(doc.cover) ? doc.cover : {}) };
  doc.overview = { formation: "", slots: null, injured: "", suspended: "", doubts: "", ...(isObj(doc.overview) ? doc.overview : {}) };
  let comments: Record<string, string> = isObj(doc.comments) ? { ...(doc.comments as Record<string, string>) } : {};
  if ((doc.version ?? 1) < REPORT_VERSION && doc.summary && !Object.keys(comments).length) {
    const s = doc.summary;
    comments = Object.fromEntries(
      Object.entries({ costruzione: s.fase_possesso, recuperi: s.transizioni, progressione_concessa: s.fase_non_possesso, inattive_favore: s.palle_inattive })
        .filter(([, v]) => typeof v === "string" && v),
    ) as Record<string, string>;
  }
  doc.comments = comments;
  doc.set_pieces = doc.set_pieces ?? null;
  doc.safe_only = doc.safe_only !== false;
  doc.moments = normalizeMoments(doc.moments);
  doc.clip_links = normalizeClipLinks(doc.clip_links);
  doc.clip_notes = normalizeClipNotes(doc.clip_notes);
  doc.clip_images = normalizeClipImages(doc.clip_images);
  const sections = isObj(doc.sections) ? (doc.sections as Record<string, unknown>) : {};
  doc.sections = Object.fromEntries(SECTIONS.map((s) => [s.id, sections[s.id] !== false])) as Record<ReportSection, boolean>;
  doc.version = REPORT_VERSION;
  return doc;
}

/** "2026-27" for a season starting in 2026 (from July), from an ISO date. */
export function seasonOf(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  if (!y || !m) return "";
  const start = m >= 7 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/**
 * The squad from ESPN merged into the rows already in the report: a new player is added, a player gone
 * from the roster stays only if the analyst added or changed him; edited cells are kept.
 */
export function mergeSquad(current: SquadRow[], fresh: SquadRow[]): SquadRow[] {
  const key = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const old = new Map(current.map((r) => [key(r.name), r]));
  const out: SquadRow[] = fresh.map((f) => {
    const prev = old.get(key(f.name));
    if (!prev) return { ...emptyRow(), ...f, edited: [] };
    old.delete(key(f.name));
    const kept = Object.fromEntries((prev.edited ?? []).map((k) => [k, prev[k as keyof SquadRow]]));
    return { ...emptyRow(), ...f, ...kept, edited: prev.edited ?? [], hidden: prev.hidden };
  });
  for (const r of old.values()) if (r.edited?.length) out.push(r);
  return out;
}
