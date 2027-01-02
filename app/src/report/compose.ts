/**
 * The team report on the analyst's model: from the document (what the analyst edits), what was computed from
 * the linked matches (compute.ts) and the pictures (pitchDraw.ts) to (1) the blocks of the preview and the PDF,
 * section by section, and (2) the facts sent to Claude for the comments.
 */
import type { MatchSheet, ReportBlock, ReportDoc, ReportMatch, ReportMoment, ReportSection, SetPieceItem, SquadRow } from "../api/types";
import { shortName } from "../analysis/lineupLayout";
import { METRIC_INFO, METRICS } from "../ai/teamMetrics";
import type { Computed } from "./compute";
import { clipBlocks, type ClipSection } from "./clips";
import type { MontageLook } from "./look";
import { alwaysStarters, backLines, lineupRows, MIN_STARTERS, sourceLabel, starters } from "./sheets";
import { SECTIONS, seasonOf } from "./model";
import { BAND_LABELS, figure, hasNumbers, numbersFacts, teamNumbers } from "./numbers";
import { safeOnly } from "./safe";
import { lookFrom } from "../editor/theme";
import { grid, lanes, sourceText, ATTACK_GRID, BOX_GRID, BUILD_GRID, type Collected } from "./zones";

/** m:ss of a duration, rounded to the second before splitting (59.6 s is "1:00", never "0:60"). */
export const mins = (s: number) => {
  const total = Math.round(s);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const num = (v: number | null | undefined, digits = 0) => (v == null ? "" : v.toFixed(digits).replace(".", ","));

export function dateIt(iso: string): string {
  const [y, m, d] = iso.split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

const MONTHS = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
const MONTHS_LONG = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
const DAYS = ["Domenica", "Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato"];

/** "27/ago/1999". */
export function birthIt(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return y && m && d ? `${String(d).padStart(2, "0")}/${MONTHS[m - 1]}/${y}` : iso;
}

/** Age on a day. */
export function ageOn(birth: string | null, day: string): number | null {
  if (!birth) return null;
  const [y, m, d] = birth.split("-").map(Number);
  const [ty, tm, td] = day.split("-").map(Number);
  if (!y || !ty) return null;
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

/** "Sabato 21 novembre 2026". */
export function longDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[wd]} ${d} ${MONTHS_LONG[m - 1]} ${y}`;
}

export function score(m: ReportMatch): string {
  return m.goals_for == null || m.goals_against == null ? "–" : `${m.goals_for}-${m.goals_against}`;
}

/** "4-3-3 (3), 4-2-3-1 (2)". */
export function formationsText(list: string[]): string {
  const counts = new Map<string, number>();
  for (const f of list) if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([f, n]) => (list.length > 1 ? `1-${f} (${n})` : `1-${f}`)).join(", ");
}

/** Comment boxes of the report (ids shared with engine/trama_match/claude.py SECTIONS), with the block they follow. */
export const COMMENT_BLOCKS: { id: string; label: string; section: (typeof SECTIONS)[number]["id"] }[] = [
  { id: "rosa", label: "Rosa", section: "rosa" },
  { id: "overview", label: "Team overview", section: "overview" },
  { id: "numeri", label: "Risultati e numeri", section: "numeri" },
  { id: "costruzione", label: "Costruzione dal basso", section: "dati" },
  { id: "ingressi_area", label: "Ingressi in area", section: "dati" },
  { id: "cross", label: "Cross", section: "dati" },
  { id: "recuperi", label: "Recuperi alti", section: "dati" },
  { id: "assetto", label: "Assetto medio", section: "dati" },
  { id: "progressione_concessa", label: "Progressione concessa", section: "dati" },
  { id: "ingressi_concessi", label: "Ingressi in area concessi", section: "dati" },
  { id: "cross_concessi", label: "Cross concessi", section: "dati" },
  { id: "formazioni", label: "Formazioni schierate", section: "formazioni" },
  { id: "inattive_favore", label: "Palle inattive a favore", section: "inattive" },
  { id: "inattive_contro", label: "Palle inattive contro", section: "inattive" },
];

/** Pictures by key (see images.ts); a missing one leaves its block out. */
export type ReportImages = Record<string, string | undefined>;

const footShort = (f: string) => (/^sin/i.test(f) ? "sinistro" : /^des/i.test(f) ? "destro" : f);
const per90 = (v: number, minutes: number) => (minutes >= 90 ? num((90 * v) / minutes, 2) : "");

/** The squad table of section 1 (rows of the model: #, player and role, birth (age), nationality…). */
export function squadTable(rows: SquadRow[], day: string): ReportBlock {
  const visible = rows.filter((r) => !r.hidden);
  // A usual squad (up to about 30) stays on one page: smaller rows instead of four lines alone on the next.
  const size = visible.length <= 23 ? 8 : visible.length <= 27 ? 7.5 : visible.length <= 29 ? 7 : 6.8;
  const table: Extract<ReportBlock, { type: "table" }> = {
    type: "table", style: "model", numbered: true, size,
    columns: ["#", "Giocatori", "Nato il", "Naz", "Altezza", "Piede", "Pres", "Gol", "Min", "Tiri p90", "Assist p90", "Falli sub. p90"],
    widths: [0.045, 0.2, 0.105, 0.06, 0.07, 0.075, 0.05, 0.05, 0.06, 0.085, 0.095, 0.105],
    align: ["center", "left", "center", "center", "center", "center", "center", "center", "center", "center", "center", "center"],
    bold: [1],
    rows: visible.map((r) => {
      const age = ageOn(r.birth, day) ?? r.age;
      return [
        r.number == null ? "-" : String(r.number),
        `${r.name}\n${r.role || ""}`.trim(),
        r.birth ? `${birthIt(r.birth)}\n(${age ?? ""})` : "",
        r.country || "",
        r.height ? `${num(r.height / 100, 2)}m` : "",
        footShort(r.foot || ""),
        r.apps ? String(r.apps) : "",
        r.apps ? String(r.goals) : "",
        r.minutes ? String(r.minutes) : "",
        per90(r.shots, r.minutes),
        per90(r.assists, r.minutes),
        per90(r.fouls_won, r.minutes),
      ];
    }),
  };
  // A column with nothing in it is a source that did not answer (FotMob for the foot, ESPN stats of a league that
  // has none), not a figure: left out, never printed as blanks or as 0,00 for everyone.
  const optional = ["Nato il", "Naz", "Altezza", "Piede", "Tiri p90", "Assist p90", "Falli sub. p90"];
  const empty = new Set(optional.map((name) => table.columns.indexOf(name)).filter((k) => table.rows.every((row) => !row[k] || /^0([,.]0+)?$/.test(row[k]))));
  if (!empty.size) return table;
  const without = <T,>(list: T[]) => list.filter((_, k) => !empty.has(k));
  const kept = without(table.widths!);
  const scale = kept.reduce((a, b) => a + b, 0);
  return { ...table, columns: without(table.columns), widths: kept.map((w) => w / scale), align: without(table.align!), rows: table.rows.map(without) };
}

/** A7: while `blocks` composes the preview with placeholders (never for the export). */
let placeholders = false;
export const PLACEHOLDER_TEXT = "Commento vuoto: clic per scriverlo";

function comment(doc: ReportDoc, id: string): ReportBlock[] {
  const text = doc.comments?.[id]?.trim();
  if (text) return [{ type: "comment", text, ref: `comment:${id}` }];
  return placeholders ? [{ type: "comment", text: PLACEHOLDER_TEXT, ref: `comment:${id}`, placeholder: true }] : [];
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** A short line under a map: how many episodes, from where, which side. */
function stats(c: Collected<{ x: number; y: number } | { from: { x: number; y: number } }>, side = true): string {
  const src = sourceText(c as Collected<unknown>);
  if (!src) return "";
  if (!side) return src;
  const pts = c.items.map((i) => ("from" in i ? i.from : i));
  const l = lanes(pts);
  return `${src}. Sinistra ${pct(l.left)}, centro ${pct(l.centre)}, destra ${pct(l.right)}.`;
}

/** Height limits of the pictures (mm), chosen so that the pages of the model fill without half-empty ones. */
const MAP_H = 80;
const TALL_MAP_H = 108;
const HALF_MAP_H = 48;
const WIDE_MAP_H = 56;
/** Formation pictures: three stretches a page; a match with four has two pages of two, larger. */
const shapeHeight = (stretches: number) => (stretches === 4 ? LINEUP_H : 70);
const LINEUP_H = 90;
/** The small line-ups of «Ultime formazioni»: two rows of three on one page, with the table above. */
const MINI_H = 68;

/**
 * A map of «Analisi dati» as the model has it: its title, the pitch (two pitches side by side when there are
 * two), then the figures and the comment underneath, never beside. Nothing read and nothing written: no block at all.
 */
function mapBlock(heading: string, images: (string | undefined)[], captions: string[], text: ReportBlock[], o: { maxHeight?: number; width?: number } = {}): ReportBlock[] {
  const pics = images.map((src, k) => (src ? { src, caption: captions[k] } : null)).filter((x): x is { src: string; caption: string } => !!x);
  if (!pics.length && !text.length) return [];
  const out: ReportBlock[] = [{ type: "subheading", text: heading }];
  if (pics.length === 1) out.push({ type: "image", src: pics[0].src, ...(pics[0].caption ? { caption: pics[0].caption } : {}), width: o.width ?? 1, max_height: o.maxHeight ?? MAP_H });
  else if (pics.length) out.push({ type: "images", items: pics, width: o.width ?? 1, max_height: o.maxHeight ?? MAP_H });
  out.push(...text);
  return out;
}

/** Two blocks side by side at full width; one alone takes the whole row, none leaves nothing. */
const sideBySide = (left: ReportBlock[], right: ReportBlock[], widths: [number, number] = [0.5, 0.5]): ReportBlock[] =>
  left.length && right.length ? [{ type: "columns", widths, items: [left, right] }] : [...left, ...right];

/** Matchday in words: "12ª Giornata". */
export const matchdayText = (n: number | null | undefined, capital = true) => (n ? `${n}ª ${capital ? "Giornata" : "giornata"}` : "");

/** Section title as a «Regia» strip (R1): number, "LA ROSA – 2026-27", the source at the right. */
function sectionTitle(id: ReportSection, number: number, suffix = ""): ReportBlock {
  const s = SECTIONS.find((x) => x.id === id)!;
  return { type: "section", number: String(number), text: `${number} - ${s.title.toUpperCase()}${suffix ? ` – ${suffix}` : ""}`, source: `Fonte: ${s.source}`, ref: `section:${id}` };
}

/**
 * The report's colours, the same as the video's banner and cards (R1): the team's colour made visible if too dark,
 * the ink on it, a near-black with a hint of it for the cover and the header.
 */
export function reportLook(doc: ReportDoc, montage?: MontageLook | null): { accent: string; onAccent: string; background: string } {
  // R3: with a linked montage, its colours exactly as its banner draws them.
  if (montage) {
    const m = lookFrom("home", montage.accent, montage.background, null, true);
    return { accent: m.accent, onAccent: m.onAccent, background: m.background };
  }
  const look = lookFrom("home", doc.cover?.color || doc.squad_info?.color || "#e6ad46", undefined, null);
  return { accent: look.accent, onAccent: look.onAccent, background: look.background };
}

/** "Marcatori: 27° Hermoso (R), 30° a.g. Walukiewicz (R)…". */
export function scorersLine(sheet: MatchSheet): string {
  // One letter per team, as the model: the initial of the longest word ("AS Roma" → R).
  const tag = (name: string) => (name.split(/\s+/).sort((a, b) => b.length - a.length)[0] ?? "?").charAt(0).toUpperCase();
  const initial = (side: string) => tag(side === "home" ? sheet.home : sheet.away);
  return sheet.goals
    .map((g) => {
      // ESPN gives an own goal to the team that gains it: the letter is the team the goal counts for, as the model.
      const minute = g.minute.replace(/'/g, "").replace(/\+/, "+");
      return `${minute}° ${g.own ? "a.g. " : ""}${shortName(g.player)}${g.penalty ? " [r]" : ""} (${initial(g.side)})`;
    })
    .join(", ");
}

const meaningful = (cell: string) => !!cell.trim() && cell.trim() !== "0";

/** Whether the set pieces say something: more than the jumpers suggested from the heights, unless the analyst wrote them. */
export function hasSetPieces(doc: ReportDoc, items: ComposeInput["setPieces"]): boolean {
  const own = !!doc.set_pieces;
  return !!items && [...items.for, ...items.against].some((it) =>
    it.kind === "text" ? !!it.text.trim() && (own || it.id !== "jumpers") : it.rows.some((r) => r.cells.some(meaningful)));
}

/** Whether section 3 has anything to show: an episode on a map or the mean shape. */
export function hasTeamData(computed: Computed | null): boolean {
  const z = computed?.zones;
  if (computed?.metrics) return true;
  return !!z && [z.team.buildUp, z.team.entries, z.team.crosses, z.team.recoveries, z.conceded.progression, z.conceded.entries, z.conceded.crosses].some((c) => c.items.length > 0);
}

/**
 * The sections that go in the PDF, in order: those the analyst kept, without «Analisi dati» and «Palle inattive»
 * when they have neither data nor comments (an empty page says nothing to who reads; the editor says what is missing).
 */
export function printedSections({ doc, computed, images, setPieces, clips }: Pick<ComposeInput, "doc" | "computed" | "setPieces" | "clips"> & { images?: ReportImages }): ReportSection[] {
  const written = (id: ReportSection) => COMMENT_BLOCKS.some((b) => b.section === id && doc.comments?.[b.id]?.trim());
  return SECTIONS.map((s) => s.id).filter((id) => {
    if (doc.sections?.[id] === false) return false;
    if (id === "dati") return hasTeamData(computed) || written(id);
    if (id === "inattive") return hasSetPieces(doc, setPieces) || !!images?.corner_left || !!images?.corner_right || written(id);
    if (id === "momenti") return !!doc.moments?.length;
    if (id === "clip") return !!clips?.some((c) => c.cards.length);
    if (id === "numeri") return hasNumbers(teamNumbers(doc.matches)) || written(id);
    return true;
  });
}

function setPieceBlocks(items: SetPieceItem[], side: "for" | "against"): ReportBlock[] {
  const out: ReportBlock[] = [];
  for (const it of items) {
    if (it.kind === "text") {
      if (!it.text.trim()) continue;
      out.push({ type: "fields", items: [{ label: it.title, text: it.text }], ref: `field:inattive:sp-${side}-${it.id}` });
    } else {
      // Only the rows with something in them; a table of blanks and zeros says nothing.
      const rows = it.rows.filter((r) => r.cells.some((c) => c.trim()));
      if (!rows.some((r) => r.cells.some(meaningful))) continue;
      out.push({ type: "subheading", text: it.title });
      out.push({
        type: "table", style: "grid", size: 8, ref: `field:inattive:sp-${side}-${it.id}`,
        columns: ["", ...it.columns],
        widths: [0.46, ...it.columns.map(() => 0.54 / it.columns.length)],
        rows: rows.map((r) => [r.label, ...r.cells]),
        bold: [1, 2, 3],
      });
    }
  }
  return out;
}

export interface ComposeInput {
  doc: ReportDoc;
  computed: Computed | null;
  images: ReportImages;
  /** Set pieces as shown: the edited ones, else the computed ones (setPieces.defaultSetPieces). */
  setPieces: { for: SetPieceItem[]; against: SetPieceItem[] } | null;
  today: string;
  /** R2: the linked montages and their cards (report/clips.ts); none while they load. */
  clips?: ClipSection[];
  /** R3: the look of the first linked montage; the doc already carries its colour (look.withLook). */
  look?: MontageLook | null;
}

export function headerLines(doc: ReportDoc): string[] {
  const n = doc.next;
  const season = doc.cover?.season || seasonOf(n?.date || doc.until || doc.matches[0]?.date || "");
  if (!n) return [`Stagione ${season}`, doc.league || ""].filter(Boolean);
  return [
    [season ? `Stagione ${season}` : "", [n.competition, matchdayText(n.matchday, false)].filter(Boolean).join(" – ")].filter(Boolean).join(" · "),
    `${longDay(n.date)}${n.time ? ` – h.${n.time.replace(":", ".")}` : ""}`,
    [n.stadium ? `Stadio «${n.stadium}»` : "", n.city].filter(Boolean).join(", "),
  ].filter(Boolean);
}

/**
 * The blocks of the report. With `placeholders` (the preview only, A7) an empty comment, the missing probable
 * eleven and empty notes become grey lines with their `ref`, to be clicked; the export never asks for them, so the
 * PDF is the same as before for the same data.
 */
export function blocks(input: ComposeInput, opts: { placeholders?: boolean } = {}): ReportBlock[] {
  placeholders = !!opts.placeholders;
  try {
    return composeBlocks(input);
  } finally {
    placeholders = false;
  }
}

function composeBlocks({ doc, computed, images, setPieces, today, clips, look: montage }: ComposeInput): ReportBlock[] {
  const printed = printedSections({ doc, computed, images, setPieces, clips });
  const on = (id: ReportSection) => printed.includes(id);
  // Numbered as printed: a section left out does not leave a hole in the index.
  const title = (id: ReportSection, suffix = "") => sectionTitle(id, printed.indexOf(id) + 1, suffix);
  const n = doc.next;
  const season = doc.cover?.season || seasonOf(n?.date || doc.until || today);
  const colour = doc.cover?.color || doc.squad_info?.color || "#123a5a";
  const look = reportLook(doc, montage);
  const safe = safeOnly(doc);
  const coach = doc.cover?.coach || doc.squad_info?.coach || "";
  const out: ReportBlock[] = [];
  // Header band of every page: the next match, else the team alone.
  out.push({
    type: "header",
    home: n ? n.home : doc.team, away: n ? n.away : "",
    ...(n ? { home_logo: images.home_logo, away_logo: images.away_logo, home_color: n.team_is_home ? colour : n.home_color || "", away_color: n.team_is_home ? n.away_color || "" : colour } : { home_logo: images.logo, home_color: colour }),
    lines: headerLines(doc),
    team: doc.team, ...(images.logo ? { logo: images.logo } : {}),
    subtitle: [doc.league || n?.competition || "", season ? `Stagione ${season}` : "", reportSpan(doc)].filter(Boolean).join(" · "),
    next: n ? [`${n.home} – ${n.away}`, n.date ? shortDay(n.date) : "", n.time].filter(Boolean).join(" · ") : "",
    accent: look.accent, on_accent: look.onAccent, background: look.background,
    sources: reportSources(doc, safe),
  });
  out.push({
    type: "cover", ref: "section:cover", title: "Team Report", matchday: matchdayText(n?.matchday), season: season ? `Stagione ${season}` : "",
    competition: n?.competition || doc.league || "", ...(images.logo ? { logo: images.logo } : {}), team: doc.team, color: colour,
    coach: coach ? coach.replace(/(\S+)$/, (s) => s.toUpperCase()) : "",
    when: n ? [n.date ? shortDay(n.date) : "", n.time].filter(Boolean).join(" · ") : "",
    stadium: n ? [n.stadium, matchdayText(n.matchday, false)].filter(Boolean).join(" · ") : "",
    next: n ? `${n.home} – ${n.away}` : "",
    sections: SECTIONS.filter((s) => on(s.id)).map((s, k) => ({ label: `${k + 1} – ${s.label.toUpperCase()}`, source: s.source })),
  });

  // 1 · Squad and figures.
  const squad = doc.squad ?? [];
  if (on("rosa")) {
    out.push(title("rosa", season));
    if (squad.length) {
      out.push({ ...squadTable(squad, n?.date || today), ref: "field:rosa:squad" });
      const info = doc.squad_info;
      out.push({ type: "note", text: `Presenze, gol, minuti e valori per 90' nel campionato${info?.season_matches ? ` (${info.season_matches} partite)` : ""}; per 90' solo con almeno 90 minuti. Fonti: ${(info?.sources ?? ["ESPN"]).join(", ")}.` });
    } else {
      out.push({ type: "note", text: "Rosa non caricata: «Carica da ESPN» nella pagina Report, oppure aggiungi i giocatori a mano nel pannello Rosa." });
    }
    out.push(...comment(doc, "rosa"));
  }

  // 2 · Team overview.
  if (on("overview")) {
    // After a squad table a new page; with no squad loaded the overview follows on the same one.
    if (on("rosa") && !squad.length) out.push({ type: "spacer", height: 4 }, title("overview"));
    else out.push({ type: "pagebreak" }, title("overview"));
    const ov = doc.overview!;
    const formations = doc.matches.map((m) => m.sheet?.formation || m.formation || "").filter(Boolean);
    const system: ReportBlock = { type: "fields", ref: "field:overview:formation", items: [
      ...(coach ? [{ label: "Allenatore", text: coach }] : []),
      ...(ov.formation ? [{ label: "Sistema", text: `1-${ov.formation}` }] : []),
      ...(formations.length ? [{ label: "Moduli (ultime gare)", text: formationsText(formations) }] : []),
    ] };
    const words = comment(doc, "overview");
    // The comment beside the figures; without one the figures take the row, not an empty box.
    if (words.length) out.push({ type: "columns", widths: [0.32, 0.68], border: true, items: [[system], words] });
    else if (system.items.length) out.push(system);
    if (images.overview) out.push({ type: "image", src: images.overview, width: 0.86, ref: "field:overview:slots" });
    else out.push({ type: "note", text: "Probabile formazione: servono le formazioni delle partite (Carica le ultime 5, oppure scrivile in «Formazioni»).", ...(placeholders ? { ref: "field:overview:slots" } : {}) });
    const absences = [{ label: "Infortunati", text: ov.injured }, { label: "Squalificati", text: ov.suspended }, { label: "Dubbi", text: ov.doubts }].filter((f) => f.text?.trim());
    if (absences.length) out.push({ type: "fields", ref: "field:overview:absences", items: absences });
  }

  // 3 · Results and figures (R1): ESPN only.
  if (on("numeri")) out.push({ type: "pagebreak" }, title("numeri"), ...numberBlocks(doc, comment(doc, "numeri")));

  // 4 · Data analysis.
  const z = computed?.zones;
  if (on("dati")) {
    out.push({ type: "pagebreak" }, title("dati"));
    const noteOf = (text: string): ReportBlock[] => (text ? [{ type: "note", text }] : []);
    if (z) {
      const modes = new Map<string, number>();
      for (const e of z.team.entries.items) if (e.mode) modes.set(e.mode, (modes.get(e.mode) ?? 0) + 1);
      const modeText = modes.size ? ` Modo: ${[...modes].map(([m, k]) => `${m === "passaggio" ? "passaggio" : m === "conduzione" ? "conduzione" : "cross"} ${k}`).join(", ")}.` : "";
      const shotsAfter = z.team.recoveries.items.filter((r) => r.shot).length;
      // The tall pitch on the left, the two half pitches one above the other on the right: one full row.
      const attack = sideBySide(
        mapBlock("Costruzione dal basso: fine del primo passaggio", [images.build], [""], [...noteOf(stats(z.team.buildUp)), ...comment(doc, "costruzione")], { maxHeight: TALL_MAP_H }),
        [
          ...mapBlock("Ingressi in area: da dove partono", [images.entries], [""], [...noteOf(z.team.entries.items.length ? stats(z.team.entries) + modeText : ""), ...comment(doc, "ingressi_area")], { maxHeight: HALF_MAP_H }),
          ...mapBlock("Posizione dei recuperi alti", [images.recoveries], [""], [
            ...noteOf(z.team.recoveries.items.length ? `${stats(z.team.recoveries, false)}. Recuperi a meno di 40 m dalla porta avversaria: ${z.team.recoveries.items.length}, seguiti da un tiro entro 15 s: ${shotsAfter} (${z.matches} partit${z.matches === 1 ? "a" : "e"}).` : ""),
            ...comment(doc, "recuperi"),
          ], { maxHeight: HALF_MAP_H }),
        ],
        [0.44, 0.56],
      );
      const arrivals = z.team.crosses.items.filter((c) => c.to).length;
      const crossNote = z.team.crosses.items.length ? `${stats(z.team.crosses)} Arrivo = dove la palla scende o viene toccata (letto in ${arrivals} cross su ${z.team.crosses.items.length}).` : "";
      attack.push(...mapBlock("Cross: zone di partenza e di arrivo", [images.cross_start, images.cross_end], ["Partenza", "Arrivo"], [...noteOf(crossNote), ...comment(doc, "cross")], { maxHeight: WIDE_MAP_H, width: 0.9 }));
      if (attack.length) out.push({ type: "band", text: "Fase offensiva" }, ...attack);
    }
    const mt = computed?.metrics;
    if (mt) {
      out.push({ type: "subheading", text: "Assetto medio (stima dalla pre-analisi)" });
      out.push({
        type: "table", style: "model", size: 8.5,
        columns: ["Fase", ...METRICS.map((k) => `${METRIC_INFO[k].label.replace("–", " – ")} (m)`)],
        widths: [0.2, ...METRICS.map(() => 0.8 / METRICS.length)],
        rows: (["in", "out"] as const).map((ph) => [ph === "in" ? "FP (in possesso)" : "FNP (non possesso)", ...METRICS.map((k) => num(mt.values[ph][k], 1))]),
      });
      out.push({ type: "note", text: `Media pesata su ${mt.matches} partit${mt.matches === 1 ? "a" : "e"} con pre-analisi (${Math.round(mt.seconds.in / 60)}' in possesso, ${Math.round(mt.seconds.out / 60)}' in non possesso misurati).` });
      out.push(...comment(doc, "assetto"));
    }
    if (z) {
      // No page break: the defensive phase goes on where the offensive one ends (titles stay with their maps).
      const defence = sideBySide(
        mapBlock("Progressione concessa: partenza e arrivo dell'azione avversaria", [images.conc_prog_start, images.conc_prog_end], ["Partenza", "Arrivo"], [...noteOf(z.conceded.progression.items.length ? `${sourceText(z.conceded.progression)}: azioni avversarie avanzate di almeno 15 m.` : ""), ...comment(doc, "progressione_concessa")]),
        mapBlock("Ingressi in area concessi", [images.conc_entries], [""], [...noteOf(stats(z.conceded.entries)), ...comment(doc, "ingressi_concessi")]),
        [0.6, 0.4],
      );
      const arrivals = z.conceded.crosses.items.filter((c) => c.to).length;
      defence.push(...mapBlock("Cross concessi", [images.conc_cross_start, images.conc_cross_end], ["Partenza", "Arrivo"], [...noteOf(z.conceded.crosses.items.length ? `${stats(z.conceded.crosses)} Arrivo letto in ${arrivals} cross su ${z.conceded.crosses.items.length}.` : ""), ...comment(doc, "cross_concessi")], { maxHeight: WIDE_MAP_H, width: 0.9 }));
      if (defence.length) out.push({ type: "band", text: "Fase difensiva" }, ...defence);
      if (hasTeamData({ ...computed!, metrics: null })) out.push({ type: "note", text: "Mappe di squadra; la squadra del report attacca verso l'alto, sinistra e destra sono le sue. Nelle mappe concesse gli avversari attaccano verso il basso, verso la porta della squadra." });
    }
  }

  // 4 · Formations per match.
  if (on("formazioni")) {
    // Matches with an ESPN sheet, and linked matches with tracking but no sheet (anonymous shapes).
    const shapesOf = (m: ReportMatch) => (m.project_id ? computed?.shapes[m.project_id] : undefined);
    const linked = doc.matches.map((m, mi) => ({ m, mi })).filter(({ m }) => starters(m.sheet).length >= MIN_STARTERS || shapesOf(m)?.anonymous);
    const sheetOf = (m: ReportMatch): MatchSheet => {
      const home = m.venue === "trasferta" ? m.opponent : doc.team;
      return m.sheet ?? { home, away: home === doc.team ? m.opponent : doc.team, side: m.side ?? "home", formation: "", opp_formation: "", players: [], opponents: [], subs: [], goals: [] };
    };
    const coachText = coach ? ` - All. ${shortName(coach)}` : "";
    const heading = (m: ReportMatch): ReportBlock[] => {
      const sheet = sheetOf(m);
      const hg = m.venue === "casa" ? m.goals_for : m.goals_against;
      const ag = m.venue === "casa" ? m.goals_against : m.goals_for;
      return [
        { type: "band", text: `${sheet.home} – ${sheet.away}${hg != null && ag != null ? ` ${hg}-${ag}` : ""}` },
        { type: "subheading", text: [`${doc.league || n?.competition || ""}${m.matchday ? ` – ${matchdayText(m.matchday, false)}` : ""} (${dateIt(m.date)})`, sheet.formation ? `S.d.g.: 1-${sheet.formation}${coachText}` : "senza distinta: giocatori senza nome, moduli letti dalla pre-analisi"].join(" - ") },
      ];
    };
    const scorers = (m: ReportMatch): ReportBlock[] => {
      const sc = scorersLine(sheetOf(m));
      return sc ? [{ type: "fields", items: [{ label: "Marcatori", text: sc }] }] : [];
    };
    const subLine = (s: { in: string; out: string }) => `${shortName(s.in)} → ${shortName(s.out)}`;
    const analysed = linked.filter(({ m }) => shapesOf(m)?.analysed);
    const plain = linked.filter(({ m }) => !shapesOf(m)?.analysed);
    let first = true;
    const open = () => {
      out.push({ type: "pagebreak" });
      if (first) out.push(title("formazioni"));
      first = false;
    };
    // First of all the last line-ups together: formations, places, what changed from one match to the next.
    const rows = lineupRows(doc.matches);
    if (rows.length) {
      open();
      out.push({ type: "subheading", text: `Ultime formazioni: moduli e disposizioni (${rows.length} gar${rows.length === 1 ? "a" : "e"})` });
      out.push({
        type: "table", style: "model", size: 8, ref: "field:formazioni:moduli",
        columns: ["Data", "Partita", "Ris.", "Modulo", "Avversario", "Novità nell'undici rispetto alla gara prima"],
        widths: [0.1, 0.25, 0.08, 0.11, 0.11, 0.35], align: ["center", "left", "center", "center", "center", "left"], bold: [3],
        rows: rows.map((r) => {
          const m = doc.matches[r.index];
          return [
            dateIt(m.date), `${m.opponent}${m.venue ? ` (${m.venue})` : ""}`, `${score(m)} ${m.result}`.trim(), r.formation ? `1-${r.formation}` : "–", r.oppFormation ? `1-${r.oppFormation}` : "–",
            r.changes == null ? "–" : r.changes.length ? `${r.changes.length}: ${r.changes.join(", ")}` : "stesso undici",
          ];
        }),
      });
      const used = rows.map((r) => r.formation).filter(Boolean);
      const always = alwaysStarters(doc.matches);
      const summary = [
        ...(used.length ? [{ label: "Moduli usati", text: formationsText(used) }, { label: "Linea difensiva", text: backLines(used) }] : []),
        ...(always.length ? [{ label: "Sempre titolari", text: always.join(", ") }] : []),
      ];
      if (summary.length) out.push({ type: "fields", items: summary });
      out.push(...comment(doc, "formazioni"));
      const minis = rows.flatMap((r) => (images[`mini:${r.index}`] ? [{ src: images[`mini:${r.index}`]! }] : []));
      for (let k = 0; k < minis.length; k += 3) {
        const line = minis.slice(k, k + 3);
        out.push({ type: "images", items: line, width: line.length / 3, max_height: MINI_H });
      }
      out.push({ type: "note", text: "Undici iniziali, dalla gara più recente; la squadra attacca verso l'alto. Nella maglia il ruolo del posto, sotto numero e cognome." });
    }
    // With pre-analysis: FP and FNP of every stretch between substitutions, three stretches a page.
    analysed.forEach(({ m, mi }) => {
      const shapes = shapesOf(m)!;
      open();
      out.push(...heading(m));
      const SHAPE_H = shapeHeight(shapes.stretches.length);
      const widths = SHAPE_H > 70 ? [0.37, 0.37, 0.26] : [0.31, 0.31, 0.38];
      shapes.stretches.forEach((st, si) => {
        const fp = images[`fp:${mi}:${si}`];
        const fnp = images[`fnp:${mi}:${si}`];
        const read = [st.fp ? `FP ${st.fp.formation} (${mins(st.fp.seconds)} misurati)` : "", st.fnp ? `FNP ${st.fnp.formation} (${mins(st.fnp.seconds)} misurati)` : ""].filter(Boolean).join("\n");
        const named = [...(st.fp?.players ?? []), ...(st.fnp?.players ?? [])].filter((p) => p.stable).length;
        const places = [...(st.fp?.players ?? []), ...(st.fnp?.players ?? [])].filter((p) => p.stable != null).length;
        const side: ReportBlock[] = [
          ...(st.subs.length
            ? [{ type: "paragraph" as const, text: `${st.subs[0].minute.replace(/'/g, "")}°\n${st.subs.map(subLine).join("\n")}` }]
            : [{ type: "paragraph" as const, text: "Undici iniziale" }]),
          ...(read ? [{ type: "note" as const, text: `Moduli letti dalle posizioni medie:\n${read}` }] : []),
          ...(si === 0 ? [{ type: "note" as const, text: `Posizioni medie per posto: ogni maglia è un posto della formazione, col suo ruolo. Numero e cognome solo dove il posto è stabilmente di un giocatore${places ? ` (qui ${named} su ${places})` : ""}.` }] : []),
        ];
        out.push({
          type: "columns", widths, border: true, valign: "middle", backgrounds: [null, null, "#eaf4fa"],
          items: [
            fp ? [{ type: "image", src: fp, max_height: SHAPE_H }] : [{ type: "note", text: "FP: dati insufficienti" }],
            fnp ? [{ type: "image", src: fnp, max_height: SHAPE_H }] : [{ type: "note", text: "FNP: dati insufficienti" }],
            side,
          ],
        });
      });
      out.push(...scorers(m));
    });
    // Without pre-analysis: how the team started and how it ended, one match under the other, two a page.
    plain.forEach(({ m, mi }, k) => {
      if (k % 2 === 0) open();
      const sheet = sheetOf(m);
      const own = sheet.subs.filter((s) => s.side === sheet.side);
      const start = images[`lineup:${mi}`];
      const end = images[`lineup_end:${mi}`];
      out.push(...heading(m), {
        type: "columns", border: true, valign: "middle", ref: `field:formazioni:match-${mi}`,
        ...(end ? { widths: [0.37, 0.37, 0.26], backgrounds: [null, null, "#eaf4fa"] } : { widths: [0.37, 0.63], backgrounds: [null, "#eaf4fa"] }),
        items: [
          [start ? { type: "image", src: start, max_height: LINEUP_H } : { type: "note", text: "Formazione non disponibile" }],
          ...(end ? [[{ type: "image" as const, src: end, max_height: LINEUP_H }]] : []),
          [
            { type: "fields", items: [
              ...(sheet.formation ? [{ label: "Modulo", text: `1-${sheet.formation}` }] : []),
              ...(sheet.opp_formation ? [{ label: "Modulo avversario", text: `1-${sheet.opp_formation}` }] : []),
              ...(own.length ? [{ label: "Cambi", text: own.map((s) => `${s.minute.replace(/'/g, "")}° ${subLine(s)}`).join("\n") }] : []),
            ] },
            { type: "note", text: `Fonte: ${sourceLabel(sheet)}${m.project_id ? ", gara senza pre-analisi AI" : ""}.${own.length ? " Nei cambi: chi entra → chi esce. A fine gara chi entra è disegnato al posto di chi esce (riquadro rosso): il modulo è quello iniziale." : ""}` },
          ],
        ],
      }, ...scorers(m));
    });
    if (linked.length) {
      if (!rows.length) out.push(...comment(doc, "formazioni"));
      if (analysed.length) out.push({ type: "note", text: "FP = fase di possesso, FNP = fase di non possesso. Posizioni medie per posto, dalla pre-analisi, nel tratto tra un cambio e l'altro: la pre-analisi vede posizioni, non giocatori, quindi ogni maglia è un posto della formazione ESPN di quel tratto (con il ruolo: P, DC, TS/TD, ES/ED, MED, CC, TRQ, AS/AD, ATT) e porta numero e cognome solo dove il posto resta stabilmente dello stesso giocatore. I pallini scuri sono gli avversari, il riquadro rosso un subentrato. I moduli sono letti dalle linee delle posizioni medie." });
    } else {
      out.push({ type: "pagebreak" }, title("formazioni"), { type: "note", text: "Nessuna formazione: carica le ultime 5 partite da ESPN, collega le gare o scrivi gli undici in «Formazioni»." });
    }
  }

  // 5 · Set pieces.
  if (on("inattive")) {
    const start = out.length;
    let printed = 0;
    out.push({ type: "pagebreak" }, title("inattive"));
    if (images.corner_left || images.corner_right) {
      out.push({ type: "subheading", text: "Corner a favore: zone di battuta" });
      const pic = (src: string | undefined, side: string): ReportBlock[] => (src ? [{ type: "image", src, max_height: WIDE_MAP_H + 10 }] : [{ type: "note", text: `Nessun corner ${side} letto.` }]);
      out.push({ type: "columns", widths: [0.5, 0.5], valign: "middle", items: [pic(images.corner_left, "da sinistra"), pic(images.corner_right, "da destra")] });
    }
    if (setPieces) {
      const left = setPieceBlocks(setPieces.for, "for");
      const right = setPieceBlocks(setPieces.against, "against");
      printed = left.length + right.length;
      const favore = [...left, ...comment(doc, "inattive_favore")];
      const contro = [...right, ...comment(doc, "inattive_contro")];
      const sides: ReportBlock[][] = [
        ...(favore.length ? [[{ type: "heading" as const, text: "A FAVORE" }, ...favore]] : []),
        ...(contro.length ? [[{ type: "heading" as const, text: "CONTRO" }, ...contro]] : []),
      ];
      if (sides.length) out.push({ type: "columns", widths: sides.map(() => 1 / sides.length), border: true, items: sides });
      out.push({ type: "note", text: safe && !doc.set_pieces
        ? "Battitori dai giocatori indicati sui tag, rigoristi dai gol su rigore ESPN. Solo dati sicuri: i numeri stimati dalla pre-analisi (giocatori in area, marcatura) e i saltatori suggeriti dalle altezze restano fuori."
        : "Numeri dalla pre-analisi sulle palle inattive taggate (media dei giocatori in area e al limite, marcatura letta dal movimento dei difensori) e dai tag; saltatori suggeriti dalle altezze della rosa: stime, tutto modificabile." });
    }
    // A short section (no corner maps, few lines: in safe mode often the penalty taker alone) follows the last
    // match on its page when there is room, rather than a page of its own.
    if (!images.corner_left && !images.corner_right && printed <= SHORT_SET_PIECES) out[start] = { type: "pagebreak", room: SHORT_SECTION_MM };
  }
  // 7 · The clips of the video (R2): a card per number of the montage, two a page, never split.
  if (on("clip")) {
    out.push({ type: "pagebreak" }, title("clip"),
      { type: "note", text: "Ogni scheda ha lo stesso numero e lo stesso titolo della clip nel video; il minuto è quello della partita, «video» il punto del montaggio in cui inizia." },
      ...clipBlocks(doc, clips ?? [], placeholders));
  }
  // 8 · Key moments (F10b): the freezes chosen in the Montaggio, two a page, a moment never split.
  if (on("momenti")) out.push({ type: "pagebreak" }, title("momenti"), ...momentBlocks(doc.moments ?? []));
  if (doc.notes?.trim()) out.push({ type: "subheading", text: "Note dell'analista" }, { type: "paragraph", text: doc.notes, ref: "field:note:notes" });
  else if (placeholders) out.push({ type: "comment", text: "Note dell'analista: clic per scriverle", ref: "field:note:notes", placeholder: true });
  const sources = [...new Set([...(doc.sources ?? []), ...(doc.squad_info?.sources ?? [])])];
  out.push({ type: "note", text: `Report del ${dateIt(today)}. Fonti: ${sources.join(", ") || "–"}${z?.analysed ? `; video: ${z.analysed} gar${z.analysed === 1 ? "a" : "e"} con pre-analisi AI` : ""}.${Object.keys(doc.comments ?? {}).length && doc.summary_at ? " Commenti proposti da Claude (Anthropic) e rivisti dall'analista." : ""}` });
  return out;
}

