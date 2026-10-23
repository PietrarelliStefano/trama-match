import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { Player, Project, TeamSide } from "../../api/types";

type Draft = Pick<Player, "number" | "name" | "role" | "starter"> & { id?: string };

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

export function RosterPanel({ project }: { project: Project }) {
  const [team, setTeam] = useState<TeamSide>(project.analysis_team || "home");
  const [all, setAll] = useState<Player[]>([]);
  const [draft, setDraft] = useState<Draft[]>([]);
  const [pasting, setPasting] = useState(false);
  const [paste, setPaste] = useState("");
  const [state, setState] = useState<"" | "saving" | "saved" | "error">("");
  const timer = useRef(0);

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
              <tr><th>N.</th><th>Nome</th><th>Ruolo</th><th title="Titolare">Tit.</th><th /></tr>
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
                    <select id={`rr-${i}`} className="select roster-role" value={p.role} onChange={(e) => set(i, { role: e.target.value })} aria-label="Ruolo">
                      {ROLES.map((r) => <option key={r} value={r}>{r || "–"}</option>)}
                    </select>
                  </td>
                  <td><input id={`rs-${i}`} type="checkbox" checked={p.starter} onChange={(e) => set(i, { starter: e.target.checked })} aria-label="Titolare" /></td>
                  <td><button className="btn ghost sm" onClick={() => save(draft.filter((_, j) => j !== i))} aria-label="Togli">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {draft.length > 0 && <div className="muted hint">{starters} titolari</div>}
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
