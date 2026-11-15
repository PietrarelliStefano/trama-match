/**
 * «Palle inattive» of the team report: the tables and texts of the analyst's model («A favore» / «Contro»),
 * prefilled from the set-piece features of ai/patterns.ts (players in the box and at its edge, marking, side,
 * delivery zone), from the tags (takers named on the tag, labels) and from the squad (the tallest outfield
 * players as jumpers, penalty scorers). Everything stays editable in the report. Pure.
 */
import type { MatchSheet, SetPieceDoc, SetPieceItem, SetPieceTable, SquadRow } from "../api/types";
import { shortName } from "../analysis/lineupLayout";
import type { DeliveryZone, SetPieceKind } from "../ai/patterns";

/** One corner / free kick / throw-in as read from the pre-analysis (patterns.SetPieceFeatures, trimmed). */
export interface SetPlay {
  kind: SetPieceKind;
  /** Taken by the report's team. */
  own: boolean;
  side: 0 | 1 | 2 | null;
  zone: DeliveryZone | null;
  attBox: number | null;
  attEdge: number | null;
  defBox: number | null;
  defEdge: number | null;
  marking: "zona" | "uomo" | "mista" | null;
}

/** A confirmed set-piece tag: its code, whose it is, the players named on it and its labels. */
export interface SetPieceTag {
  code: string;
  own: boolean;
  players: string[];
  labels: Record<string, string | string[]>;
}

export interface SetPieceInput {
  plays: SetPlay[];
  tags: SetPieceTag[];
}

const avg = (v: (number | null)[]): number | null => {
  const x = v.filter((n): n is number => typeof n === "number");
  return x.length ? x.reduce((a, b) => a + b, 0) / x.length : null;
};
const fmt = (v: number | null) => (v == null ? "" : String(Math.round(v)));
const count = (n: number) => (n ? String(n) : "");
const SIDES: [string, 0 | 2][] = [["Da sinistra", 0], ["Da destra", 2]];

/** Outfield players of the attacking team less the taker: jumpers + edge of the box + cover always make this. */
export const OUTFIELD_LESS_TAKER = 9;

/**
 * Mean players in the box and at its edge → whole numbers of jumpers, edge and cover that sum to 9
 * (largest remainders: rounding each one alone could give 8 or 10). Null when either mean is unknown.
 */
export function splitNine(box: number | null, edge: number | null): [number, number, number] | null {
  if (box == null || edge == null) return null;
  let b = Math.max(0, box);
  let e = Math.max(0, edge);
  if (b + e > OUTFIELD_LESS_TAKER) {
    const k = OUTFIELD_LESS_TAKER / (b + e);
    b *= k;
    e *= k;
  }
  const parts = [b, e, OUTFIELD_LESS_TAKER - b - e];
  const out = parts.map(Math.floor);
  let left = OUTFIELD_LESS_TAKER - out.reduce((x, y) => x + y, 0);
  const order = parts.map((v, k) => ({ k, r: v - Math.floor(v) })).sort((x, y) => y.r - x.r || x.k - y.k);
  for (const o of order) {
    if (left <= 0) break;
    out[o.k] += 1;
    left -= 1;
  }
  return out as [number, number, number];
}

function rowsFor(plays: SetPlay[], own: boolean): SetPieceTable["rows"] {
  const cols = SIDES.map(([, s]) => plays.filter((p) => p.side === s));
  if (own) {
    const split = cols.map((c) => (c.length ? splitNine(avg(c.map((p) => p.attBox)), avg(c.map((p) => p.attEdge))) : null));
    const part = (k: 0 | 1 | 2) => split.map((x) => (x ? String(x[k]) : ""));
    return [
      { label: "IN BATTUTA", cells: cols.map((c) => (c.length ? "1" : "")) },
      { label: "SALTATORI", cells: part(0) },
      { label: "LIMITE AREA", cells: part(1) },
      { label: "COPERTURA", cells: part(2) },
      { label: "CORTI", cells: cols.map((c) => count(c.filter((p) => p.zone === "corto").length)) },
      { label: "LETTI", cells: cols.map((c) => count(c.length)) },
    ];
  }
  return [
    { label: "A UOMO", cells: cols.map((c) => count(c.filter((p) => p.marking === "uomo").length)) },
    { label: "A ZONA", cells: cols.map((c) => count(c.filter((p) => p.marking === "zona").length)) },
    { label: "MISTA", cells: cols.map((c) => count(c.filter((p) => p.marking === "mista").length)) },
    { label: "IN AREA", cells: cols.map((c) => fmt(avg(c.map((p) => p.defBox)))) },
    { label: "AL LIMITE", cells: cols.map((c) => fmt(avg(c.map((p) => p.defEdge)))) },
    { label: "LETTI", cells: cols.map((c) => count(c.length)) },
  ];
}

/** Players named on the tags of a code, most often first: "7 PELLEGRINI (Dx) / 21 DYBALA (Sx)". */
function named(tags: SetPieceTag[], squad: SquadRow[], max = 3): string {
  const n = new Map<string, number>();
  for (const t of tags) for (const p of t.players) n.set(p, (n.get(p) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, max).map(([p]) => withFoot(p, squad)).join(" / ");
}

function rowOf(name: string, squad: SquadRow[]): SquadRow | null {
  const k = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return squad.find((r) => r.name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase() === k)
    ?? squad.find((r) => shortName(r.name).toLowerCase() === shortName(name).toLowerCase()) ?? null;
}

function withFoot(name: string, squad: SquadRow[]): string {
  const r = rowOf(name, squad);
  const foot = /^sin/i.test(r?.foot ?? "") ? " (Sx)" : /^des/i.test(r?.foot ?? "") ? " (Dx)" : "";
  return `${r?.number != null ? `${r.number} ` : ""}${shortName(name).toUpperCase()}${foot}`;
}

/** The tallest outfield players who play: suggested jumpers, "11 DOVBYK (189)". */
export function jumpers(squad: SquadRow[], n = 6): string[] {
  const top = Math.max(0, ...squad.map((r) => r.minutes));
  return squad
    .filter((r) => r.position !== "G" && r.height && r.minutes >= top * 0.25 && !r.hidden)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0))
    .slice(0, n)
    .map((r) => `${r.number != null ? `${r.number} ` : ""}${shortName(r.name).toUpperCase()} (${r.height})`);
}

