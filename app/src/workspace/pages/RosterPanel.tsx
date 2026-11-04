import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { EspnMatch, Player, Project, TeamSide } from "../../api/types";

type Draft = Pick<Player, "number" | "name" | "role" | "starter" | "minutes" | "sub_in" | "sub_out" | "pos" | "slot_x" | "slot_y"> & { id?: string };

const ROLES = ["", "P", "D", "C", "A"];

/** "10 Mario Rossi C" → number, name, role. Starters are the first eleven. */
export function parseRoster(text: string): Draft[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      const m = /^(\d{1,3})[\s.)-]+(.+?)(?:\s+\(?([PDCA])\)?)?$/i.exec(line);
      const number = m ? Number(m[1]) : null;
      const name = (m ? m[2] : line).trim();
      const role = m?.[3]?.toUpperCase() ?? "";
      return { number, name, role, starter: i < 11 };
    });
}

/** Competition on ESPN from the one typed in the Gara page. */
export function guessLeague(competition: string): string {
  const c = competition.toLowerCase();
  if (c.includes("serie b")) return "serie_b";
  if (c.includes("coppa italia")) return "coppa_italia";
  if (c.includes("champions")) return "champions";
  if (c.includes("conference")) return "conference";
  if (c.includes("europa")) return "europa";
  if (c.includes("serie a")) return "serie_a";
  if (c.includes("premier")) return "premier_league";
  if (c.includes("bundesliga")) return "bundesliga";
  if (c.includes("ligue 1") || c.includes("ligue1")) return "ligue_1";
  if (c.includes("liga")) return "liga";
  return "";
}

const LEAGUES: [string, string][] = [
  ["serie_a", "Serie A"], ["serie_b", "Serie B"], ["coppa_italia", "Coppa Italia"], ["premier_league", "Premier League"],
  ["liga", "LaLiga"], ["bundesliga", "Bundesliga"], ["ligue_1", "Ligue 1"], ["champions", "Champions League"],
  ["europa", "Europa League"], ["conference", "Conference League"],
];

/** "↑58'" for who came on, "↓74'" for who went off. */
function subText(p: Draft): string {
  return [p.sub_in != null ? `↑${p.sub_in}'` : "", p.sub_out != null ? `↓${p.sub_out}'` : ""].filter(Boolean).join(" ");
}

interface Props {
  project: Project;
  /** The project changed (ESPN match and logos). */
  onChange?: (p: Project) => void;
}

