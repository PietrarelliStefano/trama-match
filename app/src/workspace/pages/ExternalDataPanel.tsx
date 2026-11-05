import { useEffect, useState } from "react";
import { api, ApiError } from "../../api/client";
import type { ExternalImport, ExternalProvider, ExternalSummary, Project } from "../../api/types";
import { FileBrowser } from "../../components/FileBrowser";
import { SportscodeImport } from "./SportscodeImport";

interface Props {
  project: Project;
  /** After an import: the project (roster, analysis, tags) changed. */
  onImported: () => Promise<void>;
}

/** Tracking and event data from an outside provider, placed on the videos by the kickoff marks. */
export function ExternalDataPanel({ project, onImported }: Props) {
  const [providers, setProviders] = useState<ExternalProvider[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ExternalImport>({ provider: "", files: {}, tracking: true, events: "proposed", roster: true });
  const [picking, setPicking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<ExternalSummary | null>(null);

  useEffect(() => {
    if (!open || providers.length) return;
    api
      .externalProviders()
      .then((r) => {
        setProviders(r.providers);
        setForm((f) => ({ ...f, provider: f.provider || r.providers[0]?.id || "" }));
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, [open, providers.length]);

  const provider = providers.find((p) => p.id === form.provider);
  const ready = !!provider && provider.files.every((f) => f.optional || form.files[f.role]);
  const run = async () => {
    setBusy(true);
    setError("");
    setDone(null);
    try {
      setDone(await api.importExternal(project.id, form));
      await onImported();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel external">
      <div className="panel-head">
        <h2>Dati esterni</h2>
        <button className="btn sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Chiudi" : "Importa…"}
        </button>
      </div>
      <div className="panel-body">
        <p className="muted external-help">Tracking ed eventi di un fornitore (o di un dataset aperto) per questa partita.</p>
      {open && (
        <div className="external-body">
          <label className="field">
            <span>Fornitore e formato</span>
            <select className="select" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value, files: {} })}>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {provider?.files.map((f) => (
            <div key={f.role} className="external-file">
              <span className="external-file-label">
                {f.label}
                {f.optional && <span className="muted"> · facoltativo</span>}
              </span>
              <span className="external-file-path mono" title={form.files[f.role] ?? ""}>
                {form.files[f.role]?.split("/").pop() ?? <span className="muted">nessun file</span>}
              </span>
              <button className="btn ghost sm" onClick={() => setPicking(f.role)}>
                Scegli…
              </button>
            </div>
          ))}
          <label className="check">
            <input type="checkbox" checked={form.tracking} onChange={(e) => setForm({ ...form, tracking: e.target.checked })} />
            Tracking al posto della pre-analisi AI (vista dall'alto, heat map, proposte)
          </label>
          <label className="check">
            <input type="checkbox" checked={form.roster} onChange={(e) => setForm({ ...form, roster: e.target.checked })} />
            Rose dai dati (solo se ancora vuote)
          </label>
          <label className="field">
            <span>Eventi</span>
            <select className="select" value={form.events} onChange={(e) => setForm({ ...form, events: e.target.value as ExternalImport["events"] })}>
              <option value="proposed">Da rivedere, nella coda Proposte</option>
              <option value="confirmed">Già confermati come tag</option>
              <option value="none">Non importare</option>
            </select>
          </label>
          <p className="muted external-help">
            I dati vengono messi sul video con il calcio d'inizio e l'inizio del 2° tempo segnati qui sopra: segnali prima di importare.
          </p>
          {error && <div className="notice error">{error}</div>}
          {done && (
            <div className="notice">
              Importati da {done.source}: {done.samples ? `${done.samples} posizioni su ${done.videos} video, ` : ""}
              {done.tags} tag{done.players ? `, ${done.players} giocatori in rosa` : ""}.
            </div>
          )}
          <button className="btn primary" disabled={!ready || busy} onClick={run}>
            {busy ? "Importazione…" : "Importa"}
          </button>
        </div>
      )}
        <SportscodeImport project={project} />
      </div>
      {picking && (
        <FileBrowser
          title={provider?.files.find((f) => f.role === picking)?.label ?? "Scegli il file"}
          kind="data"
          onPick={(path) => {
            setForm((f) => ({ ...f, files: { ...f.files, [picking]: path } }));
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </section>
  );
}
