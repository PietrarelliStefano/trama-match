import { useState } from "react";
import { RotateCcw } from "lucide-react";
import type { MatchSheet, ReportDoc, ReportMatch, SquadRow } from "../api/types";
import { Icon } from "../components/Icon";
import { FORMATIONS } from "../editor/lineupCard";
import { dateIt, score } from "./compose";
import type { Computed } from "./compute";
import { findRow, placeRole } from "./formations";
import { drawingOrder, emptySheet, MIN_STARTERS, placePlayer, setOpponentFormation, setSheetFormation, sourceLabel, starters } from "./sheets";
import { Select } from "../components/Select";

interface Props {
  doc: ReportDoc;
  computed: Computed | null;
  /** A change to one match of the report. */
  onChange: (index: number, change: (m: ReportMatch) => ReportMatch) => void;
  /** A7: only this match (the panel of a block clicked in the preview). */
  only?: number;
}

const withCurrent = (current: string) => (current && !FORMATIONS.includes(current) ? [current, ...FORMATIONS] : FORMATIONS);

/** «Formazioni» of the report: per match the formation, the opponents' one and the eleven, all to be corrected or written by hand. */
export function LineupsEditor({ doc, computed, onChange, only }: Props) {
  const [open, setOpen] = useState<number | null>(null);
  const squad = doc.squad ?? [];
  if (!doc.matches.length) return <p className="muted">Nessuna partita: caricale in «Squadra e partite».</p>;

  /** The analyst's sheet takes the place of the source's one, which is kept to come back to. */
  const edit = (index: number, change: (s: MatchSheet) => MatchSheet) => onChange(index, (m) => {
    if (!m.sheet) return m;
    return { ...m, sheet_auto: m.sheet.edited ? m.sheet_auto : m.sheet, sheet: change(m.sheet) };
  });

  return (
    <div className="report-lineups" data-field="moduli">
      {doc.matches.map((m, i) => {
        if (only != null && i !== only) return null;
        const sheet = m.sheet;
        const shapes = m.project_id ? computed?.shapes[m.project_id] : undefined;
        const has = !!sheet && starters(sheet).length >= MIN_STARTERS;
        const name = `${m.opponent} del ${dateIt(m.date)}`;
        return (
          <section key={m.event_id ?? `${m.date}-${i}`} className="report-lineup" data-field={`match-${i}`} aria-label={`Formazione contro ${name}`}>
            <div className="report-lineup-head">
              <b>{m.venue === "trasferta" ? `${m.opponent} – ${doc.team}` : `${doc.team} – ${m.opponent}`}</b>
              <span className="muted">{dateIt(m.date)} · <span className="num">{m.venue === "trasferta" ? score(m).split("-").reverse().join("-") : score(m)}</span></span>
            </div>
            {has ? (
              <>
                <div className="report-actions">
                  <label className="field"><span>Modulo</span>
                    <Select className="select sm" value={sheet.formation} onChange={(value) => edit(i, (s) => setSheetFormation(s, value))}>
                      {!sheet.formation && <option value="">–</option>}
                      {withCurrent(sheet.formation).map((f) => <option key={f} value={f}>1-{f}</option>)}
                    </Select>
                  </label>
                  <label className="field"><span>Modulo avversario</span>
                    <Select className="select sm" value={sheet.opp_formation} onChange={(value) => edit(i, (s) => setOpponentFormation(s, value))}>
                      <option value="">–</option>
                      {withCurrent(sheet.opp_formation).map((f) => <option key={f} value={f}>1-{f}</option>)}
                    </Select>
                  </label>
                  <button className="btn sm" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>{open === i ? "Chiudi l'undici" : "Modifica l'undici"}</button>
                  {sheet.edited && (
                    <button className="btn ghost sm" title={m.sheet_auto ? "Torna alla formazione della fonte" : "Toglie la formazione scritta a mano"}
                      onClick={() => onChange(i, (x) => ({ ...x, sheet: x.sheet_auto ?? null, sheet_auto: null }))}>
                      <Icon icon={RotateCcw} /> {m.sheet_auto ? "Annulla le modifiche" : "Togli la formazione"}
                    </button>
                  )}
                </div>
                <p className="muted report-lineup-note">
                  {sourceLabel(sheet).replace(/^f/, "F")}
                  {shapes?.analysed ? ` · posizioni medie FP/FNP in ${shapes.stretches.length} tratt${shapes.stretches.length === 1 ? "o" : "i"} tra i cambi` : m.project_id ? " · gara senza pre-analisi" : " · gara non collegata"}
                </p>
                {open === i && (
                  <table className="report-table report-edit">
                    <thead><tr><th className="report-lineup-place">Posto</th><th className="report-lineup-place">N.</th><th>Giocatore</th></tr></thead>
                    <tbody>
                      {drawingOrder(sheet).map((k, j, order) => {
                        const p = sheet.players[k];
                        return (
                          <PlaceRow key={k} role={placeRole(order.length === 11 ? sheet.formation : "", j, p)} name={p.name} number={p.number} sheet={sheet} index={k} squad={squad} onEdit={(change) => edit(i, change)} />
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </>
            ) : (
              <div className="report-actions">
                <button className="btn sm" onClick={() => { onChange(i, (x) => ({ ...x, sheet: emptySheet(x, doc.team, x.formation || "4-3-3") })); setOpen(i); }}>Scrivi la formazione</button>
                <span className="muted">
                  {shapes?.anonymous ? "Nessuna distinta: nel PDF le posizioni medie senza nomi." : "Nessuna fonte ha la distinta: nel PDF la gara resta senza formazione."}
                </span>
              </div>
            )}
          </section>
        );
      })}
      <datalist id="report-lineup-names">{[...new Set([...squad.map((r) => r.name), ...doc.matches.flatMap((m) => (m.sheet?.players ?? []).map((p) => p.name))])].filter(Boolean).map((n) => <option key={n} value={n} />)}</datalist>
    </div>
  );
}

/** One place: the name is applied when the field is left, so that half a name never swaps two players. */
function PlaceRow({ role, name, number, sheet, index, squad, onEdit }: {
  role: string; name: string; number: number | null; sheet: MatchSheet; index: number; squad: SquadRow[]; onEdit: (change: (s: MatchSheet) => MatchSheet) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const next = draft?.trim();
    setDraft(null);
    if (next === undefined || next === name) return;
    const known = next ? findRow(squad, next) : null;
    onEdit((s) => placePlayer(s, index, known?.name ?? next, known ? known.number : next ? undefined : null));
  };
  return (
    <tr>
      <td className="muted">{role}</td>
      <td>
        <input className="input sm report-lineup-num" inputMode="numeric" value={number ?? ""} aria-label={`Numero, posto ${role}`}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, "").slice(0, 2);
            onEdit((s) => ({ ...s, edited: true, players: s.players.map((p, k) => (k === index ? { ...p, number: digits ? Number(digits) : null } : p)) }));
          }} />
      </td>
      <td>
        <input className="input sm" list="report-lineup-names" value={draft ?? name} placeholder="Nome e cognome" aria-label={`Giocatore, posto ${role}`}
          title={sheet.players.length > 11 ? "Un giocatore già in distinta scambia il posto" : undefined}
          onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      </td>
    </tr>
  );
}
