/** Timeline rows: one per code as read by the analysed team. */
import type { TagEvent } from "../api/types";
import { MOMENTO_INFO, type Codebook, type Momento, type Team } from "./codebook";
import { readEvent, type Reading } from "./perspective";

export interface Row {
  key: string;
  label: string;
  sub: string;
  color: string;
  items: TagEvent[];
}

const MOMENTO_ORDER: Momento[] = ["FP", "FNP", "TP", "TN", "PI", "GF"];

export function buildRows(events: TagEvent[], team: Team, book: Codebook): { overview: Row; rows: Row[]; readings: Map<string, Reading> } {
  const readings = new Map<string, Reading>();
  const groups = new Map<string, { row: Row; order: number }>();
  const momentIndex = new Map(book.moments.map((c, i) => [c.id, i]));
  const eventIndex = new Map(book.events.map((c, i) => [c.id, i]));
  const overview: Row = { key: "overview", label: "Momenti", sub: "", color: "", items: [] };

  for (const ev of events) {
    if (ev.status === "rejected") continue;
    const r = readEvent(ev, team, book);
    readings.set(ev.id, r);
    let order: number;
    let label: string;
    let sub = "";
    if (ev.kind === "moment") {
      overview.items.push(ev);
      const m = MOMENTO_ORDER.indexOf(r.momento ?? "GF");
      const c = r.code ? (momentIndex.get(r.code.id) ?? 99) : 99;
      order = m * 1000 + c * 2 + (r.own ? 0 : 1);
      label = r.name;
      sub = r.momento ? MOMENTO_INFO[r.momento].label : "";
    } else {
      const c = r.code ? (eventIndex.get(r.code.id) ?? 99) : 99;
      order = 10000 + c * 2 + (r.own ? 0 : 1);
      label = r.name;
    }
    let entry = groups.get(r.rowKey);
    if (!entry) {
      entry = { row: { key: r.rowKey, label, sub, color: r.color, items: [] }, order };
      groups.set(r.rowKey, entry);
    }
    entry.row.items.push(ev);
  }
  const rows = [...groups.values()].sort((a, b) => a.order - b.order).map((g) => g.row);
  return { overview, rows, readings };
}