/** Height of a moment's pictures (mm): the freeze at 60% and the top-down view at 40% of the page, side by side. */
export const MOMENT_H = 52;
export const MOMENT_ALONE_H = 95;
export const OBSERVATION_PLACEHOLDER = "Osservazione: clic per scriverla";
export const IMPLICATION_PLACEHOLDER = "Implicazione: clic per scriverla";

/** «Costruzione bassa · 30' · 0–0». */
export const momentHeading = (m: ReportMoment): string => [m.title.trim() || "Momento", m.minute, m.score ?? ""].filter(Boolean).join(" · ");

/** The moments in the order they are, a header row before those of each match; each moment one block that never splits. */
export function momentBlocks(moments: ReportMoment[]): ReportBlock[] {
  const out: ReportBlock[] = [];
  moments.forEach((m, k) => {
    const first = k === 0 || moments[k - 1].project_id !== m.project_id || moments[k - 1].date !== m.date;
    const pictures: ReportBlock = m.field
      ? { type: "columns", widths: [0.6, 0.4], valign: "middle", items: [
          [{ type: "image", report_file: m.still, max_height: MOMENT_H }],
          [{ type: "image", report_file: m.field, max_height: MOMENT_H }],
        ] }
      : { type: "image", report_file: m.still, max_height: MOMENT_ALONE_H };
    const observation = m.observation.trim();
    const implication = m.implication.trim();
    const words: ReportBlock[] = [
      ...(observation ? [{ type: "paragraph" as const, text: observation }] : placeholders ? [{ type: "comment" as const, text: OBSERVATION_PLACEHOLDER, placeholder: true }] : []),
      ...(implication ? [{ type: "paragraph" as const, text: implication, bold: true }] : placeholders ? [{ type: "comment" as const, text: IMPLICATION_PLACEHOLDER, placeholder: true }] : []),
    ];
    out.push({
      type: "box", keep: true, border: false, ref: `moment:${m.id}`,
      items: [
        ...(first ? [{ type: "band" as const, text: [m.match, dateIt(m.date)].filter(Boolean).join(" · ") }] : []),
        { type: "subheading", text: momentHeading(m) },
        pictures,
        ...(words.length ? [{ type: "box" as const, items: words }] : []),
      ],
    });
  });
  return out;
}

