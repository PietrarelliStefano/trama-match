import { ArrowDown, ArrowUp, X } from "lucide-react";
import { Icon } from "../../components/Icon";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { EspnMatch, Player, Project, TeamSide } from "../../api/types";
import { TeamMark } from "../../components/TeamMark";
import { formatItalianDate } from "../../lib/dates";
import { notify } from "../../lib/notify";
import { Select } from "../../components/Select";

type Draft = Pick<Player, "number" | "name" | "role" | "starter" | "minutes" | "sub_in" | "sub_out" | "pos" | "slot_x" | "slot_y"> & { id?: string };

const ROLES = ["", "P", "D", "C", "A"];

/**
 * After a save: the rows with a name get the ids of the saved players of that team, in order; rows still being
 * typed (no name) stay as they are. Only for the team that was saved: with the other team on screen nothing changes.
 */
export function withSavedIds<T extends { name: string; id?: string }>(rows: T[], savedTeam: string, shownTeam: string, ids: string[]): T[] {
  if (savedTeam !== shownTeam) return rows;
  let k = 0;
  return rows.map((r) => (r.name.trim() && k < ids.length ? { ...r, id: ids[k++] } : r));
}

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

/** Matches more than two days from the match's date: found in the season, to be checked before importing. */
export function farFromDate(matches: Pick<EspnMatch, "date">[], day: string): boolean {
  return !!day && matches.length > 0 && matches.every((m) => Math.abs(Date.parse(m.date) - Date.parse(day)) > 2 * 86_400_000);
}

/** "↑58'" for who came on, "↓74'" for who went off. */
function subText(p: Draft): string {
  return [p.sub_in != null ? `↑${p.sub_in}'` : "", p.sub_out != null ? `↓${p.sub_out}'` : ""].filter(Boolean).join(" ");
}

interface Props {
  project: Project;
  /** The project changed (ESPN match and logos). */
  onChange?: (p: Project) => void;
  /** Only this team, without the team tabs (the Gara page shows the two rosters side by side). */
  side?: TeamSide;
  /** With «Cerca formazioni» (ESPN): once on the page, it fills both teams. */
  finder?: boolean;
  /** Rosters of both teams were replaced (ESPN): whoever shows the other team reads it again. */
  onImported?: () => void;
}

