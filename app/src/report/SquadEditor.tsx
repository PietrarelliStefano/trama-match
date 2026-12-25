import { X } from "lucide-react";
import { Icon } from "../components/Icon";
import { memo, useCallback } from "react";
import type { SquadRow } from "../api/types";
import { onGridKeyDown } from "./gridKeys";
import { emptyRow } from "./model";
import { Select } from "../components/Select";

const FOOT = ["", "destro", "sinistro", "ambidestro"];
/** Widths chosen so that the whole table fits the form at 1440 (and at 1180 with the form alone); player and role are read whole. */
export const SQUAD_COLS: { key: keyof SquadRow; label: string; title?: string; width: string; numeric?: boolean }[] = [
  { key: "number", label: "#", title: "Numero di maglia", width: "2.9em", numeric: true },
  { key: "name", label: "Giocatore", width: "11em" },
  { key: "role", label: "Ruolo", width: "9.2em" },
  { key: "birth", label: "Nato il", title: "Data di nascita (aaaa-mm-gg)", width: "6.6em" },
  { key: "country", label: "Naz", title: "Nazionalità", width: "3em" },
  { key: "height", label: "Alt.", title: "Altezza in cm", width: "3.1em", numeric: true },
  { key: "foot", label: "Piede", width: "5.2em" },
  { key: "apps", label: "Pres", title: "Presenze", width: "2.9em", numeric: true },
  { key: "goals", label: "Gol", width: "2.7em", numeric: true },
  { key: "minutes", label: "Min", title: "Minuti", width: "3.3em", numeric: true },
  { key: "shots", label: "Tiri", width: "2.9em", numeric: true },
  { key: "assists", label: "Ass.", title: "Assist", width: "2.9em", numeric: true },
  { key: "fouls_won", label: "F.s.", title: "Falli subiti", width: "2.9em", numeric: true },
];

/** The rows after a change (so the callbacks stay the same and only the edited row is drawn again). */
export type SquadChange = (change: (rows: SquadRow[]) => SquadRow[]) => void;

/** A cell's text as the value stored in the row; undefined when it is not a number where one is expected. */
export function cellValue(key: keyof SquadRow, raw: string, numeric?: boolean): string | number | null | undefined {
  if (!numeric) return raw;
  if (raw.trim() === "") return key === "number" || key === "height" ? null : 0;
  const value = Number(raw.replace(",", "."));
  return Number.isNaN(value) ? undefined : value;
}

const Row = memo(function Row({ row, index, onChange }: { row: SquadRow; index: number; onChange: SquadChange }) {
  const edit = (key: keyof SquadRow, raw: string, numeric?: boolean) => {
    const value = cellValue(key, raw, numeric);
    if (value === undefined) return;
    onChange((rows) => rows.map((r, k) => (k === index ? { ...r, [key]: value, edited: [...new Set([...(r.edited ?? []), key])] } : r)));
  };
  return (
    <tr className={row.hidden ? "off" : ""}>
      <td className="report-squad-pdf">
        <input type="checkbox" data-cell={`${index}:0`} checked={!row.hidden} aria-label={`${row.name} nel PDF`} onChange={(e) => onChange((rows) => rows.map((r, k) => (k === index ? { ...r, hidden: !e.target.checked } : r)))} />
      </td>
      {SQUAD_COLS.map((c, ci) => (
        <td key={c.key} className={c.key === "name" ? "report-squad-name" : undefined}>
          {c.key === "foot" ? (
            <Select className="cell" data-cell={`${index}:${ci + 1}`} value={row.foot} aria-label={`Piede di ${row.name}`} onChange={(value) => edit("foot", value)}>
              {FOOT.map((f) => <option key={f} value={f}>{f || "–"}</option>)}
            </Select>
          ) : (
            <input
              className={`cell${c.numeric ? " num" : ""}`} data-cell={`${index}:${ci + 1}`} aria-label={`${c.title ?? c.label} di ${row.name}`}
              value={row[c.key] == null ? "" : String(row[c.key])} inputMode={c.numeric ? "numeric" : undefined}
              onChange={(e) => edit(c.key, e.target.value, c.numeric)}
            />
          )}
        </td>
      ))}
      <td><button className="btn ghost sm icon" title="Togli il giocatore" aria-label={`Togli il giocatore: ${row.name}`} onClick={() => onChange((rows) => rows.filter((_, k) => k !== index))}><Icon icon={X} /></button></td>
    </tr>
  );
});

export const SquadEditor = memo(function SquadEditor({ rows, onChange }: { rows: SquadRow[]; onChange: SquadChange }) {
  const add = useCallback(() => onChange((r) => [...r, { ...emptyRow("Nuovo giocatore"), edited: ["name"] }]), [onChange]);
  if (!rows.length) {
    return (
      <div className="report-actions" data-field="squad">
        <span className="muted">Rosa non caricata: usa «Carica da ESPN» in «Squadra e partite», o aggiungi i giocatori a mano.</span>
        <button className="btn sm" onClick={add}>Aggiungi giocatore</button>
      </div>
    );
  }
  return (
    <div className="report-squad-wrap">
      <div className="report-squad" data-field="squad">
        <table className="report-table report-cells report-squad-table" data-grid onKeyDown={onGridKeyDown}>
          <colgroup><col style={{ width: "2em" }} />{SQUAD_COLS.map((c) => <col key={c.key} style={{ width: c.width }} />)}<col style={{ width: "2em" }} /></colgroup>
          <thead><tr><th title="Nel PDF">PDF</th>{SQUAD_COLS.map((c) => <th key={c.key} title={c.title} className={c.key === "name" ? "report-squad-name" : undefined}>{c.label}</th>)}<th /></tr></thead>
          <tbody>{rows.map((r, i) => <Row key={i} row={r} index={i} onChange={onChange} />)}</tbody>
        </table>
      </div>
      <div className="report-actions">
        <button className="btn sm" onClick={add}>Aggiungi giocatore</button>
        <span className="muted">Invio e ↑ ↓ cambiano riga, ← → e Tab cambiano cella. Le celle cambiate restano anche ricaricando da ESPN.</span>
      </div>
    </div>
  );
});
