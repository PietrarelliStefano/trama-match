import { useEffect, useState, type ChangeEvent } from "react";
import { api } from "../api/client";
import type { Project, ProjectInput, VideoGuess } from "../api/types";
import { DateField } from "../components/DateField";
import { Dialog } from "../components/Dialog";
import { FileBrowser } from "../components/FileBrowser";
import { notify } from "../lib/notify";
import { field } from "../../../vendor/trama/tokens";

interface Props {
  onCreated: (project: Project) => void;
  onClose: () => void;
  /** A video already chosen (dropped on the window): the dialog opens with it. */
  initialVideo?: string;
}

/** A video longer than this holds the whole match, both halves. */
const WHOLE_MATCH_S = 70 * 60;

type Found = VideoGuess["matches"][number];

/**
 * A new match starts from its video: the file name gives date and teams, ESPN
 * the competition, colours, rosters, substitutions and logos. Without a match
 * found (or without a video) the form is filled in by hand.
 */
export function NewMatchDialog({ onCreated, onClose, initialVideo }: Props) {
  const [form, setForm] = useState<ProjectInput>({
    home_name: "",
    away_name: "",
    competition: "",
    // Empty until known: today's date, left there by mistake, hid the match from the search for the rosters.
    match_date: "",
    venue: "",
    home_color: field.teamA,
    away_color: field.teamB,
  });
  const [video, setVideo] = useState<{ path: string; guess: VideoGuess } | null>(null);
  const [chosen, setChosen] = useState<Found | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const set = (key: keyof ProjectInput) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));
  const valid = form.home_name.trim() && form.away_name.trim();

  const pickVideo = async (path: string) => {
    setPicking(false);
    setBusy("Riconosco la partita…");
    setError("");
    try {
      const guess = await api.guessFromVideo(path);
      setVideo({ path, guess });
      if (guess.date) setForm((f) => ({ ...f, match_date: guess.date! }));
      if (guess.matches.length) choose(guess.matches[0]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  useEffect(() => {
    if (initialVideo) void pickVideo(initialVideo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialVideo]);

  const choose = (m: Found) => {
    setChosen(m);
    setForm((f) => ({
      ...f,
      home_name: m.home,
      away_name: m.away,
      competition: m.league_name,
      match_date: m.date,
      venue: m.venue || f.venue,
      home_color: m.home_color || f.home_color,
      away_color: m.away_color || f.away_color,
    }));
  };

  const submit = async () => {
    if (!valid || busy) return;
    setError("");
    try {
      setBusy("Creo la gara…");
      let project = await api.createProject(form);
      if (video) {
        setBusy("Collego il video…");
        await api.addVideo(project.id, video.path, video.guess.duration >= WHOLE_MATCH_S ? "ALTRO" : "1T");
      }
      if (chosen) {
        setBusy("Scarico rose, cambi e loghi da ESPN…");
        try {
          project = (await api.importEspn(project.id, { league: chosen.league, event_id: chosen.id, swapped: false })).project;
        } catch (e) {
          // The match is created anyway: the analyst is told, and rosters are searched again from Prepara.
          notify(`Gara creata, ma senza rose: ${(e as Error).message} Le trovi in Prepara › Partita e rose › Cerca formazioni.`, { ms: 12000 });
        }
      }
      onCreated(await api.getProject(project.id));
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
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
          <button className="btn primary" disabled={!valid || !!busy} onClick={submit}>
            {busy || "Crea gara"}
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
        <div className="nm-video">
          {video ? (
            <>
              <div>
                <div className="eyebrow">Video</div>
                <div className="mono nm-file" title={video.path}>{video.guess.file_name}</div>
              </div>
              <button type="button" className="btn ghost sm" onClick={() => setPicking(true)}>Cambia</button>
            </>
          ) : (
            <>
              <p className="muted">Parti dal video: squadre, data, competizione, colori, rose e loghi si riconoscono dal nome del file e da ESPN.</p>
              <button type="button" className="btn sm" onClick={() => setPicking(true)} disabled={!!busy}>Scegli il video…</button>
            </>
          )}
        </div>
        {video && video.guess.matches.length > 1 && (
          <div className="nm-matches">
            {video.guess.matches.map((m) => (
              <button type="button" key={m.id} className={`btn sm${chosen?.id === m.id ? " on" : ""}`} aria-pressed={chosen?.id === m.id} onClick={() => choose(m)}>
                {m.home} – {m.away} · {m.league_name}
              </button>
            ))}
          </div>
        )}
        {video && (
          <p className={`hint ${chosen ? "" : "muted"}`}>
            {chosen
              ? `Riconosciuta: ${chosen.home} – ${chosen.away}${chosen.home_goals != null ? ` ${chosen.home_goals}-${chosen.away_goals}` : ""}, ${chosen.league_name}. Alla creazione arrivano anche rose, cambi, minuti e loghi.`
              : video.guess.error ?? "Partita non riconosciuta dal nome del file: completa i dati qui sotto (le rose si cercano poi da Prepara)."}
          </p>
        )}
        <div className="team-row">
          <label className="field">
            <span>Squadra di casa</span>
            <input id="nm-home" className="input" value={form.home_name} onChange={set("home_name")} placeholder="es. Atalanta" />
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
          <DateField id="nm-date" label="Data" value={form.match_date} onChange={(iso) => setForm((f) => ({ ...f, match_date: iso }))} />
        </div>
        <label className="field">
          <span>Stadio</span>
          <input id="nm-venue" className="input" value={form.venue} onChange={set("venue")} />
        </label>
        {error && <div className="notice error">{error}</div>}
        <button type="submit" hidden />
      </form>
      {picking && <FileBrowser title="Scegli il video della partita" onPick={(p) => void pickVideo(p)} onClose={() => setPicking(false)} />}
    </Dialog>
  );
}
