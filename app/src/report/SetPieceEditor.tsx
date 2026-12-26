import { Pencil } from "lucide-react";
import { Icon } from "../components/Icon";
import { memo, useState } from "react";
import type { SetPieceItem } from "../api/types";
import { onGridKeyDown } from "./gridKeys";

type Side = "for" | "against";
/** One item of a side after a change (stable callback: only the edited table is drawn again). */
export type SetPieceChange = (side: Side, id: string, change: (it: SetPieceItem) => SetPieceItem) => void;

export const SetPieceItemEditor = memo(function Item({ it, side, hint, onChange }: { it: SetPieceItem; side: Side; hint: string; onChange: SetPieceChange }) {
  // Row headers are labels, read whole; the pencil turns one into a field to rename it.
  const [renaming, setRenaming] = useState<number | null>(null);
  const put = (change: (x: SetPieceItem) => SetPieceItem) => onChange(side, it.id, change);
  return (
    <div className="report-sp-item" data-field={`sp-${side}-${it.id}`}>
      <input className="input sm report-sp-title" value={it.title} onChange={(e) => put((x) => ({ ...x, title: e.target.value }))} aria-label="Titolo" />
      {it.kind === "text" ? (
        <textarea className="input sm" rows={3} value={it.text} onChange={(e) => put((x) => (x.kind === "text" ? { ...x, text: e.target.value } : x))} placeholder={hint} />
      ) : (
        <div className="report-sp-scroll">
          <table className="report-table report-cells report-sp-table" data-grid onKeyDown={onGridKeyDown}>
            <thead>
              <tr>
                <th />
                {it.columns.map((c, k) => (
                  <th key={k}><input className="cell head" data-cell={`0:${k}`} value={c} aria-label={`Intestazione della colonna ${k + 1}`} onChange={(e) => put((x) => (x.kind === "text" ? x : { ...x, columns: x.columns.map((y, j) => (j === k ? e.target.value : y)) }))} /></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {it.rows.map((r, ri) => (
                <tr key={ri}>
                  <th scope="row" className="report-sp-row">
                    {renaming === ri ? (
                      <input
                        className="cell" autoFocus value={r.label} aria-label="Nome della riga"
                        onChange={(e) => put((x) => (x.kind === "text" ? x : { ...x, rows: x.rows.map((y, j) => (j === ri ? { ...y, label: e.target.value } : y)) }))}
                        onBlur={() => setRenaming(null)}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { e.stopPropagation(); setRenaming(null); } }}
                      />
                    ) : (
                      <>
                        <span>{r.label}</span>
                        <button className="btn ghost sm icon report-sp-rename" tabIndex={-1} title="Rinomina la riga" aria-label={`Rinomina ${r.label}`} onClick={() => setRenaming(ri)}><Icon icon={Pencil} /></button>
                      </>
                    )}
                  </th>
                  {r.cells.map((c, ci) => (
                    <td key={ci}>
                      <input
                        className="cell" data-cell={`${ri + 1}:${ci}`} value={c} aria-label={`${r.label}, ${it.columns[ci] ?? ""}`}
                        onChange={(e) => put((x) => (x.kind === "text" ? x : { ...x, rows: x.rows.map((y, j) => (j === ri ? { ...y, cells: y.cells.map((z, q) => (q === ci ? e.target.value : z)) } : y)) }))}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});

export const SetPieceColumn = memo(function SetPieceColumn({ title, side, items, hasSquad, onChange }: { title: string; side: Side; items: SetPieceItem[]; hasSquad: boolean; onChange: SetPieceChange }) {
  return (
    <div className="report-sp-col">
      <h4>{title}</h4>
      {items.map((it) => <SetPieceItemEditor key={it.id} it={it} side={side} hint={it.id === "jumpers" && !hasSquad ? "Carica la rosa per i suggerimenti" : ""} onChange={onChange} />)}
    </div>
  );
});
