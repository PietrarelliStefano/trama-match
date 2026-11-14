/**
 * The team report on the analyst's model: from the document (what the analyst edits), what was computed from
 * the linked matches (compute.ts) and the pictures (pitchDraw.ts) to (1) the blocks of the preview and the PDF,
 * section by section, and (2) the facts sent to Claude for the comments.
 */
import type { MatchSheet, ReportBlock, ReportDoc, ReportMatch, SetPieceItem, SquadRow } from "../api/types";
import { shortName } from "../analysis/lineupLayout";
import { METRIC_INFO, METRICS } from "../ai/teamMetrics";
import type { Computed } from "./compute";
import { SECTIONS, seasonOf } from "./model";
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
  return [...counts].sort((a, b) => b[1] - a[1]).map(([f, n]) => (list.length > 1 ? `${f} (${n})` : f)).join(", ");
}

/** Comment boxes of the report (ids shared with engine/matchmind/claude.py SECTIONS), with the block they follow. */
export const COMMENT_BLOCKS: { id: string; label: string; section: (typeof SECTIONS)[number]["id"] }[] = [
  { id: "rosa", label: "Rosa", section: "rosa" },
  { id: "overview", label: "Team overview", section: "overview" },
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
  return {
    type: "table", style: "model", numbered: true, size: 8,
    columns: ["#", "Giocatori", "Nato il", "Naz", "Altezza", "Piede", "Pres", "Goal", "Min", "Tiri p90", "Assist p90", "Falli sub. p90"],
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
}

function comment(doc: ReportDoc, id: string): ReportBlock[] {
  const text = doc.comments?.[id]?.trim();
  return text ? [{ type: "comment", text }] : [];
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

function pictureRow(images: (string | undefined)[], captions: string[], text: ReportBlock[]): ReportBlock[] {
  const pics = images.map((src, k) => (src ? { src, caption: captions[k] } : null)).filter((x): x is { src: string; caption: string } => !!x);
  if (!pics.length) return text;
  if (pics.length === 1) {
    return [{ type: "columns", widths: [0.44, 0.56], valign: "middle", items: [[{ type: "image", src: pics[0].src, caption: pics[0].caption }], text.length ? text : [{ type: "spacer", height: 1 }]] }];
  }
  return [{ type: "images", items: pics }, ...text];
}

/** Matchday in words: "12ª Giornata". */
export const matchdayText = (n: number | null | undefined, capital = true) => (n ? `${n}ª ${capital ? "Giornata" : "giornata"}` : "");

/** Section title: "1 - La Rosa – 2026-27". */
function sectionTitle(id: (typeof SECTIONS)[number]["id"], suffix = ""): ReportBlock {
  const s = SECTIONS.find((x) => x.id === id)!;
  return { type: "section", text: `${s.number} - ${s.title.toUpperCase()}${suffix ? ` – ${suffix}` : ""}`, color: s.color };
}

/** "Marcatori: 27° Hermoso (R), 30° a.g. Walukiewicz (R)…". */
export function scorersLine(sheet: MatchSheet): string {
  // One letter per team, as the model: the initial of the longest word ("AS Roma" → R).
  const tag = (name: string) => (name.split(/\s+/).sort((a, b) => b.length - a.length)[0] ?? "?").charAt(0).toUpperCase();
  const initial = (side: string) => tag(side === "home" ? sheet.home : sheet.away);
  return sheet.goals
    .map((g) => {
      const scorerSide = g.own ? (g.side === "home" ? "away" : "home") : g.side;
      const minute = g.minute.replace(/'/g, "").replace(/\+/, "+");
      return `${minute}° ${g.own ? "a.g. " : ""}${shortName(g.player)}${g.penalty ? " [r]" : ""} (${initial(scorerSide || g.side)})`;
    })
    .join(", ");
}

function setPieceBlocks(items: SetPieceItem[]): ReportBlock[] {
  const out: ReportBlock[] = [];
  for (const it of items) {
    if (it.kind === "text") {
      if (!it.text.trim()) continue;
      out.push({ type: "fields", items: [{ label: it.title, text: it.text }] });
    } else {
      if (!it.rows.some((r) => r.cells.some((c) => c.trim()))) continue;
      out.push({ type: "subheading", text: it.title });
      out.push({
        type: "table", style: "grid", size: 8,
        columns: ["", ...it.columns],
        widths: [0.46, ...it.columns.map(() => 0.54 / it.columns.length)],
        rows: it.rows.map((r) => [r.label, ...r.cells]),
        shade: it.rows.map((r) => [null, ...r.cells.map(() => "#f6e3e3")]),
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

export function blocks({ doc, computed, images, setPieces, today }: ComposeInput): ReportBlock[] {
  const on = (id: (typeof SECTIONS)[number]["id"]) => doc.sections?.[id] !== false;
  const n = doc.next;
  const season = doc.cover?.season || seasonOf(n?.date || doc.until || today);
  const colour = doc.cover?.color || doc.squad_info?.color || "#123a5a";
  const coach = doc.cover?.coach || doc.squad_info?.coach || "";
  const out: ReportBlock[] = [];
  // Header band of every page: the next match, else the team alone.
  out.push({
    type: "header",
    home: n ? n.home : doc.team, away: n ? n.away : "",
    ...(n ? { home_logo: images.home_logo, away_logo: images.away_logo, home_color: n.team_is_home ? colour : n.home_color || "", away_color: n.team_is_home ? n.away_color || "" : colour } : { home_logo: images.logo, home_color: colour }),
    lines: headerLines(doc),
  });
  out.push({
    type: "cover", title: "Team Report", matchday: matchdayText(n?.matchday), season: season ? `Stagione ${season}` : "",
    competition: n?.competition || doc.league || "", ...(images.logo ? { logo: images.logo } : {}), team: doc.team, color: colour,
    coach: coach ? coach.replace(/(\S+)$/, (s) => s.toUpperCase()) : "",
    when: n ? `${longDay(n.date)}${n.time ? ` – h.${n.time.replace(":", ".")}` : ""}` : "",
    stadium: n ? [n.stadium ? `Stadio «${n.stadium}»` : "", n.city].filter(Boolean).join(", ") : "",
    sections: SECTIONS.filter((s) => on(s.id)).map((s) => ({ label: `${s.number} – ${s.label.toUpperCase()}`, color: s.color })),
  });

  // 1 · Squad and figures.
  const squad = doc.squad ?? [];
  if (on("rosa")) {
    out.push(sectionTitle("rosa", season));
    if (squad.length) {
      out.push(squadTable(squad, n?.date || today));
      const info = doc.squad_info;
      out.push({ type: "note", text: `Presenze, gol, minuti e valori per 90' nel campionato${info?.season_matches ? ` (${info.season_matches} partite)` : ""}; per 90' solo con almeno 90 minuti. Fonti: ${(info?.sources ?? ["ESPN"]).join(", ")}.` });
    } else {
      out.push({ type: "note", text: "Rosa non caricata: «Carica da ESPN» nella pagina Report, oppure aggiungi i giocatori a mano nel pannello Rosa." });
    }
    out.push(...comment(doc, "rosa"));
  }

  // 2 · Team overview.
  if (on("overview")) {
    out.push({ type: "pagebreak" }, sectionTitle("overview"));
    const ov = doc.overview!;
    const formations = doc.matches.map((m) => m.sheet?.formation || m.formation || "").filter(Boolean);
    out.push({
      type: "columns", widths: [0.32, 0.68], border: true,
      items: [
        [{ type: "fields", items: [{ label: "Allenatore", text: coach || "–" }, { label: "Sistema", text: ov.formation ? `1-${ov.formation}` : "–" }, ...(formations.length ? [{ label: "Moduli (ultime gare)", text: formationsText(formations) }] : [])] }],
        comment(doc, "overview").length ? comment(doc, "overview") : [{ type: "spacer", height: 12 }],
      ],
    });
    if (images.overview) out.push({ type: "image", src: images.overview, width: 0.86 });
    else out.push({ type: "note", text: "Probabile formazione: servono le distinte ESPN delle partite (Carica le ultime 5)." });
    out.push({ type: "fields", items: [{ label: "Infortunati", text: ov.injured }, { label: "Squalificati", text: ov.suspended }, { label: "Dubbi", text: ov.doubts }] });
  }

  // 3 · Data analysis.
  const z = computed?.zones;
  if (on("dati")) {
    out.push({ type: "pagebreak" }, sectionTitle("dati"), { type: "band", text: "Fase offensiva" });
    const none = { type: "note" as const, text: "Nessun dato: collega le partite a gare di MatchMind con tag o pre-analisi." };
    if (!z || !z.matches) out.push(none);
    if (z) {
      out.push({ type: "subheading", text: "Costruzione dal basso: dove finisce il primo passaggio" });
      out.push(...pictureRow([images.build], [""], [...(z.team.buildUp.items.length ? [{ type: "note" as const, text: stats(z.team.buildUp) }] : []), ...comment(doc, "costruzione")]));
      out.push({ type: "subheading", text: "Ingressi in area: da dove partono" });
      const modes = new Map<string, number>();
      for (const e of z.team.entries.items) if (e.mode) modes.set(e.mode, (modes.get(e.mode) ?? 0) + 1);
      const modeText = modes.size ? ` Modo: ${[...modes].map(([m, k]) => `${m === "passaggio" ? "passaggio" : m === "conduzione" ? "conduzione" : "cross"} ${k}`).join(", ")}.` : "";
      out.push(...pictureRow([images.entries], [""], [...(z.team.entries.items.length ? [{ type: "note" as const, text: stats(z.team.entries) + modeText }] : []), ...comment(doc, "ingressi_area")]));
      out.push({ type: "subheading", text: "Cross: zone di partenza e di arrivo" });
      out.push(...pictureRow([images.cross_start, images.cross_end], ["Partenza", "Arrivo"], [...(z.team.crosses.items.length ? [{ type: "note" as const, text: stats(z.team.crosses) }] : []), ...comment(doc, "cross")]));
      out.push({ type: "subheading", text: "Posizione dei recuperi alti" });
      const shots = z.team.recoveries.items.filter((r) => r.shot).length;
      out.push(...pictureRow([images.recoveries], [""], [...(z.team.recoveries.items.length ? [{ type: "note" as const, text: `${stats(z.team.recoveries, false)}. Recuperi a meno di 40 m dalla porta avversaria: ${z.team.recoveries.items.length}, seguiti da un tiro entro 15 s: ${shots} (${z.matches} partite).` }] : []), ...comment(doc, "recuperi")]));
    }
    const mt = computed?.metrics;
    if (mt) {
      out.push({ type: "subheading", text: "Assetto medio (dalla pre-analisi)" });
      out.push({
        type: "table", style: "model", size: 8.5,
        columns: ["Fase", ...METRICS.map((k) => `${METRIC_INFO[k].label} (m)`)],
        widths: [0.2, ...METRICS.map(() => 0.8 / METRICS.length)],
        rows: (["in", "out"] as const).map((ph) => [ph === "in" ? "FP (in possesso)" : "FNP (non possesso)", ...METRICS.map((k) => num(mt.values[ph][k], 1))]),
      });
      out.push({ type: "note", text: `Media pesata su ${mt.matches} partit${mt.matches === 1 ? "a" : "e"} con pre-analisi (${Math.round(mt.seconds.in / 60)}' in possesso, ${Math.round(mt.seconds.out / 60)}' in non possesso misurati).` });
      out.push(...comment(doc, "assetto"));
    }
    if (z) {
      out.push({ type: "band", text: "Fase difensiva" });
      out.push({ type: "subheading", text: "Progressione concessa: partenza e arrivo dell'azione avversaria" });
      out.push(...pictureRow([images.conc_prog_start, images.conc_prog_end], ["Partenza", "Arrivo"], [...(z.conceded.progression.items.length ? [{ type: "note" as const, text: `${sourceText(z.conceded.progression)}: azioni avversarie avanzate di almeno 15 m.` }] : []), ...comment(doc, "progressione_concessa")]));
      out.push({ type: "subheading", text: "Ingressi in area concessi" });
      out.push(...pictureRow([images.conc_entries], [""], [...(z.conceded.entries.items.length ? [{ type: "note" as const, text: stats(z.conceded.entries) }] : []), ...comment(doc, "ingressi_concessi")]));
      out.push({ type: "subheading", text: "Cross concessi" });
      out.push(...pictureRow([images.conc_cross_start, images.conc_cross_end], ["Partenza", "Arrivo"], [...(z.conceded.crosses.items.length ? [{ type: "note" as const, text: stats(z.conceded.crosses) }] : []), ...comment(doc, "cross_concessi")]));
      out.push({ type: "note", text: "Mappe di squadra; la squadra del report attacca verso l'alto, sinistra e destra sono le sue. Nelle mappe concesse gli avversari attaccano verso il basso, verso la porta della squadra." });
    }
  }

  // 4 · Formations per match.
  if (on("formazioni")) {
    // Matches with an ESPN sheet, and linked matches with tracking but no sheet (anonymous shapes).
    const shapesOf = (m: ReportMatch) => (m.project_id ? computed?.shapes[m.project_id] : undefined);
    const linked = doc.matches.map((m, mi) => ({ m, mi })).filter(({ m }) => m.sheet || shapesOf(m)?.anonymous);
    let first = true;
    linked.forEach(({ m, mi }) => {
      const shapes = shapesOf(m);
      const home = m.venue === "trasferta" ? m.opponent : doc.team;
      const sheet: MatchSheet = m.sheet ?? { home, away: home === doc.team ? m.opponent : doc.team, side: m.side ?? "home", formation: "", opp_formation: "", players: [], opponents: [], subs: [], goals: [] };
      out.push({ type: "pagebreak" });
      if (first) out.push(sectionTitle("formazioni"));
      first = false;
      const hg = m.venue === "casa" ? m.goals_for : m.goals_against;
      const ag = m.venue === "casa" ? m.goals_against : m.goals_for;
      out.push({ type: "section", text: `${sheet.home} – ${sheet.away}${hg != null && ag != null ? ` ${hg}-${ag}` : ""}`, color: "#c0262d" });
      const coachText = coach ? ` - All. ${shortName(coach)}` : "";
      out.push({ type: "subheading", text: [`${doc.league || n?.competition || ""}${m.matchday ? ` – ${matchdayText(m.matchday, false)}` : ""} (${dateIt(m.date)})`, sheet.formation ? `S.d.g.: 1-${sheet.formation}${coachText}` : "senza distinta ESPN: giocatori senza nome, moduli letti dalla pre-analisi"].join(" - ") });
      const stretches = shapes?.stretches ?? [];
      if (shapes?.analysed) {
        stretches.forEach((st, si) => {
          const fp = images[`fp:${mi}:${si}`];
          const fnp = images[`fnp:${mi}:${si}`];
          const subs = st.subs.length ? [{ type: "paragraph" as const, text: `${st.subs[0].minute.replace(/'/g, "")}°\n${st.subs.map((s) => `${shortName(s.in)} -> ${shortName(s.out)}`).join("\n")}` }] : [{ type: "spacer" as const, height: 1 }];
          out.push({
            type: "columns", widths: [0.36, 0.36, 0.28], border: true, valign: "middle", backgrounds: [null, null, "#eaf4fa"],
            items: [fp ? [{ type: "image", src: fp }] : [{ type: "note", text: "FP: dati insufficienti" }], fnp ? [{ type: "image", src: fnp }] : [{ type: "note", text: "FNP: dati insufficienti" }], subs],
          });
        });
      } else {
        const lu = images[`lineup:${mi}`];
        out.push({
          type: "columns", widths: [0.42, 0.58], border: true, valign: "middle",
          items: [lu ? [{ type: "image", src: lu }] : [{ type: "note", text: "Formazione non disponibile" }], [
            { type: "note", text: m.project_id ? "Gara senza pre-analisi AI: formazione iniziale ESPN, senza posizioni medie." : "Partita non collegata a una gara di MatchMind: formazione iniziale ESPN." },
            ...(sheet.subs.some((s) => s.side === sheet.side) ? [{ type: "paragraph" as const, text: sheet.subs.filter((s) => s.side === sheet.side).map((s) => `${s.minute.replace(/'/g, "")}° ${shortName(s.in)} -> ${shortName(s.out)}`).join("\n") }] : []),
          ]],
        });
      }
      const sc = scorersLine(sheet);
      if (sc) out.push({ type: "fields", items: [{ label: "Marcatori", text: sc }] });
    });
    if (linked.length) {
      out.push(...comment(doc, "formazioni"));
      out.push({ type: "note", text: "FP = fase di possesso, FNP = fase di non possesso: posizioni medie dalla pre-analisi nel tratto tra un cambio e l'altro, giocatori abbinati ai posti della formazione ESPN di quel tratto; i pallini scuri sono gli avversari. Riquadro rosso = subentrato." });
    } else {
      out.push({ type: "pagebreak" }, sectionTitle("formazioni"), { type: "note", text: "Nessuna distinta ESPN: carica le ultime 5 partite da ESPN." });
    }
  }

  // 5 · Set pieces.
  if (on("inattive")) {
    out.push({ type: "pagebreak" }, sectionTitle("inattive"));
    if (images.corner_left || images.corner_right) {
      out.push({ type: "subheading", text: "Corner a favore: zone di battuta" });
      const pic = (src: string | undefined, side: string): ReportBlock[] => (src ? [{ type: "image", src }] : [{ type: "note", text: `Nessun corner ${side} letto.` }]);
      out.push({ type: "columns", widths: [0.5, 0.5], items: [pic(images.corner_left, "da sinistra"), pic(images.corner_right, "da destra")] });
    }
    if (setPieces) {
      const left = setPieceBlocks(setPieces.for);
      const right = setPieceBlocks(setPieces.against);
      out.push({
        type: "columns", widths: [0.5, 0.5], border: true,
        items: [
          [{ type: "heading", text: "A FAVORE" }, ...(left.length ? left : [{ type: "note" as const, text: "Nessun dato" }]), ...comment(doc, "inattive_favore")],
          [{ type: "heading", text: "CONTRO" }, ...(right.length ? right : [{ type: "note" as const, text: "Nessun dato" }]), ...comment(doc, "inattive_contro")],
        ],
      });
      out.push({ type: "note", text: "Numeri dalla pre-analisi sulle palle inattive taggate (media dei giocatori in area e al limite, marcatura letta dal movimento dei difensori) e dai tag; saltatori suggeriti dalle altezze della rosa. Tutto modificabile." });
    }
  }
  if (doc.notes?.trim()) out.push({ type: "subheading", text: "Note dell'analista" }, { type: "paragraph", text: doc.notes });
  const sources = [...new Set([...(doc.sources ?? []), ...(doc.squad_info?.sources ?? [])])];
  out.push({ type: "note", text: `Report del ${dateIt(today)}. Fonti: ${sources.join(", ") || "–"}${z?.analysed ? `; video: ${z.analysed} gar${z.analysed === 1 ? "a" : "e"} con pre-analisi AI` : ""}.${Object.keys(doc.comments ?? {}).length && doc.summary_at ? " Commenti proposti da Claude (Anthropic) e rivisti dall'analista." : ""}` });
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
    note_dell_analista: doc.notes || undefined,
  };
}
