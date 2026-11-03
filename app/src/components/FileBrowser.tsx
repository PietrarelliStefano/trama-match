import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { FsListing } from "../api/types";
import { formatBytes } from "../lib/format";
import { Dialog } from "./Dialog";
import "./FileBrowser.css";

const LAST_DIR_KEY = "matchmind.lastVideoDir";

function readLastDir(): string | undefined {
  try {
    return localStorage.getItem(LAST_DIR_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

interface FileBrowserProps {
  title: string;
  /** "folder" picks the open folder instead of a video file. */
  mode?: "file" | "folder";
  /** Which files are listed: videos, or outside tracking and event data. */
  kind?: "video" | "data";
  initialPath?: string;
  onPick: (path: string) => void;
  onClose: () => void;
}

/** Picks a video by real path: the engine references the file, it never copies it. */
export function FileBrowser({ title, mode = "file", kind = "video", initialPath, onPick, onClose }: FileBrowserProps) {
  const [listing, setListing] = useState<FsListing | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [typed, setTyped] = useState("");

  const open = useCallback(async (path?: string, fallbackHome = false): Promise<void> => {
    setError("");
    try {
      const data = await api.browse(path, kind);
      setListing(data);
      setTyped(data.path);
      setSelected(null);
      try {
        localStorage.setItem(LAST_DIR_KEY, data.path);
      } catch {
        /* storage unavailable: only the convenience is lost */
      }
    } catch (e) {
      // The remembered folder may be gone (e.g. an unplugged disk): start from home.
      if (fallbackHome && path) return open(undefined);
      setError((e as Error).message);
    }
  }, [kind]);

  useEffect(() => {
    void open(initialPath ?? readLastDir(), true);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (path: string) => {
    onPick(path);
  };

  return (
    <Dialog
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Annulla
          </button>
          {mode === "folder" ? (
            <button className="btn primary" disabled={!listing} onClick={() => listing && pick(listing.path)}>
              Usa questa cartella
            </button>
          ) : (
            <button className="btn primary" disabled={!selected} onClick={() => selected && pick(selected)}>
              Aggiungi video
            </button>
          )}
        </>
      }
    >
      <div className="fb">
        <nav className="fb-side" aria-label="Posizioni">
          {listing?.shortcuts.map((s) => (
            <button
              key={s.path}
              className={`fb-shortcut${listing.path === s.path ? " active" : ""}`}
              onClick={() => void open(s.path)}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <div className="fb-main">
          <form
            className="fb-path"
            onSubmit={(e) => {
              e.preventDefault();
              void open(typed);
            }}
          >
            <button
              type="button"
              className="btn sm icon"
              disabled={!listing?.parent}
              onClick={() => listing?.parent && void open(listing.parent)}
              aria-label="Cartella superiore"
            >
              ↑
            </button>
            <input
              id="fb-path"
              className="input mono"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              aria-label="Percorso"
            />
          </form>
          {error && <div className="notice error">{error}</div>}
          <ul className="fb-list" role="listbox" aria-label="File e cartelle">
            {listing?.entries.length === 0 && <li className="fb-empty">{kind === "data" ? "Nessun file di dati o cartella qui." : "Nessun video o cartella qui."}</li>}
            {listing?.entries.map((entry) => (
              <li key={entry.path}>
                <button
                  className={`fb-row${selected === entry.path ? " selected" : ""}`}
                  onClick={() => (entry.is_dir ? void open(entry.path) : mode === "file" && setSelected(entry.path))}
                  onDoubleClick={() => !entry.is_dir && mode === "file" && pick(entry.path)}
                  disabled={!entry.is_dir && mode === "folder"}
                  role="option"
                  aria-selected={selected === entry.path}
                >
                  <span className="fb-icon" aria-hidden>
                    {entry.is_dir ? "▸" : "▶"}
                  </span>
                  <span className="fb-name">{entry.name}</span>
                  <span className="fb-size muted tabular">{entry.is_dir ? "" : formatBytes(entry.size)}</span>
                </button>
              </li>
            ))}
          </ul>
          {mode === "file" && (
            <p className="muted fb-hint">
              Il video resta dov'è: MatchMind salva solo il percorso, quindi non serve spazio aggiuntivo e l'apertura è
              immediata.
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
