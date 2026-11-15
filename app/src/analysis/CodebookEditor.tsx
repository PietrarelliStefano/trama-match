import { useMemo, useState } from "react";
import { Dialog, useCloseGuard } from "../components/Dialog";
import {
  buildCodebook, EVENT_CODES, keyConflicts, MOMENT_CODES, MOMENTO_INFO, RESERVED_KEYS,
  type CodebookSettings, type CodeOverride, type EventCode,
} from "./codebook";
import { newId } from "./tagging";
import "./CodebookEditor.css";

interface Props {
  settings: CodebookSettings;
  onSave: (settings: CodebookSettings) => Promise<void>;
  onClose: () => void;
}

const SECTION: Record<string, string> = {
  "possesso:attack": "FP", "possesso:defense": "FNP", "transizione:attack": "TP", "transizione:defense": "TN",
  "palla_inattiva:attack": "PI", "gioco_fermo:null": "GF",
};

export function CodebookEditor({ settings, onSave, onClose }: Props) {
  const [draft, setDraft] = useState<CodebookSettings>(() => structuredClone(settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const book = useMemo(() => buildCodebook(draft), [draft]);
  const conflicts = keyConflicts(book);
  const badKey = (key: string) => conflicts.has(key) || RESERVED_KEYS.has(key);

  const override = (id: string, patch: CodeOverride) =>
    setDraft((d) => ({ ...d, codes: { ...d.codes, [id]: { ...d.codes?.[id], ...patch } } }));
  const updateCustom = (id: string, patch: Partial<EventCode>) =>
    setDraft((d) => ({ ...d, customEvents: (d.customEvents ?? []).map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  const addCustom = () =>
    setDraft((d) => ({
      ...d,
      customEvents: [
        ...(d.customEvents ?? []),
        { kind: "event", id: `c_${newId().slice(0, 8)}`, key: "", name: "Nuovo evento", nameOpp: "Nuovo evento avversario", lead: 4, lag: 3, color: "#9ad0ff", groups: [] },
      ],
    }));

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await onSave(draft);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  // Esc and ✕ ask before throwing away what was changed («Annulla» is an explicit choice).
  const changed = JSON.stringify(draft) !== JSON.stringify(settings);
  const guard = useCloseGuard(changed && !busy, onClose, save, conflicts.size === 0);

  const keyInput = (id: string, value: string, onChange: (key: string) => void, digits = false) => (
    <input
      id={`key-${id}`}
      className={`input cbe-key mono${value && badKey(value) ? " bad" : ""}`}
      value={value}
      maxLength={1}
      onChange={(e) => {
        const k = e.target.value.toUpperCase();
        if (k === "" || (digits ? /^[0-9A-Z]$/ : /^[A-Z]$/).test(k)) onChange(k);
      }}
      aria-label="Tasto"
    />
  );

  return (
    <Dialog
      title="Personalizza la pulsantiera"
      wide
      onClose={guard.requestClose}
      footer={
        <>
          <button className="btn danger" onClick={() => setDraft({})}>Ripristina predefinita</button>
          <span className="cbe-spacer" />
          <button className="btn" onClick={onClose}>Annulla</button>
          <button className="btn primary" onClick={save} disabled={busy || conflicts.size > 0}>Salva</button>
        </>
      }
    >
      <p className="muted hint">
        Le modifiche valgono per tutte le gare. I tag già fatti non cambiano: cambiano solo nomi e tasti.
        {conflicts.size > 0 && <span className="cbe-warn"> Tasti in conflitto o riservati (J, K, L): {[...conflicts.keys()].join(", ")}.</span>}
      </p>
      {guard.prompt}
      {error && <div className="notice error">{error}</div>}

      <table className="cbe">
        <thead>
          <tr><th>Momento</th><th>Nome (noi)</th><th>Nome (avversario)</th><th>Tasto</th><th title="Un tocco: il tasto crea subito una clip intorno all'istante, senza tasto per fermare">Un tocco</th><th>Prima (s)</th><th>Dopo (s)</th><th>Attivo</th></tr>
        </thead>
        <tbody>
          {MOMENT_CODES.map((base) => {
            const c = book.moments.find((x) => x.id === base.id)!;
            const section = SECTION[`${base.moment}:${base.side}`];
            return (
              <tr key={c.id} className={c.disabled ? "off" : ""}>
                <td><span className="cbe-chip" style={{ background: MOMENTO_INFO[section as keyof typeof MOMENTO_INFO].color }}>{section}</span></td>
                <td><input id={`n-${c.id}`} className="input" value={c.name} onChange={(e) => override(c.id, { name: e.target.value })} /></td>
                <td><input id={`no-${c.id}`} className="input" value={c.nameOpp} onChange={(e) => override(c.id, { nameOpp: e.target.value })} /></td>
                <td>{keyInput(c.id, c.key, (key) => override(c.id, { key }))}</td>
                <td>
                  {c.moment !== "gioco_fermo" && (
                    <input id={`t-${c.id}`} type="checkbox" checked={!!c.oneTouch}
                      onChange={(e) => override(c.id, { oneTouch: e.target.checked, lead: c.lead ?? 2, lag: c.lag ?? 8 })} />
                  )}
                </td>
                <td>{c.oneTouch && <input id={`ml-${c.id}`} className="input cbe-num" type="number" min={0} max={60} value={c.lead ?? 0} onChange={(e) => override(c.id, { lead: Number(e.target.value) })} />}</td>
                <td>{c.oneTouch && <input id={`mg-${c.id}`} className="input cbe-num" type="number" min={1} max={120} value={c.lag ?? 0} onChange={(e) => override(c.id, { lag: Number(e.target.value) })} />}</td>
                <td><input id={`d-${c.id}`} type="checkbox" checked={!c.disabled} onChange={(e) => override(c.id, { disabled: !e.target.checked })} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <table className="cbe">
        <thead>
          <tr><th>Evento</th><th>Nome (noi)</th><th>Nome (avversario)</th><th>Tasto</th><th>Prima (s)</th><th>Dopo (s)</th><th>Attivo</th></tr>
        </thead>
        <tbody>
          {[...EVENT_CODES, ...(draft.customEvents ?? [])].map((base) => {
            const c = book.events.find((x) => x.id === base.id)!;
            const custom = !!draft.customEvents?.some((x) => x.id === c.id);
            const set = (patch: CodeOverride) => (custom ? updateCustom(c.id, patch) : override(c.id, patch));
            return (
              <tr key={c.id} className={c.disabled ? "off" : ""}>
                <td><input id={`c-${c.id}`} type="color" className="color-input sm" value={c.color} onChange={(e) => set({ color: e.target.value })} aria-label="Colore" /></td>
                <td><input id={`n-${c.id}`} className="input" value={c.name} onChange={(e) => set({ name: e.target.value })} /></td>
                <td><input id={`no-${c.id}`} className="input" value={c.nameOpp} onChange={(e) => set({ nameOpp: e.target.value })} /></td>
                <td>{keyInput(c.id, c.key, (key) => set({ key }), true)}</td>
                <td><input id={`l-${c.id}`} className="input cbe-num" type="number" min={0} max={60} value={c.lead} onChange={(e) => set({ lead: Number(e.target.value) })} /></td>
                <td><input id={`g-${c.id}`} className="input cbe-num" type="number" min={0} max={60} value={c.lag} onChange={(e) => set({ lag: Number(e.target.value) })} /></td>
                <td>
                  {custom ? (
                    <button className="btn ghost sm danger" onClick={() => setDraft((d) => ({ ...d, customEvents: d.customEvents?.filter((x) => x.id !== c.id) }))}>Rimuovi</button>
                  ) : (
                    <input id={`d-${c.id}`} type="checkbox" checked={!c.disabled} onChange={(e) => set({ disabled: !e.target.checked })} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div>
        <button className="btn sm" onClick={addCustom}>Aggiungi evento</button>
      </div>
    </Dialog>
  );
}
