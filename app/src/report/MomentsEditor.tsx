/**
 * The key moments of the report (F10b): title, observation and implication of each, its place in the order and
 * «Togli dal report». A moment comes in from the Montaggio («Aggiungi al report…»); taken out, its pictures go too.
 */
import { ArrowDown, ArrowUp } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import type { ReportDoc, ReportMoment } from "../api/types";
import { ConfirmDialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { notify } from "../lib/notify";
import { momentHeading } from "./compose";
import { moveMoment, patchMoment } from "./moments";

export function MomentsEditor({ doc, only, onChange, onRemoved }: {
  doc: ReportDoc;
  /** The panel of one moment (a click on it in the preview); every moment otherwise. */
  only?: string;
  onChange: (moments: ReportMoment[]) => void;
  /** The document as the engine has it after a moment was taken out. */
  onRemoved: (doc: ReportDoc) => void;
}) {
  const [removing, setRemoving] = useState<ReportMoment | null>(null);
  const moments = doc.moments ?? [];
  const shown = only ? moments.filter((m) => m.id === only) : moments;
  if (!moments.length) {
    return <p className="muted">Nessun momento. Nel Montaggio, con la testina su un fermo immagine, «Aggiungi il fermo al report…» porta qui il fermo con le grafiche e la vista dall'alto nello stesso istante.</p>;
  }
  if (!shown.length) return <p className="muted">Questo momento non è più nel report.</p>;
  const remove = async (m: ReportMoment) => {
    setRemoving(null);
    try {
      onRemoved(await api.removeReportMoment(doc.id, m.id));
    } catch (e) {
      notify(`Momento non tolto (${(e as Error).message})`, { tone: "error" });
    }
  };
  return (
    <div className="report-moments">
      {shown.map((m) => {
        const index = moments.indexOf(m);
        return (
          <div key={m.id} className="report-moment" data-field={`moment-${m.id}`}>
            <div className="report-moment-pics">
              <img src={api.reportFileUrl(doc.id, m.still)} alt={`Fermo: ${momentHeading(m)}`} />
              {m.field && <img src={api.reportFileUrl(doc.id, m.field)} alt="Vista dall'alto nello stesso istante" />}
            </div>
            <p className="muted report-moment-where">{[m.match, m.minute, m.score].filter(Boolean).join(" · ")}</p>
            <label className="field"><span>Titolo</span>
              <input className="input" value={m.title} maxLength={120} onChange={(e) => onChange(patchMoment(moments, m.id, { title: e.target.value }))} />
            </label>
            <label className="field"><span>Osservazione</span>
              <textarea className="input" rows={3} value={m.observation} maxLength={2000} placeholder="Cosa si vede: chi, dove, come (fino a tre righe)"
                onChange={(e) => onChange(patchMoment(moments, m.id, { observation: e.target.value }))} />
            </label>
            <label className="field"><span>Implicazione (in grassetto nel PDF)</span>
              <textarea className="input" rows={2} value={m.implication} maxLength={1000} placeholder="Cosa vuol dire per la prossima partita"
                onChange={(e) => onChange(patchMoment(moments, m.id, { implication: e.target.value }))} />
            </label>
            <div className="report-actions">
              <button className="btn sm" onClick={() => onChange(moveMoment(moments, m.id, -1))} disabled={index === 0} title="Sposta su"><Icon icon={ArrowUp} /> Su</button>
              <button className="btn sm" onClick={() => onChange(moveMoment(moments, m.id, 1))} disabled={index === moments.length - 1} title="Sposta giù"><Icon icon={ArrowDown} /> Giù</button>
              <button className="btn ghost sm" onClick={() => setRemoving(m)}>Togli dal report</button>
            </div>
          </div>
        );
      })}
      {removing && (
        <ConfirmDialog
          title="Togli il momento"
          message={<>Togliere <b>{momentHeading(removing)}</b> dal report? Il fermo resta nel montaggio: si può aggiungere di nuovo.</>}
          confirmLabel="Togli dal report"
          onConfirm={() => void remove(removing)}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
