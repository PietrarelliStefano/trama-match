import { FileArchive, FileText, FileVideo, Folder } from "lucide-react";
import { Icon } from "./Icon";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../api/client";
import type { FsListing } from "../api/types";
import { formatBytes } from "../lib/format";
import { Dialog } from "./Dialog";
import "./FileBrowser.css";

type FileKind = "video" | "data" | "archive";
/** What is remembered apart: videos, data files, and the folders chosen as a destination (exports). */
type Memory = FileKind | "folder";

/** The last folder opened, one per kind of file (a video and a data file rarely live together), kept between launches. */
const lastDirKey = (kind: Memory) => `trama-match.lastDir.${kind}`;
const OLD_LAST_DIR_KEY = "trama-match.lastVideoDir";

export function readLastDir(kind: Memory, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): string | undefined {
  try {
    return storage?.getItem(lastDirKey(kind)) ?? (kind === "video" ? storage?.getItem(OLD_LAST_DIR_KEY) : null) ?? undefined;
  } catch {
    return undefined;
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** The entries whose name has every word typed (case and accents do not count), in the order of the folder. */
export function filterEntries<T extends { name: string }>(entries: T[], typed: string): T[] {
  const words = plain(typed).split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter((e) => words.every((w) => plain(e.name).includes(w)));
}

const EMPTY: Record<FileKind, string> = {
  video: "Nessun video o cartella qui.",
  data: "Nessun file di dati o cartella qui.",
  archive: "Nessuna gara esportata (.zip) o cartella qui.",
};
const FILE_ICON = { video: FileVideo, data: FileText, archive: FileArchive };

interface FileBrowserProps {
  title: string;
  /** "folder" picks the open folder instead of a video file. */
  mode?: "file" | "folder";
  /** Which files are listed: videos, outside tracking and event data, or matches exported by Trama Match (.zip). */
  kind?: FileKind;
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
  const memory: Memory = mode === "folder" ? "folder" : kind;
  const [filter, setFilter] = useState("");
  const filterBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const open = useCallback(async (path?: string, fallbackHome = false): Promise<void> => {
    setError("");
    try {
      const data = await api.browse(path, kind);
      setListing(data);
      setTyped(data.path);
      setSelected(null);
      setFilter("");
      try {
        localStorage.setItem(lastDirKey(memory), data.path);
      } catch {
        /* storage unavailable: only the convenience is lost */
      }
    } catch (e) {
      // The remembered folder may be gone (e.g. an unplugged disk): start from home.
      if (fallbackHome && path) return open(undefined);
      setError((e as Error).message);
    }
  }, [kind, memory]);

  useEffect(() => {
    // Last folder used for this kind of file; the first time the engine opens the `Video` folder (or the home).
    void open(initialPath ?? readLastDir(memory), true);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (path: string) => {
    onPick(path);
  };

  // Every folder opened leaves the keyboard on the filter: type, ↑ ↓, Invio.
  useEffect(() => {
    if (listing) filterBox.current?.focus();
  }, [listing]);

  const shown = useMemo(() => filterEntries(listing?.entries ?? [], filter), [listing, filter]);
  // The row the keyboard is on: the selected file, or the first row while filtering.
  const [cursor, setCursor] = useState(0);
  useEffect(() => setCursor(0), [filter, listing]);
  const activate = (entry: FsListing["entries"][number]) => {
    if (entry.is_dir) void open(entry.path);
    else if (mode === "file") {
      if (selected === entry.path) pick(entry.path);
      else setSelected(entry.path);
    }
  };
  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.min(shown.length - 1, Math.max(0, cursor + (e.key === "ArrowDown" ? 1 : -1)));
      setCursor(next);
      const entry = shown[next];
      if (entry && !entry.is_dir && mode === "file") setSelected(entry.path);
      list.current?.querySelectorAll("li")[next]?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const entry = shown[cursor];
      if (entry) activate(entry);
    } else if (e.key === "Backspace" && !filter && listing?.parent) {
      e.preventDefault();
      void open(listing.parent);
    } else if (e.key === "Escape" && filter) {
      e.stopPropagation();
      setFilter("");
    }
  };
  // Typing anywhere in the list goes to the filter (type-ahead, as in the Finder).
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
      filterBox.current?.focus();
    }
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
              {kind === "video" ? "Scegli il video" : "Scegli il file"}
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
              className={`fb-shortcut${listing.path === s.path ? " active" : ""}${s.label.startsWith("Video") ? " video" : ""}`}
              title={s.path}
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
          <input
            id="fb-filter"
            ref={filterBox}
            className="input fb-filter"
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={onFilterKey}
            placeholder="Scrivi per filtrare · ↑ ↓ per scegliere · Invio per aprire"
            aria-label="Filtra i file di questa cartella"
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
          {error && <div className="notice error">{error}</div>}
          <ul className="fb-list" role="listbox" aria-label="File e cartelle" ref={list} onKeyDown={onListKey}>
            {listing?.entries.length === 0 && <li className="fb-empty">{EMPTY[kind]}</li>}
            {listing && listing.entries.length > 0 && shown.length === 0 && <li className="fb-empty">Niente con «{filter.trim()}» in questa cartella.</li>}
            {shown.map((entry, i) => (
              <li key={entry.path}>
                <button
                  className={`fb-row${selected === entry.path ? " selected" : ""}${i === cursor && filter ? " cursor" : ""}`}
                  onClick={() => (entry.is_dir ? void open(entry.path) : mode === "file" && setSelected(entry.path))}
                  onDoubleClick={() => !entry.is_dir && mode === "file" && pick(entry.path)}
                  disabled={!entry.is_dir && mode === "folder"}
                  role="option"
                  aria-selected={selected === entry.path}
                >
                  <span className="fb-icon" aria-hidden>
                    <Icon icon={entry.is_dir ? Folder : FILE_ICON[kind]} />
                  </span>
                  <span className="fb-name">{entry.name}</span>
                  <span className="fb-size muted tabular">{entry.is_dir ? "" : formatBytes(entry.size)}</span>
                </button>
              </li>
            ))}
          </ul>
          {mode === "file" && kind === "video" && (
            <p className="muted fb-hint">
              Il video resta dov'è: Trama Match salva solo il percorso, quindi non serve spazio aggiuntivo e l'apertura è
              immediata.
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
