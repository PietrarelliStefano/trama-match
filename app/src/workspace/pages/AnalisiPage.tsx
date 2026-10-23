import { useState } from "react";
import { api } from "../../api/client";
import { PART_LABELS, type Project } from "../../api/types";
import { VideoPlayer } from "../../components/VideoPlayer";
import "./AnalisiPage.css";

interface Props {
  project: Project;
  goToGara: () => void;
}

export function AnalisiPage({ project, goToGara }: Props) {
  const ready = project.videos.filter((v) => v.ready);
  const [videoId, setVideoId] = useState<string | null>(ready[0]?.id ?? null);
  const video = ready.find((v) => v.id === videoId) ?? ready[0] ?? null;

  if (!video) {
    return (
      <div className="placeholder">
        <h2>Nessun video pronto</h2>
        <p className="muted">Collega il video della partita nella pagina Gara per iniziare l'analisi.</p>
        <button className="btn primary" onClick={goToGara}>
          Vai a Gara
        </button>
      </div>
    );
  }

  return (
    <div className="analisi">
      <div className="analisi-left">
        {ready.length > 1 && (
          <div className="part-tabs" role="tablist" aria-label="Parte di gara">
            {ready.map((v) => (
              <button
                key={v.id}
                role="tab"
                aria-selected={v.id === video.id}
                className={`part-tab${v.id === video.id ? " active" : ""}`}
                onClick={() => setVideoId(v.id)}
              >
                {PART_LABELS[v.part]}
              </button>
            ))}
          </div>
        )}
        <div className="analisi-player">
          <VideoPlayer src={api.streamUrl(project.id, video)} fps={video.fps} />
        </div>
        <div className="analisi-timeline panel">
          <span className="badge">In arrivo · fase 1</span>
          <span className="muted">Timeline degli eventi taggati</span>
        </div>
      </div>
      <aside className="analisi-right panel">
        <span className="badge">In arrivo · fase 1</span>
        <h2>Pulsantiera</h2>
        <p className="muted">
          Scelta della squadra di riferimento, momenti di gioco (FP, FNP, TP, TN), palle inattive, eventi e descrittori.
        </p>
        <p className="muted shortcuts">
          Già attivi: spazio play/pausa · ← → ±2 s (⇧ ±10 s) · , . fotogramma · ↑ ↓ velocità · J K L
        </p>
      </aside>
    </div>
  );
}
