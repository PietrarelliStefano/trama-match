import { useEffect, useState } from "react";
import { api } from "./api/client";
import type { Health } from "./api/types";
import { useRoute } from "./lib/router";
import { ProjectsScreen } from "./screens/ProjectsScreen";
import { Workspace } from "./workspace/Workspace";

export function App() {
  const route = useRoute();
  const [health, setHealth] = useState<Health | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let timer = 0;
    const check = () =>
      api
        .health()
        .then((h) => {
          setHealth(h);
          setOffline(false);
        })
        .catch(() => {
          setOffline(true);
          timer = window.setTimeout(check, 2000);
        });
    void check();
    return () => window.clearTimeout(timer);
  }, []);

  if (offline) {
    return (
      <div className="placeholder">
        <div className="spinner" />
        <h2>In attesa del motore di MatchMind</h2>
        <p className="muted">Il motore locale non risponde. Avvialo con ./start.sh dalla cartella del progetto.</p>
      </div>
    );
  }
  if (!health) return null;

  return (
    <>
      {!health.ffmpeg && (
        <div className="notice error app-banner">ffmpeg non è installato: i video non possono essere analizzati.</div>
      )}
      {route.screen === "projects" ? (
        <ProjectsScreen />
      ) : (
        <Workspace key={route.projectId} projectId={route.projectId} page={route.page} />
      )}
    </>
  );
}