export function RosterPanel({ project, onChange, side, finder: withFinder = true, onImported }: Props) {
  const [team, setTeam] = useState<TeamSide>(side ?? (project.analysis_team || "home"));
  const [all, setAll] = useState<Player[]>([]);
  const [draft, setDraft] = useState<Draft[]>([]);
  const [pasting, setPasting] = useState(false);
  const [paste, setPaste] = useState("");
  const [state, setState] = useState<"" | "saving" | "saved" | "error">("");
  const timer = useRef(0);
  // The rows waiting for the delayed save, with their team: switching team or leaving saves them at once.
  const pending = useRef<{ team: TeamSide; rows: Draft[] } | null>(null);
  const shownTeam = useRef(team);
  shownTeam.current = team;
  const alive = useRef(true);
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
      const { project: updated, players, formations: f, date_changed } = await api.importEspn(project.id, { league: m.league || league, event_id: m.id, swapped: m.swapped });
      onChange?.(updated);
      setFormations(f);
      setAll(players);
      setDraft(players.filter((p) => p.team === team));
      setFinder(false);
      setFound(null);
      setState("saved");
      // The outcome at the top of the window, wherever the page is scrolled.
      const n = (t: TeamSide) => players.filter((p) => p.team === t).length;
      const shape = (t: TeamSide) => (f?.[t] ? ` (${f[t]})` : "");
      notify(`Rose importate da ESPN: ${updated.home_name} ${n("home")} giocatori${shape("home")}, ${updated.away_name} ${n("away")}${shape("away")}, con cambi, minuti e loghi.${date_changed ? ` Data della gara corretta: ${formatItalianDate(updated.match_date)}.` : ""}`, { tone: "ok", ms: 9000 });
      onImported?.();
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

  const flush = async () => {
    window.clearTimeout(timer.current);
    const job = pending.current;
    pending.current = null;
    if (!job) return;
    if (alive.current) setState("saving");
    try {
      const saved = await api.savePlayers(project.id, job.team, job.rows.filter((p) => p.name.trim()));
      if (!alive.current) return;
      setAll(saved);
      // Keep rows still being typed; give saved rows their ids (only if that team is still the one on screen).
      const ids = saved.filter((p) => p.team === job.team).map((p) => p.id);
      setDraft((rows) => withSavedIds(rows, job.team, shownTeam.current, ids));
      setState("saved");
    } catch {
      if (alive.current) setState("error");
    }
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  // Leaving the page: what is still waiting is saved now, and no timer outlives the panel.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      void flushRef.current();
    };
  }, []);

  const switchTeam = (t: TeamSide) => {
    if (t === team) return;
    // The edits waiting belong to the team left behind: saved now, under that team.
    void flush();
    setTeam(t);
    setDraft(all.filter((p) => p.team === t));
  };

  const save = (next: Draft[]) => {
    setDraft(next);
    pending.current = { team, rows: next };
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 600);
  };

  const set = (i: number, patch: Partial<Draft>) => save(draft.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const names: Record<TeamSide, string> = { home: project.home_name, away: project.away_name };
  const starters = draft.filter((p) => p.starter).length;
  // With minutes for someone, an empty cell reads "–"; with none at all the cells stay empty and Gara hides the column.
  const anyMinutes = draft.some((p) => p.minutes != null || p.sub_in != null || p.sub_out != null);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="roster-title">
          {side ? (
            <>
              <TeamMark color={project[`${side}_color`]} logo={project[`${side}_logo`]} size={18} />
              {names[side]} <span className="muted tabular">{all.filter((p) => p.team === side).length || ""}</span>
            </>
          ) : "Rose"}
        </h2>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span className="muted save-state">
          {state === "saving" && "Salvataggio…"}
          {state === "saved" && "Salvato"}
          {state === "error" && "Non salvato"}
        </span>
        {withFinder && (
          <button className={`btn sm${finder ? " on" : ""}`} aria-pressed={finder} aria-expanded={finder} onClick={() => setFinder((f) => !f)}
            title="Rose delle due squadre, cambi, minuti e loghi da ESPN">
            Cerca formazioni
          </button>
        )}
        </div>
      </div>
      <div className="panel-body">
        {finder && (
          <div className="lineup-finder">
            <p className="muted">
              Rose da ESPN: numeri di maglia, ruoli, titolari, panchina, cambi e minuti giocati, più i loghi delle squadre. Cerca la
              partita tra {project.home_name} e {project.away_name}{project.match_date ? " vicino alla data della gara e, se non c'è, in tutta la stagione" : " in questa stagione"}.
            </p>
            <div className="roster-actions">
              <Select className="select" value={league} onChange={(value) => setLeague(value)} aria-label="Competizione">
                <option value="">Tutte le competizioni</option>
                {LEAGUES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </Select>
              <button className="btn sm" disabled={busy} onClick={() => void search()}>{busy && !found ? "Cerco…" : "Cerca"}</button>
            </div>
            {found && !found.length && <p className="muted">Nessuna partita giocata tra {project.home_name} e {project.away_name} nella stagione, in nessuna competizione. Controlla come sono scritti i nomi delle squadre, oppure incolla l'elenco dei giocatori.</p>}
            {found && farFromDate(found, project.match_date) && (
              <p className="muted">Nessuna partita vicino al {formatItalianDate(project.match_date)}: ecco quelle della stagione. Importando, la gara prende la data vera della partita.</p>
            )}
            {found?.map((m) => (
              <div key={m.id} className="lineup-match">
                <span className="tabular">{formatItalianDate(m.date) || m.date}</span>
                <span>{m.home} – {m.away} <b className="tabular">{m.home_goals}-{m.away_goals}</b>{m.league_name ? <span className="muted"> · {m.league_name}</span> : null}</span>
                <button className="btn sm" disabled={busy} onClick={() => void importMatch(m)}>
                  {all.length ? "Importa (sostituisce le rose)" : "Importa"}
                </button>
              </div>
            ))}
            {finderError && <p className="report-error">{finderError}</p>}
            <p className="muted hint">Fonte: ESPN (servizio non ufficiale: se un giorno non risponde, le rose si possono sempre scrivere o incollare a mano).</p>
          </div>
        )}
        {!side && <div className="roster-tabs" role="tablist">
          {(["home", "away"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={team === t} className={`part-tab${team === t ? " active" : ""}`} onClick={() => switchTeam(t)}>
              {names[t]} <span className="muted tabular">{all.filter((p) => p.team === t).length}</span>
            </button>
          ))}
        </div>}
        {draft.length === 0 && side && !pasting && (
          <p className="muted gara-empty">Nessun giocatore: cerca le formazioni da ESPN, incolla un elenco o aggiungili a mano.</p>
        )}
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
                    <Select id={`rr-${i}`} className="select roster-role" value={p.role} onChange={(value) => set(i, { role: value, pos: "", slot_x: null, slot_y: null })} aria-label="Ruolo">
                      {ROLES.map((r) => <option key={r} value={r}>{r || "–"}</option>)}
                    </Select>
                  </td>
                  <td><input id={`rs-${i}`} type="checkbox" checked={p.starter} onChange={(e) => set(i, { starter: e.target.checked })} aria-label="Titolare" /></td>
                  <td className="roster-min tabular muted" title={subText(p) || undefined}>
                    {p.minutes ? `${p.minutes}'` : p.minutes === 0 || anyMinutes ? "–" : ""}
                    {p.sub_in != null && <span className="roster-sub in"><Icon icon={ArrowUp} size={12} /></span>}
                    {p.sub_out != null && <span className="roster-sub out"><Icon icon={ArrowDown} size={12} /></span>}
                  </td>
                  <td><button className="btn ghost sm" onClick={() => save(draft.filter((_, j) => j !== i))} aria-label={`Togli ${p.name || "il giocatore"} dalla rosa`} title="Togli dalla rosa"><Icon icon={X} /></button></td>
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
          </div>
        )}
      </div>
    </section>
  );
}