export function RosterPanel({ project, onChange }: Props) {
  const [team, setTeam] = useState<TeamSide>(project.analysis_team || "home");
  const [all, setAll] = useState<Player[]>([]);
  const [draft, setDraft] = useState<Draft[]>([]);
  const [pasting, setPasting] = useState(false);
  const [paste, setPaste] = useState("");
  const [state, setState] = useState<"" | "saving" | "saved" | "error">("");
  const timer = useRef(0);
  const [finder, setFinder] = useState(false);
  const [league, setLeague] = useState(guessLeague(project.competition));
  const [found, setFound] = useState<EspnMatch[] | null>(null);
  const [formations, setFormations] = useState<Record<TeamSide, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [finderError, setFinderError] = useState("");

  const search = async () => {
    setBusy(true);
    setFinderError("");
    setFound(null);
    try {
      const r = await api.searchEspn(project.id, league);
      setFound(r.matches);
    } catch (e) {
      setFinderError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const importMatch = async (m: EspnMatch) => {
    setBusy(true);
    setFinderError("");
    try {
      const { project: updated, players, formations: f } = await api.importEspn(project.id, { league, event_id: m.id, swapped: m.swapped });
      onChange?.(updated);
      setFormations(f);
      setAll(players);
      setDraft(players.filter((p) => p.team === team));
      setFinder(false);
      setFound(null);
      setState("saved");
    } catch (e) {
      setFinderError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    api
      .listPlayers(project.id)
      .then((players) => {
        setAll(players);
        setDraft(players.filter((p) => p.team === team));
      })
      .catch(() => setState("error"));
    // Only on open: later the draft is the source of truth while editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const switchTeam = (t: TeamSide) => {
    setTeam(t);
    setDraft(all.filter((p) => p.team === t));
  };

  const save = (next: Draft[]) => {
    setDraft(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      setState("saving");
      try {
        const valid = next.filter((p) => p.name.trim());
        const saved = await api.savePlayers(project.id, team, valid);
        setAll(saved);
        // Keep rows still being typed; give saved rows their ids.
        const ids = saved.filter((p) => p.team === team).map((p) => p.id);
        let k = 0;
        setDraft((rows) => rows.map((r) => (r.name.trim() && k < ids.length ? { ...r, id: ids[k++] } : r)));
        setState("saved");
      } catch {
        setState("error");
      }
    }, 600);
  };

  const set = (i: number, patch: Partial<Draft>) => save(draft.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const names: Record<TeamSide, string> = { home: project.home_name, away: project.away_name };
  const starters = draft.filter((p) => p.starter).length;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Rose</h2>
        <span className="muted save-state">
          {state === "saving" && "Salvataggio…"}
          {state === "saved" && "Salvato"}
          {state === "error" && "Non salvato"}
        </span>
      </div>
      <div className="panel-body">
        <div className="roster-tabs" role="tablist">
          {(["home", "away"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={team === t} className={`part-tab${team === t ? " active" : ""}`} onClick={() => switchTeam(t)}>
              {names[t]} <span className="muted tabular">{all.filter((p) => p.team === t).length}</span>
            </button>
          ))}
        </div>
        {draft.length > 0 && (
          <table className="roster">
            <thead>
              <tr><th>N.</th><th>Nome</th><th>Ruolo</th><th title="Titolare">Tit.</th><th title="Minuti giocati e cambi">Min</th><th /></tr>
            </thead>
            <tbody>
              {draft.map((p, i) => (
                <tr key={i}>
                  <td>
                    <input id={`rn-${i}`} className="input roster-num mono" inputMode="numeric" value={p.number ?? ""}
                      onChange={(e) => set(i, { number: e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")) || 0 })} aria-label="Numero" />
                  </td>
                  <td><input id={`rname-${i}`} className="input" value={p.name} onChange={(e) => set(i, { name: e.target.value })} aria-label="Nome" /></td>
                  <td>
                    <select id={`rr-${i}`} className="select roster-role" value={p.role} onChange={(e) => set(i, { role: e.target.value, pos: "", slot_x: null, slot_y: null })} aria-label="Ruolo">
                      {ROLES.map((r) => <option key={r} value={r}>{r || "–"}</option>)}
                    </select>
                  </td>
                  <td><input id={`rs-${i}`} type="checkbox" checked={p.starter} onChange={(e) => set(i, { starter: e.target.checked })} aria-label="Titolare" /></td>
                  <td className="roster-min tabular muted" title={subText(p) || undefined}>
                    {p.minutes ? `${p.minutes}'` : p.minutes === 0 ? "–" : ""}
                    {p.sub_in != null && <span className="roster-sub in">↑</span>}
                    {p.sub_out != null && <span className="roster-sub out">↓</span>}
                  </td>
                  <td><button className="btn ghost sm" onClick={() => save(draft.filter((_, j) => j !== i))} aria-label="Togli">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {draft.length > 0 && (
          <div className="muted hint">
            {starters} titolari{formations?.[team] ? ` · modulo ${formations[team]}` : ""}
          </div>
        )}
        {pasting ? (
          <div className="roster-paste">
            <textarea
              id="roster-paste"
              className="input"
              rows={6}
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder={"Un giocatore per riga, i primi 11 sono i titolari:\n1 Carnesecchi P\n19 Djimsiti D\n…"}
              autoFocus
            />
            <div className="roster-actions">
              <button className="btn sm" onClick={() => setPasting(false)}>Annulla</button>
              <button
                className="btn sm primary"
                disabled={!paste.trim()}
                onClick={() => {
                  save([...draft, ...parseRoster(paste)]);
                  setPaste("");
                  setPasting(false);
                }}
              >
                Aggiungi alla rosa
              </button>
            </div>
          </div>
        ) : (
          <div className="roster-actions">
            <button className="btn sm" onClick={() => save([...draft, { number: null, name: "", role: "", starter: draft.length < 11 }])}>Aggiungi giocatore</button>
            <button className="btn sm" onClick={() => setPasting(true)}>Incolla elenco</button>
            <button className="btn sm" onClick={() => setFinder((f) => !f)}>Cerca formazioni</button>
          </div>
        )}
        {finder && (
          <div className="lineup-finder">
            <p className="muted">
              Rose da ESPN: numeri di maglia, ruoli, titolari, panchina, cambi e minuti giocati, più i loghi delle squadre. Cerca la
              partita tra {project.home_name} e {project.away_name}{project.match_date ? " vicino alla data della gara" : " in questa stagione"}.
            </p>
            <div className="roster-actions">
              <select className="select" value={league} onChange={(e) => setLeague(e.target.value)} aria-label="Competizione">
                <option value="">Competizione…</option>
                {LEAGUES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
              <button className="btn sm primary" disabled={!league || busy} onClick={() => void search()}>{busy && !found ? "Cerco…" : "Cerca"}</button>
            </div>
            {found && !found.length && <p className="muted">Nessuna partita giocata tra queste squadre. Controlla i nomi, la data o la competizione.</p>}
            {found?.map((m) => (
              <div key={m.id} className="lineup-match">
                <span className="tabular">{m.date.split("-").reverse().join("/")}</span>
                <span>{m.home} – {m.away} <b className="tabular">{m.home_goals}-{m.away_goals}</b></span>
                <button className="btn sm" disabled={busy} onClick={() => void importMatch(m)}>
                  {all.length ? "Importa (sostituisce le rose)" : "Importa"}
                </button>
              </div>
            ))}
            {finderError && <p className="report-error">{finderError}</p>}
            <p className="muted hint">Fonte: ESPN (servizio non ufficiale: se un giorno non risponde, le rose si possono sempre scrivere o incollare a mano).</p>
          </div>
        )}
      </div>
    </section>
  );
}
