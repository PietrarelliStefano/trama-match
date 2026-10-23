import { useState, type ChangeEvent } from "react";
import { api } from "../api/client";
import type { Project, ProjectInput } from "../api/types";
import { Dialog } from "../components/Dialog";

interface Props {
  onCreated: (project: Project) => void;
  onClose: () => void;
}

const today = () => new Date().toISOString().slice(0, 10);

export function NewMatchDialog({ onCreated, onClose }: Props) {
  const [form, setForm] = useState<ProjectInput>({
    home_name: "",
    away_name: "",
    competition: "",
    match_date: today(),
    venue: "",
    home_color: "#3b82f6",
    away_color: "#f97316",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof ProjectInput) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));
  const valid = form.home_name.trim() && form.away_name.trim();

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      onCreated(await api.createProject(form));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Nuova gara"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Annulla
          </button>
          <button className="btn primary" disabled={!valid || busy} onClick={submit}>
            Crea gara
          </button>
        </>
      }
    >
      <form
        className="new-match"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="team-row">
          <label className="field">
            <span>Squadra di casa</span>
            <input id="nm-home" className="input" value={form.home_name} onChange={set("home_name")} autoFocus placeholder="es. Atalanta" />
          </label>
          <label className="field">
            <span>Maglia</span>
            <input id="nm-home-color" type="color" className="color-input" value={form.home_color} onChange={set("home_color")} />
          </label>
        </div>
        <div className="team-row">
          <label className="field">
            <span>Squadra ospite</span>
            <input id="nm-away" className="input" value={form.away_name} onChange={set("away_name")} placeholder="es. Bologna" />
          </label>
          <label className="field">
            <span>Maglia</span>
            <input id="nm-away-color" type="color" className="color-input" value={form.away_color} onChange={set("away_color")} />
          </label>
        </div>
        <div className="two-col">
          <label className="field">
            <span>Competizione</span>
            <input id="nm-comp" className="input" value={form.competition} onChange={set("competition")} placeholder="es. Serie A, 8ª giornata" />
          </label>
          <label className="field">
            <span>Data</span>
            <input id="nm-date" type="date" className="input" value={form.match_date} onChange={set("match_date")} />
          </label>
        </div>
        <label className="field">
          <span>Stadio</span>
          <input id="nm-venue" className="input" value={form.venue} onChange={set("venue")} />
        </label>
        <p className="muted hint">
          Stemmi, formazioni e cambi si potranno recuperare in automatico quando sarà attiva la ricerca online. Per ora si
          inseriscono a mano.
        </p>
        {error && <div className="notice error">{error}</div>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