/** Penalty scorers of the team in the matches' sheets. */
function penaltyTakers(sheets: MatchSheet[], squad: SquadRow[]): string {
  const names = new Map<string, number>();
  for (const s of sheets) for (const g of s.goals) if (g.penalty && g.side === s.side) names.set(g.player, (names.get(g.player) ?? 0) + 1);
  return [...names].sort((a, b) => b[1] - a[1]).map(([p]) => withFoot(p, squad)).join(" / ");
}

const lab = (t: SetPieceTag, g: string) => (Array.isArray(t.labels[g]) ? (t.labels[g] as string[])[0] : (t.labels[g] as string | undefined)) ?? "";

/** The tables and texts of both columns, as the model has them. */
export function defaultSetPieces(input: SetPieceInput, squad: SquadRow[], sheets: MatchSheet[]): SetPieceDoc {
  const corners = input.plays.filter((p) => p.kind === "corner");
  const kicks = input.plays.filter((p) => p.kind === "punizione");
  const tagsOf = (code: string, own: boolean) => input.tags.filter((t) => t.code === code && t.own === own);
  const ownKicks = tagsOf("punizione", true);
  // Lateral only when the side was read: a free kick of unknown side is neither lateral nor central.
  const crossKicks = kicks.filter((p) => p.side === 0 || p.side === 2);
  const centralKicks = kicks.filter((p) => p.side === 1);
  const longThrows = tagsOf("rimessa_laterale", true).filter((t) => lab(t, "rimessa_tipo") === "lunga_area");
  const table = (id: string, title: string, plays: SetPlay[], own: boolean, columns = SIDES.map(([c]) => c)): SetPieceItem =>
    ({ kind: "table", id, title, columns, rows: rowsFor(plays, own) });
  const forItems: SetPieceItem[] = [
    { kind: "text", id: "corner_takers", title: "CORNER – Possibili battitori", text: named(tagsOf("corner", true), squad) },
    table("corner", "Corner a favore", corners.filter((p) => p.own), true),
    { kind: "text", id: "jumpers", title: "Saltatori", text: jumpers(squad).join(", ") },
    { kind: "text", id: "edge", title: "Limite area", text: "" },
    { kind: "text", id: "fk_takers", title: "PUNIZIONI INDIRETTE – Battitori", text: named(ownKicks.filter((t) => lab(t, "punizione_tipo") !== "diretta"), squad) },
    table("fk_indirect", "Punizioni indirette", crossKicks.filter((p) => p.own), true),
    { kind: "text", id: "fk_direct", title: "PUNIZIONE DIRETTA (conclusione)", text: named(ownKicks.filter((t) => lab(t, "punizione_tipo") === "diretta"), squad) },
    { kind: "text", id: "penalties", title: "RIGORISTI", text: penaltyTakers(sheets, squad) || named(tagsOf("rigore", true), squad) },
    { kind: "text", id: "long_throw", title: "RIMESSA LATERALE LUNGA", text: named(longThrows, squad) },
  ];
  const against: SetPieceItem[] = [
    table("corner_against", "CORNER", corners.filter((p) => !p.own), false),
    { kind: "table", id: "fk_lateral", title: "PUNIZIONE LATERALE", columns: ["Volte"], rows: [
      { label: "BARRIERA", cells: [""] },
      { label: "A ZONA", cells: [count(crossKicks.filter((p) => !p.own && p.marking === "zona").length)] },
      { label: "A UOMO", cells: [count(crossKicks.filter((p) => !p.own && p.marking === "uomo").length)] },
      { label: "SCHERMO", cells: [""] },
      { label: "AL LIMITE", cells: [fmt(avg(crossKicks.filter((p) => !p.own).map((p) => p.defEdge)))] },
    ] },
    { kind: "table", id: "fk_central", title: "PUNIZIONE CENTRALE", columns: ["Volte"], rows: [
      { label: "BARRIERA", cells: [""] },
      { label: "LINEA DI COPERTURA", cells: [""] },
      { label: "SCHERMO", cells: [""] },
      { label: "AL LIMITE", cells: [fmt(avg(centralKicks.filter((p) => !p.own).map((p) => p.defEdge)))] },
    ] },
    { kind: "text", id: "against_notes", title: "Note", text: "" },
  ];
  return { for: forItems, against };
}

/** Corners of one side by delivery zone, for the map («Da sinistra» / «Da destra»). */
export function deliveries(plays: SetPlay[], own: boolean): Record<"left" | "right", Partial<Record<DeliveryZone, number>> & { total: number }> {
  const out = { left: { total: 0 } as Partial<Record<DeliveryZone, number>> & { total: number }, right: { total: 0 } as Partial<Record<DeliveryZone, number>> & { total: number } };
  for (const p of plays) {
    if (p.kind !== "corner" || p.own !== own || p.side == null || p.side === 1) continue;
    const s = p.side === 0 ? out.left : out.right;
    s.total += 1;
    if (p.zone) s[p.zone] = (s[p.zone] ?? 0) + 1;
  }
  return out;
}