const cells = (g: { counts: number[][] }) => g.counts.map((r) => r.join(" ")).join(" / ");

/** What Claude receives for the comments: counts by zone, squad and matches, in Italian, nothing else. */
export function facts(doc: ReportDoc, computed: Computed | null): Record<string, unknown> {
  const z = computed?.zones;
  const squad = (doc.squad ?? []).filter((r) => !r.hidden);
  const zone = (c: Collected<{ x: number; y: number }>, g: { xs: number[]; ys: number[] }) =>
    c.items.length ? { episodi: c.items.length, griglia_righe_dal_basso: cells(grid(c.items, g)), lati: lanes(c.items) } : "nessun dato";
  return {
    squadra: doc.team,
    prossima_partita: doc.next ? `${doc.next.home} – ${doc.next.away}, ${doc.next.date}` : undefined,
    allenatore: doc.cover?.coach || doc.squad_info?.coach || undefined,
    partite: doc.matches.map((m) => ({
      data: m.date, avversario: m.opponent, campo: m.venue, risultato: `${score(m)} ${m.result}`.trim(), modulo: m.sheet?.formation || m.formation || undefined,
      marcatori: m.sheet ? scorersLine(m.sheet) : undefined,
      undici: m.sheet ? starters(m.sheet).map((p) => p.name).filter(Boolean) : undefined,
      cambi: m.sheet?.subs.filter((s) => s.side === m.sheet!.side).map((s) => `${s.minute} ${s.in} per ${s.out}`),
      moduli_letti_dal_video: m.project_id && computed?.shapes[m.project_id]?.stretches.map((st) => ({ dal: st.from, fp: st.fp?.formation, fnp: st.fnp?.formation })),
    })),
    rosa: squad.slice(0, 26).map((r) => ({ nome: r.name, numero: r.number, ruolo: r.role, eta: r.age, altezza: r.height, piede: r.foot || undefined, presenze: r.apps, minuti: r.minutes, gol: r.goals, assist: r.assists, tiri: r.shots })),
    probabile_formazione: doc.overview?.formation ? `1-${doc.overview.formation}` : undefined,
    assenze: [doc.overview?.injured, doc.overview?.suspended, doc.overview?.doubts].some(Boolean)
      ? { infortunati: doc.overview?.injured, squalificati: doc.overview?.suspended, dubbi: doc.overview?.doubts } : undefined,
    analisi_dati: z
      ? {
          partite_con_dati: z.matches, con_pre_analisi: z.analysed,
          nota_zone: "griglie dal basso (porta propria) verso l'alto; colonne da sinistra a destra della squadra; nelle concesse le zone sono dal punto di vista degli avversari",
          costruzione_primo_passaggio: zone(z.team.buildUp, BUILD_GRID),
          ingressi_area_partenza: zone(z.team.entries, ATTACK_GRID),
          cross_partenza: zone({ ...z.team.crosses, items: z.team.crosses.items.map((c) => c.from) }, ATTACK_GRID),
          cross_arrivo: zone({ ...z.team.crosses, items: z.team.crosses.items.flatMap((c) => (c.to ? [c.to] : [])) }, BOX_GRID),
          recuperi_alti: { totale: z.team.recoveries.items.length, seguiti_da_tiro: z.team.recoveries.items.filter((r) => r.shot).length },
          ingressi_concessi: zone(z.conceded.entries, ATTACK_GRID),
          cross_concessi: zone({ ...z.conceded.crosses, items: z.conceded.crosses.items.map((c) => c.from) }, ATTACK_GRID),
        }
      : "nessuna partita collegata",
    assetto_medio_m: computed?.metrics?.values,
    palle_inattive: computed?.setPlays.plays.length ? { letti: computed.setPlays.plays.length, a_favore: computed.setPlays.plays.filter((p) => p.own).length } : undefined,
    risultati_e_numeri: ((n) => (hasNumbers(n) ? numbersFacts(n) : undefined))(teamNumbers(doc.matches)),
    note_dell_analista: doc.notes || undefined,
  };
}

