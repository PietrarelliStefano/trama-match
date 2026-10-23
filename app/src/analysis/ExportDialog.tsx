import { useState } from "react";
import { PART_LABELS, type Player, type Project, type TagEvent } from "../api/types";
import { Dialog } from "../components/Dialog";
import type { Codebook, Team } from "./codebook";
import { download, safeFileName, toCsv, toSportscodeXml } from "./exporters";

interface Props {
  project: Project;
  events: TagEvent[];
  team: Team;
  book: Codebook;
  players: Player[];
  currentVideoId: string;
  onClose: () => void;
}

export function ExportDialog({ project, events, team, book, players, currentVideoId, onClose }: Props) {
  const [format, setFormat] = useState<"csv" | "xml">("csv");
  const [videoId, setVideoId] = useState(currentVideoId);
  const teamName = team === "home" ? project.home_name : project.away_name;
  const base = safeFileName(`${project.home_name}-${project.away_name}_${teamName}`);

  const run = () => {
    if (format === "csv") {
      download(`${base}.csv`, toCsv(project, events, team, book, players), "text/csv;charset=utf-8");
    } else {
      const video = project.videos.find((v) => v.id === videoId);
      if (!video) return;
      download(`${base}_${video.part}.xml`, toSportscodeXml(project, video, events, team, book, players), "application/xml");
    }
    onClose();
  };

  return (
    <Dialog
      title="Esporta i tag"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Annulla</button>
          <button className="btn primary" onClick={run}>Esporta</button>
        </>
      }
    >
      <p className="muted hint">I nomi sono dal punto di vista di <b>{teamName}</b>. Per l'altra squadra cambia la squadra analizzata ed esporta di nuovo.</p>
      <label className="export-option">
        <input type="radio" name="fmt" checked={format === "csv"} onChange={() => setFormat("csv")} />
        <span>
          <b>CSV per Excel</b>
          <span className="muted">Tutte le parti della gara, una riga per tag, con minuto, esito, zona e descrittori.</span>
        </span>
      </label>
      <label className="export-option">
        <input type="radio" name="fmt" checked={format === "xml"} onChange={() => setFormat("xml")} />
        <span>
          <b>XML Sportscode / Hudl</b>
          <span className="muted">Un file per video, da importare insieme al video corrispondente.</span>
        </span>
      </label>
      {format === "xml" && (
        <label className="field">
          <span>Video</span>
          <select id="exp-video" className="select" value={videoId} onChange={(e) => setVideoId(e.target.value)}>
            {project.videos.map((v) => (
              <option key={v.id} value={v.id}>{PART_LABELS[v.part]} · {v.file_name}</option>
            ))}
          </select>
        </label>
      )}
    </Dialog>
  );
}
