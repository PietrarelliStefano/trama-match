import { useEffect, useState } from "react";
import { api } from "./api/client";
import type { Health } from "./api/types";
import { CommandNotice } from "./components/CommandNotice";
import { CommandPalette } from "./components/CommandPalette";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { isTyping } from "./lib/keys";
import { useCommands } from "./lib/useCommands";
import { navigate, useRoute } from "./lib/router";
import { ProjectsScreen } from "./screens/ProjectsScreen";
import { Workspace } from "./workspace/Workspace";

export function App() {
  const route = useRoute();
  const [health, setHealth] = useState<Health | null>(null);
  const [offline, setOffline] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [palette, setPalette] = useState(false);
  useCommands({ "help:shortcuts": () => setShortcuts(true), "projects:list": () => navigate({ screen: "projects" }), "app:palette": () => setPalette(true) });

  // ⌘K opens the command palette anywhere, also while typing in a field; again closes it. Not over another dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "k") return;
      const open = !!document.querySelector(".palette");
      if (!open && document.querySelector(".scrim")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setPalette(!open);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // «?» opens the shortcuts anywhere (in the browser there is no menu bar to open them from).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector(".scrim")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setShortcuts(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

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
        <h2>In attesa del motore di Trama Match</h2>
        <p className="muted">Il motore locale non risponde. Avvialo con ./start.sh dalla cartella del progetto.</p>
      </div>
    );
  }
  if (!health) return null;

  return (
    <>
      <CommandNotice />
      {palette && <CommandPalette route={route} onClose={() => setPalette(false)} />}
      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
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
