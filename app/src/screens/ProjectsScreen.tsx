import { useEffect, useMemo, useState } from "react";
import { useCommands } from "../lib/useCommands";
import { TeamMark } from "../components/TeamMark";
import { api } from "../api/client";
import type { ExternalSample, ProjectSummary } from "../api/types";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { formatDate, formatDuration } from "../lib/format";
import { navigate } from "../lib/router";
import { NewMatchDialog } from "./NewMatchDialog";
import { workChips, workStage } from "./workStatus";
import "./ProjectsScreen.css";

export type SortKey = "recent" | "date" | "name" | "work";

const SORTS: Record<SortKey, string> = {
  recent: "Modificate di recente",
  date: "Data della partita",
  name: "Nome",
  work: "Stato del lavoro",
};
const SORT_KEY = "matchmind.projects.sort";

function readSort(): SortKey {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return v === "date" || v === "name" || v === "work" ? v : "recent";
  } catch {
    return "recent";
  }
}

/** Projects matching the search text (any word, in names, teams, competition, venue), in the chosen order. */
export function visibleProjects(projects: ProjectSummary[], query: string, sort: SortKey): ProjectSummary[] {
  const words = query.toLocaleLowerCase("it").split(/\s+/).filter(Boolean);
  const found = projects.filter((p) => {
    const text = [p.name, p.home_name, p.away_name, p.competition, p.venue, p.match_date].join(" ").toLocaleLowerCase("it");
    return words.every((w) => text.includes(w));
  });
  const byName = (a: ProjectSummary, b: ProjectSummary) => a.name.localeCompare(b.name, "it", { sensitivity: "base" });
  if (sort === "name") return found.sort(byName);
  if (sort === "date") return found.sort((a, b) => (b.match_date || "").localeCompare(a.match_date || "") || byName(a, b));
  const byRecent = (a: ProjectSummary, b: ProjectSummary) => b.updated_at.localeCompare(a.updated_at);
  // By state: what is left to do first (to start, then proposals to review… down to the matches already in a report).
  if (sort === "work") return found.sort((a, b) => workStage(a.work) - workStage(b.work) || byRecent(a, b));
  return found.sort(byRecent);
}

export function ProjectsScreen() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  useCommands({ "projects:new": () => setCreating(true) });
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null);
  const [sampling, setSampling] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>(readSort);

  const open = (id: string) => navigate({ screen: "project", projectId: id, page: "gara" });

  // A match from open tracking and event data, to try the analysis without a provider: the project is created at
  // once and filled in the background (the Gara page shows the import's progress).
  const createSample = () => setSampling(true);

  const load = () =>
    api
      .listProjects()
      .then((p) => {
        setProjects(p);
        setError("");
      })
      .catch((e: Error) => setError(e.message));

  useEffect(() => {
    void load();
  }, []);

  const changeSort = (value: SortKey) => {
    setSort(value);
    try {
      localStorage.setItem(SORT_KEY, value);
    } catch {
      // Private window or blocked storage: the order is just not remembered.
    }
  };

  const shown = useMemo(() => (projects ? visibleProjects(projects, query, sort) : []), [projects, query, sort]);
  const sampleTitle = "Crea una gara con dati aperti (tracking o eventi) per provare l'analisi: serve Internet la prima volta";

  return (
    <div className="projects">
      <header className="projects-head">
        <div className="brand">
          <PitchMark />
          <h1>MatchMind</h1>
        </div>
        <div className="projects-actions">
          <button className="btn primary" onClick={() => setCreating(true)}>
            Nuova gara
          </button>
        </div>
      </header>

      <main className="projects-body">
        <div className="projects-title">
          <h2>Gare</h2>
          {projects && projects.length > 0 && (
            <span className="muted tabular">
              {shown.length === projects.length ? `${projects.length} in archivio` : `${shown.length} di ${projects.length}`}
            </span>
          )}
          {projects && projects.length > 0 && (
            <div className="projects-tools">
              <input
                id="projects-search"
                className="input projects-search"
                type="search"
                placeholder="Cerca squadra, competizione…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Cerca tra le gare"
              />
              <select
                id="projects-sort"
                className="select projects-sort"
                value={sort}
                onChange={(e) => changeSort(e.target.value as SortKey)}
                aria-label="Ordina le gare"
              >
                {(Object.keys(SORTS) as SortKey[]).map((k) => (
                  <option key={k} value={k}>
                    {SORTS[k]}
                  </option>
                ))}
              </select>
              <button className="btn ghost bordered" onClick={createSample} disabled={sampling} title={sampleTitle}>
                Partita di esempio
              </button>
            </div>
          )}
        </div>
        {error && <div className="notice error">{error}</div>}
        {projects && projects.length === 0 && (
          <div className="projects-empty">
            <PitchMark large />
            <h3>Nessuna gara ancora</h3>
            <p className="muted">
              Crea la prima gara: indichi le squadre, colleghi il video della partita e puoi iniziare l'analisi. Per
              provare subito ci sono due partite di esempio con dati aperti (tracking ed eventi).
            </p>
            <div className="projects-empty-actions">
              <button className="btn primary" onClick={() => setCreating(true)}>
                Nuova gara
              </button>
              <button className="btn ghost bordered" onClick={createSample} disabled={sampling} title={sampleTitle}>
                Partita di esempio
              </button>
            </div>
            <p className="muted hint">Le partite di esempio scaricano i dati da Internet la prima volta.</p>
          </div>
        )}
        {projects && projects.length > 0 && shown.length === 0 && (
          <p className="muted projects-none">
            Nessuna gara corrisponde a «{query.trim()}».{" "}
            <button className="btn ghost sm bordered" onClick={() => setQuery("")}>
              Mostra tutte
            </button>
          </p>
        )}
        <ul className="match-grid">
          {shown.map((p) => (
            <li key={p.id} className="match-card">
              <button className="match-open" onClick={() => open(p.id)} aria-label={`Apri ${p.name}`}>
                <div className="match-meta eyebrow">
                  {[p.competition, formatDate(p.match_date)].filter(Boolean).join(" · ") || "Gara"}
                </div>
                <div className="match-teams">
                  <span className="team">
                    <TeamMark color={p.home_color} logo={p.home_logo} size={20} />
                    {p.home_name}
                  </span>
                  <span className="team">
                    <TeamMark color={p.away_color} logo={p.away_logo} size={20} />
                    {p.away_name}
                  </span>
                </div>
                <div className="match-work" aria-label="Stato del lavoro">
                  {workChips(p.work).map((chip) => (
                    <span key={chip.key} className={`badge tabular work-chip${chip.tone ? ` ${chip.tone}` : ""}`} title={chip.title}>
                      {chip.label}
                    </span>
                  ))}
                </div>
                <div className="match-foot muted">
                  {p.video_count === 0 ? (
                    <span className="badge warn">Nessun video</span>
                  ) : (
                    <span className="tabular">
                      {p.video_count} video · {formatDuration(p.duration)}
                    </span>
                  )}
                  <span>Modificata {formatDate(p.updated_at)}</span>
                </div>
              </button>
              <button
                className="btn ghost sm match-delete"
                onClick={() => setDeleting(p)}
                aria-label={`Elimina ${p.name}`}
                title="Elimina la gara"
              >
                Elimina
              </button>
            </li>
          ))}
        </ul>
      </main>

      {sampling && <SampleDialog onClose={() => setSampling(false)} onCreated={open} />}
      {creating && (
        <NewMatchDialog
          onClose={() => setCreating(false)}
          onCreated={(project) => {
            setCreating(false);
            open(project.id);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title="Elimina gara"
          message={
            <>
              Vuoi eliminare <b>{deleting.name}</b>? Si perdono i dati di MatchMind (tag, montaggi, report). I file video
              originali restano dove sono.
            </>
          }
          confirmLabel="Elimina gara"
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const target = deleting;
            setDeleting(null);
            try {
              await api.deleteProject(target.id);
            } catch (e) {
              setError((e as Error).message);
            }
            void load();
          }}
        />
      )}
    </div>
  );
}

