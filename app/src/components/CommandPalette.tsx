import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { Video } from "../api/types";
import { commands } from "../lib/commands";
import { shortItalianDate } from "../lib/dates";
import { notify } from "../lib/notify";
import { minuteLabel, minuteTarget, paletteItems, type PaletteContext, type PaletteItem } from "../lib/palette";
import { navigate, type Route } from "../lib/router";
import { requestSeek } from "../lib/seekRequest";
import "./CommandPalette.css";

interface Props {
  route: Route;
  onClose: () => void;
}

/**
 * ⌘K: every command of the menus, «vai al minuto» and the matches, in one field, keyboard only
 * (↑ ↓ to move, Invio to run, Esc to close). The rows come from lib/palette.ts.
 */
export function CommandPalette({ route, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [matches, setMatches] = useState<PaletteContext["matches"]>([]);
  const [videos, setVideos] = useState<Video[] | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const projectId = route.screen === "project" ? route.projectId : undefined;

  useEffect(() => {
    api.listProjects()
      .then((all) => setMatches(all.map((p) => ({ id: p.id, name: p.name, competition: p.competition, date: shortItalianDate(p.match_date) }))))
      .catch(() => undefined);
    if (projectId) api.getProject(projectId).then((p) => setVideos(p.videos)).catch(() => undefined);
  }, [projectId]);
  useEffect(() => () => {
    if (opener?.isConnected) opener.focus();
  }, [opener]);

  const items = useMemo(
    () => paletteItems(query, { inProject: !!projectId, page: route.screen === "project" ? route.page : undefined, matches, currentProjectId: projectId }),
    [query, matches, projectId, route],
  );
  useEffect(() => setCursor(0), [query]);
  useEffect(() => {
    list.current?.children[cursor]?.scrollIntoView?.({ block: "nearest" });
  }, [cursor]);

  const run = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    if (item.kind === "command") {
      // After the palette is gone: a command may open a dialog of its own.
      window.setTimeout(() => commands.run(item.command), 0);
    } else if (item.kind === "match") {
      navigate({ screen: "project", projectId: item.projectId, page: "gara" });
    } else if (projectId) {
      const target = videos ? minuteTarget(videos.filter((v) => v.ready), item.minute) : null;
      if (!target) {
        notify(`Non so dov'è il minuto ${minuteLabel(item.minute)} nel video: imposta il calcio d'inizio (e l'inizio del 2° tempo) nella pagina Gara.`, { tone: "warn" });
        return;
      }
      requestSeek({ projectId, ...target });
      navigate({ screen: "project", projectId, page: "analisi" });
    }
  };

  let lastGroup = "";
  return (
    <div
      className="scrim palette-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Cerca un comando o una gara">
        <input
          id="palette-input"
          className="input palette-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={projectId ? "Comando, gara o minuto (es. 37:20)…" : "Comando o gara…"}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={items[cursor] ? `palette-${cursor}` : undefined}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const n = items.length;
              if (n) setCursor((c) => (c + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
            } else if (e.key === "Enter") {
              e.preventDefault();
              run(items[cursor]);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if (e.key === "Tab") {
              e.preventDefault(); // one field: the focus stays here
            }
          }}
        />
        <ul className="palette-list" id="palette-list" role="listbox" ref={list}>
          {items.length === 0 && <li className="palette-empty muted">Nessun comando o gara con «{query.trim()}».</li>}
          {items.map((item, i) => {
            const head = item.group !== lastGroup ? item.group : "";
            lastGroup = item.group;
            return (
              <li
                key={item.id}
                id={`palette-${i}`}
                role="option"
                aria-selected={i === cursor}
                className={`palette-row${i === cursor ? " active" : ""}${head && i > 0 ? " first" : ""}`}
                onMouseMove={() => setCursor(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run(item)}
              >
                <span className="palette-group muted">{head}</span>
                <span className="palette-label">{item.label}</span>
                {item.kind === "match" && <span className="palette-detail muted">{item.detail}</span>}
                {item.kind === "command" && item.keys && <kbd>{item.keys}</kbd>}
              </li>
            );
          })}
        </ul>
        <div className="palette-foot muted">
          <span><kbd>↑</kbd> <kbd>↓</kbd> scegli</span>
          <span><kbd>Invio</kbd> esegui</span>
          <span><kbd>Esc</kbd> chiudi</span>
        </div>
      </div>
    </div>
  );
}
