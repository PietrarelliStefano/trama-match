import { useMemo } from "react";
import type { TagEvent, TeamSide } from "../api/types";
import type { Codebook } from "../analysis/codebook";
import { Dialog } from "../components/Dialog";
import { precision, quality, type BenchmarkRow, type QualityRow } from "./quality";

interface Props {
  events: TagEvent[];
  team: TeamSide;
  book: Codebook;
  /** The AI's events against the imported ones of this video, when the match has outside data. */
  bench?: BenchmarkRow[] | null;
  /** The comparison with the imported data is still being computed. */
  benchLoading?: boolean;
  onClose: () => void;
}

const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);

/** How the AI proposals of this match turned out, by type, from the analyst's own decisions. */
export function QualityDialog({ events, team, book, bench, benchLoading = false, onClose }: Props) {
  const q = useMemo(() => quality(events, team, book), [events, team, book]);
  const line = (r: QualityRow, strong = false) => (
    <tr key={r.name} className={strong ? "q-total" : ""}>
      <td>
        {r.color && <i className="q-dot" style={{ background: r.color }} />}
        {r.name}
      </td>
      <td className="tabular">{r.giusta}</td>
      <td className="tabular">{r.tempi}</td>
      <td className="tabular">{r.corretta}</td>
      <td className="tabular">{r.scartata}</td>
      <td className="tabular muted">{r.attesa}</td>
      <td className="tabular">{r.mancata}</td>
      <td className="tabular q-prec">{pct(precision(r))}</td>
    </tr>
  );
  return (
    <Dialog title="Qualità delle proposte AI" onClose={onClose} wide>
      {benchLoading && <p className="muted hint"><span className="spinner q-spin" /> Confronto con i dati importati in calcolo…</p>}
      {bench && bench.length > 0 && (
        <>
          <h3 className="q-title">Confronto con i dati importati (questo video)</h3>
          <table className="q-table">
            <thead>
              <tr>
                <th>Evento</th>
                <th title="Nei dati del fornitore">Reali</th>
                <th title="Proposti dall'AI sullo stesso tracking">Proposti</th>
                <th title="Proposte dell'AI che corrispondono a un evento reale (stessa squadra, entro 3 s)">Giusti</th>
                <th title="Proposte giuste sul totale delle proposte">Precisione</th>
                <th title="Eventi reali trovati dall'AI">Trovati</th>
              </tr>
            </thead>
            <tbody>
              {bench.map((r) => (
                <tr key={r.code}>
                  <td>{r.name}</td>
                  <td className="tabular">{r.real}</td>
                  <td className="tabular">{r.found}</td>
                  <td className="tabular">{r.right}</td>
                  <td className="tabular q-prec">{pct(r.found ? r.right / r.found : null)}</td>
                  <td className="tabular q-prec">{pct(r.real ? r.caught / r.real : null)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted q-note">L'AI lavora sul tracking della partita senza guardare gli eventi del fornitore; il confronto dice quanto ci si può fidare delle sue proposte.</p>
          <h3 className="q-title">Le tue decisioni sulle proposte</h3>
        </>
      )}
      {!q.rows.length ? (
        <p className="muted">Ancora nessuna proposta AI in questa partita.</p>
      ) : (
        <>
          <table className="q-table">
            <thead>
              <tr>
                <th>Tipo</th>
                <th title="Accettate così come proposte (inizio e fine entro 2 s)">Giuste</th>
                <th title="Accettate, ma con inizio o fine spostati">Tempi corretti</th>
                <th title="Accettate e cambiate in un altro tipo o squadra">Cambiate</th>
                <th>Scartate</th>
                <th>Da rivedere</th>
                <th title="Taggate a mano dove l'AI non ha proposto nulla">Non proposte</th>
                <th title="Giuste + tempi corretti, sul totale di quelle decise">Precisione</th>
              </tr>
            </thead>
            <tbody>
              {q.rows.map((r) => line(r))}
              {line(q.total, true)}
            </tbody>
          </table>
          <p className="muted q-note">
            Conta solo quello che hai deciso tu: le proposte ancora da rivedere non entrano nella precisione. Le proposte fatte prima di questa
            versione non ricordano com'erano in origine, quindi se le hai cambiate risultano giuste.
          </p>
        </>
      )}
    </Dialog>
  );
}
