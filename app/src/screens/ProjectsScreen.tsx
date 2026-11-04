import { useEffect, useState } from "react";
import { useCommands } from "../lib/useCommands";
import { TeamMark } from "../components/TeamMark";
import { api } from "../api/client";
import type { ProjectSummary } from "../api/types";
import { ConfirmDialog } from "../components/Dialog";
import { formatDate, formatDuration } from "../lib/format";
import { navigate } from "../lib/router";
import { NewMatchDialog } from "./NewMatchDialog";
import "./ProjectsScreen.css";

export function ProjectsScreen() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  useCommands({ "projects:new": () => setCreating(true) });
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null);
  const [sampling, setSampling] = useState(false);

  // A match from open tracking and event data, to try the analysis without a provider.
  const createSample = async () => {
    setSampling(true);
    setError("");
    try {
      const { project } = await api.createSample("metrica3");
      navigate({ screen: "project", projectId: project.id, page: "analisi" });
    } catch (e) {
      setError((e as Error).message);
      setSampling(false);
    }
  };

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

  const open = (id: string) => navigate({ screen: "project", projectId: id, page: "gara" });

  return (
    <div className="projects">
      <header className="projects-head">
        <div className="brand">
          <PitchMark />
          <h1>MatchMind</h1>
        </div>
        <div className="projects-actions">
          <button className="btn ghost" onClick={createSample} disabled={sampling}
            title="Crea una gara con tracking ed eventi aperti (Metrica Sports, partita anonima): serve Internet la prima volta">
            {sampling ? "Scarico i dati aperti…" : "Partita di esempio"}
          </button>
          <button className="btn primary" onClick={() => setCreating(true)}>
            Nuova gara
          </button>
        </div>
      </header>

      <main className="projects-body">
        <div className="projects-title">
          <h2>Gare</h2>
          {projects && projects.length > 0 && <span className="muted">{projects.length} in archivio</span>}
        </div>
        {error && <div className="notice error">{error}</div>}
        {projects && projects.length === 0 && (
          <div className="projects-empty">
            <PitchMark large />
            <h3>Nessuna gara ancora</h3>
            <p className="muted">
              Crea la prima gara: indichi le squadre, colleghi il video della partita e puoi iniziare l'analisi.
            </p>
            <button className="btn primary" onClick={() => setCreating(true)}>
              Nuova gara
            </button>
          </div>
        )}
        <ul className="match-grid">
          {projects?.map((p) => (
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
                <div className="match-foot muted">
                  {p.video_count === 0 ? (
                    <span className="badge warn">Nessun video</span>
                  ) : (
                    <span>
                      {p.video_count} {p.video_count === 1 ? "video" : "video"} · {formatDuration(p.duration)}
                    </span>
                  )}
                  <span>Modificata {formatDate(p.updated_at)}</span>
                </div>
              </button>
              <button className="btn ghost sm match-delete" onClick={() => setDeleting(p)} aria-label={`Elimina ${p.name}`}>
                Elimina
              </button>
            </li>
          ))}
        </ul>
      </main>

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