const SCORERS_SHOWN = 9;
/** Set pieces printing at most these many blocks, and the room they need below the last match. */
const SHORT_SET_PIECES = 6;
const SHORT_SECTION_MM = 90;

/** "ultime 5 partite fino al 18/12/2026". */
function reportSpan(doc: ReportDoc): string {
  const played = doc.matches.filter((m) => m.goals_for != null && m.goals_against != null);
  if (!played.length) return "";
  const last = played.map((m) => m.date).sort().at(-1) as string;
  return `ultime ${played.length} partit${played.length === 1 ? "a" : "e"} fino al ${dateIt(last)}`;
}

/** "Mer 6 gen": the next match in the header, short. */
function shortDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${DAYS[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** The sources in the footer of every page: what the report is made of, said once. */
function reportSources(doc: ReportDoc, safe: boolean): string {
  const list = [...new Set([...(doc.sources ?? []), ...(doc.squad_info?.sources ?? [])])].filter(Boolean);
  const own = doc.matches.some((m) => m.project_id) ? ["tag dell'analista"] : [];
  return [...(list.length ? list : ["ESPN"]), ...own].join(", ") + (safe ? " · solo dati sicuri" : " · con stime dalla pre-analisi");
}

/** «Risultati e numeri» (R1): form, figures per match against the opponents, when and how the goals came. */
export function numberBlocks(doc: ReportDoc, words: ReportBlock[]): ReportBlock[] {
  const n = teamNumbers(doc.matches);
  if (!hasNumbers(n)) return words;
  const out: ReportBlock[] = [];
  out.push({ type: "subheading", text: `Forma · ultime ${n.form.length}` });
  out.push({
    type: "form", ref: "section:numeri",
    items: n.form.map((m) => ({ result: m.result || "", score: `${m.goals_for}–${m.goals_against}`, opponent: m.opponent.replace(/^AS /, ""), venue: m.venue === "casa" ? "C" : m.venue === "trasferta" ? "T" : "", date: dateIt(m.date).slice(0, 5) })),
  });
  const formations = doc.matches.map((m) => m.sheet?.formation || m.formation || "").filter(Boolean);
  const top = formations.length ? formationsText(formations).split(",")[0].trim() : "";
  out.push({
    type: "kpis",
    items: [
      { value: String(n.points), label: `punti su ${n.form.length * 3}` },
      { value: String(n.goalsFor), label: "gol fatti" },
      { value: String(n.goalsAgainst), label: "gol subiti" },
      ...(top ? [{ value: top.replace(/\s*\(.*$/, ""), label: `modulo${/\((\d+)\)/.exec(top) ? ` (${/\((\d+)\)/.exec(top)![1]} su ${formations.length})` : ""}` }] : []),
    ],
  });
  const left: ReportBlock[] = [
    { type: "subheading", text: "Media a partita" },
    { type: "compare", team: doc.team, opponents: "Avversari", rows: n.comparisons.map((c) => ({ label: c.label, team: figure(c.team, c.decimals), opponents: figure(c.opponents, c.decimals), a: c.team, b: c.opponents })) },
  ];
  const right: ReportBlock[] = [];
  if (n.bandMatches) {
    right.push({ type: "subheading", text: "Gol per fascia di minuti" });
    right.push({ type: "bars", labels: BAND_LABELS, series: [{ label: "Fatti", values: n.bands.map((b) => b.scored) }, { label: "Subiti", values: n.bands.map((b) => b.conceded) }] });
    if (n.how.length) {
      right.push({ type: "subheading", text: "Come nascono i gol" });
      right.push({ type: "table", style: "plain", size: 8.5, columns: [], widths: [0.82, 0.18], align: ["left", "right"], rows: n.how.map((h) => [h.label, String(h.count)]) });
    }
    if (n.bandMatches < n.form.length) right.push({ type: "note", text: `Minuti dei gol letti in ${n.bandMatches} partite su ${n.form.length}.` });
  }
  if (n.scorers.length) {
    right.push({ type: "subheading", text: "Marcatori" });
    right.push({ type: "table", style: "plain", size: 8.5, columns: [], widths: [0.82, 0.18], align: ["left", "right"], rows: [
      ...n.scorers.slice(0, SCORERS_SHOWN).map((p) => [p.name, String(p.goals)]),
      // All the goals add up: the rest in one line rather than a list that stops short.
      ...(n.scorers.length > SCORERS_SHOWN ? [[`Altri ${n.scorers.length - SCORERS_SHOWN} giocatori`, String(n.scorers.slice(SCORERS_SHOWN).reduce((a, p) => a + p.goals, 0))]] : []),
    ] });
  }
  out.push(...sideBySide(left, right, [0.55, 0.45]));
  const rows = n.form.slice().reverse();
  const byDate = new Map(doc.matches.map((m) => [m.date, m]));
  const box = (m: ReportMatch | undefined, k: "possesso" | "tiri" | "tiri_in_porta" | "corner") => {
    const a = m?.box_for?.[k];
    const b = m?.box_against?.[k];
    if (a == null) return "–";
    return k === "possesso" ? `${Math.round(a)}%` : `${Math.round(a)}-${b == null ? "–" : Math.round(b)}`;
  };
  out.push({ type: "subheading", text: "Partita per partita" });
  out.push({
    type: "table", style: "model", size: 8.5,
    columns: ["Data", "Avversario", "Ris.", "Modulo", "Poss.", "Tiri", "In porta", "Corner"],
    widths: [0.1, 0.26, 0.1, 0.12, 0.1, 0.11, 0.11, 0.1], align: ["left", "left", "center", "center", "right", "right", "right", "right"],
    rows: rows.map((f) => {
      const m = byDate.get(f.date);
      return [dateIt(f.date).slice(0, 5), `${f.opponent}${f.venue ? ` (${f.venue === "casa" ? "C" : "T"})` : ""}`, `${f.result} ${f.goals_for}-${f.goals_against}`.trim(), m?.sheet?.formation || m?.formation || "–", box(m, "possesso"), box(m, "tiri"), box(m, "tiri_in_porta"), box(m, "corner")];
    }),
  });
  out.push(...words);
  out.push({ type: "note", text: `Fonte: ESPN (risultati, statistiche di squadra, marcatori e minuti dei gol), ${doc.league || "campionato"}. Tiri e corner: squadra-avversari.` });
  return out;
}
