import { X } from "lucide-react";
import { Icon } from "../components/Icon";
import { useMemo, useState } from "react";
import type { ReportListItem } from "../api/types";
import { displayName, fixtureText, visibleReports } from "./listing";
import { dateTimeLabel } from "../lib/dates";

interface Props {
  list: ReportListItem[];
  /** The analysed team of the open match: its reports are the ones shown at first. */
  team: string;
  error: string;
  onCreate: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (r: ReportListItem) => void;
  onRemove: (r: ReportListItem) => void;
}

const ALL_KEY = "trama-match.report.all";
const stored = (key: string) => {
  try { return localStorage.getItem(key); } catch { return null; }
};

/** The reports of the match's team (all of them on request): name, the match they prepare, date and time, rename, duplicate, delete. */
export function ReportList({ list, team, error, onCreate, onOpen, onRename, onDuplicate, onRemove }: Props) {
  const [all, setAll] = useState(() => stored(ALL_KEY) === "1");
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const shown = useMemo(() => visibleReports(list, team, all), [list, team, all]);
  const others = list.length - visibleReports(list, team, false).length;
  const commit = () => {
    if (renaming && renaming.text.trim()) onRename(renaming.id, renaming.text.trim());
    setRenaming(null);
  };
  return (
    <div className="report-home">
      <div className="report-home-head">
        <h2>{all || !team ? "Tutti i report" : `Report di ${team}`}</h2>
        {team && others > 0 && (
          <label className="report-include" title="Anche i report delle altre squadre">
            <input type="checkbox" checked={all} onChange={(e) => { setAll(e.target.checked); try { localStorage.setItem(ALL_KEY, e.target.checked ? "1" : "0"); } catch { /* private window */ } }} /> Tutti i report ({list.length})
          </label>
        )}
        <button className="btn primary" onClick={onCreate}>Nuovo report{team ? ` di ${team}` : ""}</button>
      </div>
      {error && <p className="report-error">{error}</p>}
      {!shown.length ? (
        <div className="report-empty muted">
          {list.length
            ? `Nessun report di ${team}. Creane uno con «Nuovo report», o guarda quelli delle altre squadre con «Tutti i report».`
            : "Il Team Report segue il modello dell'analista: copertina, rosa e statistiche, team overview, analisi dati, formazioni schierate e palle inattive, dalle ultime 5 partite e dalle tue gare in Trama Match. Crea il primo con «Nuovo report»."}
        </div>
      ) : (
        <ul className="report-cards">
          {shown.map((r) => {
            const name = displayName(r);
            const fixture = fixtureText(r.next);
            const detail = [!name.includes(fixture) && fixture, all && r.team, r.matches ? `${r.matches} partit${r.matches === 1 ? "a" : "e"}` : "senza partite"].filter(Boolean).join(" · ");
            return (
              <li key={r.id} className="report-card">
                {renaming?.id === r.id ? (
                  <input
                    className="input report-card-name" autoFocus value={renaming.text} aria-label="Nome del report"
                    onChange={(e) => setRenaming({ id: r.id, text: e.target.value })} onBlur={commit}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") setRenaming(null); }}
                  />
                ) : (
                  <button className="report-card-open" onClick={() => onOpen(r.id)} title="Apri il report">
                    <b>{name}</b>
                    <span className="muted">{detail}</span>
                  </button>
                )}
                <span className="muted tabular report-card-date" title="Ultima modifica">{dateTimeLabel(r.updated_at)}</span>
                <span className="report-card-actions">
                  <button className="btn ghost sm" onClick={() => setRenaming({ id: r.id, text: name })}>Rinomina</button>
                  <button className="btn ghost sm" onClick={() => onDuplicate(r)}>Duplica</button>
                  <button className="btn ghost sm icon" title="Elimina il report" aria-label={`Elimina ${name}`} onClick={() => onRemove(r)}><Icon icon={X} /></button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
