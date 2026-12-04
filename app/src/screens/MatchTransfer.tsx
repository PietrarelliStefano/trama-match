import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { ProjectSummary } from "../api/types";
import { Dialog } from "../components/Dialog";
import { FileBrowser } from "../components/FileBrowser";
import { formatBytes } from "../lib/format";
import { notify } from "../lib/notify";
import { navigate } from "../lib/router";
import { archiveName, importedMessage } from "./transferMessages";
import "./MatchTransfer.css";

const FOLDER_KEY = "trama-match.matchFiles.folder";

function rememberedFolder(): string {
  try {
    return localStorage.getItem(FOLDER_KEY) ?? "";
  } catch {
    return "";
  }
}

/** «Esporta la gara…» (F8): one file with tags, proposals, pre-analyses, montages, reports and logos; never the videos. */
export function ExportMatchDialog({ project, onClose }: { project: ProjectSummary; onClose: () => void }) {
  const [folder, setFolder] = useState(rememberedFolder);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // The first time: the Desktop, as the engine sees it.
  useEffect(() => {
    if (folder) return;
    let live = true;
    api.transferFolder().then((r) => live && setFolder((f) => f || r.folder)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setBusy(true);
    setError("");
    try {
      const file = await api.exportProject(project.id, folder.trim());
      try {
        localStorage.setItem(FOLDER_KEY, folder.trim());
      } catch {
        /* only the convenience is lost */
      }
      onClose();
      notify(`Gara esportata: ${file.name} (${formatBytes(file.size)}).`, {
        tone: "ok",
        action: { label: "Mostra nel Finder", run: () => void api.revealMatchFile(file.path).catch((e) => notify((e as Error).message)) },
      });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        title="Esporta la gara"
        onClose={onClose}
        footer={
          <>
            <button className="btn" onClick={onClose}>
              Annulla
            </button>
            <button className="btn primary" disabled={busy || !folder.trim()} onClick={start}>
              {busy ? "Esporto…" : "Esporta"}
            </button>
          </>
        }
      >
        <div className="mt-body">
          <p className="muted">
            Un file solo con tag, proposte, pre-analisi, montaggi, report e loghi di <b>{project.name}</b>, da riaprire su
            questo Mac o su un altro con «Importa una gara…». I video non ci sono: dopo l'importazione si ricollegano con
            «Trova il file…».
          </p>
          <div className="field">
            <span>Cartella</span>
            <div className="mt-folder">
              <input id="mt-folder" className="input mono" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Cartella" />
              <button className="btn" onClick={() => setPicking(true)}>
                Scegli…
              </button>
            </div>
          </div>
          <p className="muted mt-name">
            Nome del file: <span className="mono">{archiveName(project)}</span>
          </p>
          {error && <div className="notice error">{error}</div>}
        </div>
      </Dialog>
      {picking && (
        <FileBrowser
          title="Cartella in cui esportare la gara"
          mode="folder"
          initialPath={folder || undefined}
          onPick={(path) => {
            setFolder(path);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

/** «Importa una gara…» (F8): the .zip chosen with the file picker becomes a new match, opened in Gara. */
export function ImportMatch({ onClose, onImported }: { onClose: () => void; onImported?: () => void }) {
  const [busy, setBusy] = useState(false);
  const pick = async (path: string) => {
    setBusy(true);
    try {
      const result = await api.importProject(path);
      onClose();
      onImported?.();
      notify(importedMessage(result), { tone: "ok", ms: 10000 });
      navigate({ screen: "project", projectId: result.project.id, page: "gara" });
    } catch (e) {
      setBusy(false);
      notify((e as Error).message, { tone: "error", ms: 10000 });
    }
  };
  if (busy) {
    return (
      <Dialog title="Importa una gara" onClose={() => undefined}>
        <p className="muted">Importo la gara…</p>
      </Dialog>
    );
  }
  return <FileBrowser title="Importa una gara" kind="archive" onPick={(p) => void pick(p)} onClose={onClose} />;
}