/** Small pitch outline used as the app mark. */
export function PitchMark({ large }: { large?: boolean }) {
  const size = large ? 56 : 22;
  return (
    <svg width={size} height={size * 0.68} viewBox="0 0 105 68" aria-hidden className="pitch-mark">
      <rect x="1.5" y="1.5" width="102" height="65" rx="2" fill="none" stroke="currentColor" strokeWidth="3" />
      <line x1="52.5" y1="1.5" x2="52.5" y2="66.5" stroke="currentColor" strokeWidth="3" />
      <circle cx="52.5" cy="34" r="9.15" fill="none" stroke="currentColor" strokeWidth="3" />
      <rect x="1.5" y="13.85" width="16.5" height="40.3" fill="none" stroke="currentColor" strokeWidth="3" />
      <rect x="87" y="13.85" width="16.5" height="40.3" fill="none" stroke="currentColor" strokeWidth="3" />
    </svg>
  );
}

/** The open sample matches, each with what it contains; choosing one creates its project and opens it in Gara. */
function SampleDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (projectId: string) => void }) {
  const [samples, setSamples] = useState<ExternalSample[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .externalProviders()
      .then((r) => setSamples(r.samples))
      .catch((e: Error) => setError(e.message));
  }, []);

  const choose = async (id: string) => {
    setBusy(id);
    setError("");
    try {
      const { project } = await api.createSample(id);
      onCreated(project.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
    }
  };

  return (
    <Dialog title="Partita di esempio" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        La gara si crea subito e si riempie da sola: il caricamento dei dati si segue nella pagina Gara.
      </p>
      {error && <div className="notice error">{error}</div>}
      {!samples && !error && <p className="muted">Carico l'elenco…</p>}
      <div style={{ display: "grid", gap: 10 }}>
        {samples?.map((s) => (
          <button
            key={s.id}
            className="btn ghost bordered sample-choice"
            style={{ display: "grid", gap: 4, textAlign: "left", padding: "10px 12px", height: "auto", whiteSpace: "normal" }}
            disabled={!!busy}
            onClick={() => void choose(s.id)}
          >
            <strong>{busy === s.id ? "Creo la gara…" : s.label}</strong>
            <span>{s.description}</span>
            <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>
              {s.credit}
            </span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
