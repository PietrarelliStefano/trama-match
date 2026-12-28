/**
 * The commands of the menu bar of the Mac app (engine/trama_match/menus.py) and of whatever else wants to run one.
 *
 * The menu is native and lives outside the page: choosing an item makes the engine run
 * `window.tramaMatch.command("<id>")` here. The page that owns a command registers a handler while it is on screen
 * (`useCommands`); a command whose page is not open yet navigates there and runs as soon as the page registers.
 * Keep the ids in step with `COMMANDS` in menus.py: a test compares them.
 */
import { notify as showNotice } from "./notify";
import { navigate, parseRoute, type Page, type Route } from "./router";

export const COMMANDS = [
  "projects:new",
  "projects:list",
  "projects:import",
  "projects:export",
  "go:gara",
  "go:analisi",
  "go:editor",
  "go:report",
  "analisi:propose",
  "analisi:rules",
  "analisi:team",
  "analisi:codebook",
  "analisi:export",
  "analisi:mode",
  "analisi:ai",
  "editor:new",
  "editor:export",
  "editor:still",
  "editor:to-report",
  "report:new",
  "report:pdf",
  "app:palette",
  "help:shortcuts",
  "help:sample",
] as const;
export type CommandId = (typeof COMMANDS)[number];

export const isCommand = (id: string): id is CommandId => (COMMANDS as readonly string[]).includes(id);

/** What each command is called (menu bar, command palette ⌘K) and its shortcut, if any. */
export const COMMAND_INFO: Record<CommandId, { label: string; group: string; keys?: string }> = {
  "projects:new": { label: "Nuova gara…", group: "Gare", keys: "⌘N" },
  "projects:list": { label: "Tutte le gare", group: "Gare" },
  "projects:import": { label: "Importa una gara…", group: "Gare" },
  "projects:export": { label: "Esporta la gara…", group: "Gare" },
  "go:gara": { label: "Vai a Prepara", group: "Vai", keys: "⌘1" },
  "go:analisi": { label: "Vai ad Analisi", group: "Vai", keys: "⌘2" },
  "go:editor": { label: "Vai al Montaggio", group: "Vai", keys: "⌘3" },
  "go:report": { label: "Vai a Report", group: "Vai", keys: "⌘4" },
  "analisi:propose": { label: "Rifai le proposte AI", group: "Analisi" },
  "analisi:rules": { label: "Regole delle proposte…", group: "Analisi" },
  "analisi:team": { label: "Cambia squadra analizzata", group: "Analisi" },
  "analisi:codebook": { label: "Personalizza la pulsantiera…", group: "Analisi" },
  "analisi:export": { label: "Esporta i tag…", group: "Analisi" },
  "analisi:mode": { label: "Taggare / Rivedere", group: "Analisi", keys: "⇧⌘R" },
  "analisi:ai": { label: "Impostazioni AI…", group: "Analisi" },
  "editor:new": { label: "Nuovo montaggio", group: "Montaggio" },
  "editor:export": { label: "Esporta il montaggio…", group: "Montaggio", keys: "⇧⌘E" },
  "editor:still": { label: "Salva il fermo come immagine", group: "Montaggio" },
  "editor:to-report": { label: "Aggiungi il fermo al report…", group: "Montaggio" },
  "report:new": { label: "Nuovo report", group: "Report" },
  "report:pdf": { label: "Esporta PDF", group: "Report", keys: "⇧⌘P" },
  "app:palette": { label: "Cerca un comando o una gara…", group: "Vai", keys: "⌘K" },
  "help:shortcuts": { label: "Scorciatoie da tastiera", group: "Aiuto", keys: "?" },
  "help:sample": { label: "Partita di esempio…", group: "Aiuto" },
};

/** The page that owns the commands with this prefix, and what to say when it does not answer. */
const OWNERS: Record<string, { page: Page; missing: string }> = {
  analisi: { page: "analisi", missing: "Collega prima il video in Prepara." },
  editor: { page: "editor", missing: "Questo comando non è disponibile qui: usa i pulsanti del Montaggio." },
  report: { page: "report", missing: "Questo comando non è disponibile qui: usa i pulsanti della pagina Report." },
};

type Handler = () => void;

export interface CommandEnv {
  route: () => Route;
  navigate: (route: Route) => void;
  later: (fn: () => void, ms: number) => void;
  notice: (text: string) => void;
}

/** How long a command waits for its page to open before saying it cannot run. */
export const WAIT_MS = 2500;

export class CommandBus {
  private handlers = new Map<CommandId, Handler>();
  /** Commands whose page is on screen but still loading its data: they wait for it, however long it takes. */
  private holds = new Map<CommandId, number>();
  private pending: CommandId | null = null;

  constructor(private env: CommandEnv) {}

  /** The handler of a command, while its page is on screen. Returns the way to take it away. */
  register(id: CommandId, handler: Handler): () => void {
    this.handlers.set(id, handler);
    if (this.pending === id) {
      this.pending = null;
      this.call(handler);
    }
    return () => {
      if (this.handlers.get(id) === handler) this.handlers.delete(id);
    };
  }

  /**
   * The page of a command is on screen but its data is not loaded yet: the command waits for `register`
   * instead of running on half a page (or giving up after WAIT_MS). Returns the way to take the hold away.
   */
  hold(id: CommandId): () => void {
    this.holds.set(id, (this.holds.get(id) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const n = (this.holds.get(id) ?? 1) - 1;
      if (n > 0) this.holds.set(id, n);
      else this.holds.delete(id);
    };
  }

  run(id: string): void {
    if (!isCommand(id)) return;
    const handler = this.handlers.get(id);
    if (handler) {
      this.call(handler);
      return;
    }
    if (this.holds.has(id)) {
      this.wait(id, "La pagina non ha finito di caricare: riprova.");
      return;
    }
    const route = this.env.route();
    // Commands of the list of matches: from a match, go there first.
    if (id === "projects:new" || id === "projects:import" || id === "help:sample") {
      if (route.screen === "project") {
        this.wait(id, "Non riesco ad aprire l'elenco delle gare.");
        this.env.navigate({ screen: "projects" });
      }
      return;
    }
    // The open match's: Workspace registers it; in the list each card has its own button.
    if (id === "projects:export") {
      this.env.notice("Apri prima una gara, oppure usa «Esporta» sulla sua scheda.");
      return;
    }
    const owner = OWNERS[id.split(":")[0]];
    if (route.screen === "projects" && (id.startsWith("go:") || owner)) {
      this.env.notice("Apri prima una gara.");
      return;
    }
    if (route.screen === "project" && owner) {
      this.wait(id, owner.missing);
      if (route.page !== owner.page) this.env.navigate({ ...route, page: owner.page });
    }
  }

  private wait(id: CommandId, message: string): void {
    this.pending = id;
    this.env.later(() => {
      if (this.pending !== id) return;
      // Its page is there and loading: keep waiting until it registers the command or goes away.
      if (this.holds.has(id)) {
        this.wait(id, message);
        return;
      }
      this.pending = null;
      this.env.notice(message);
    }, WAIT_MS);
  }

  private call(handler: Handler): void {
    try {
      handler();
    } catch {
      this.env.notice("Il comando non è riuscito.");
    }
  }
}

// -- the message shown at the bottom of the window: the app-wide notice (lib/notify.ts) -----------------------

/** A plain message for `ms`; for an action («Annulla») or a tone use `notify` of lib/notify.ts. */
export function notify(text: string, ms = 3500): void {
  showNotice(text, { ms });
}

export const commands = new CommandBus({
  route: () => parseRoute(window.location.hash),
  navigate,
  later: (fn, ms) => void window.setTimeout(fn, ms),
  notice: notify,
});

declare global {
  interface Window {
    /** Called by the Mac app: the menu bar, and a file dropped on the window (its real path: the page cannot read it). */
    tramaMatch?: { command: (id: string) => void; dropFile?: (path: string) => void };
  }
}

type DropListener = (path: string) => void;
const dropListeners = new Set<DropListener>();

/** A video file dropped on the window of the Mac app, with its path. Returns the way to stop listening. */
export function onFileDrop(listener: DropListener): () => void {
  dropListeners.add(listener);
  return () => void dropListeners.delete(listener);
}

export function exposeToMenu(): void {
  window.tramaMatch = {
    command: (id) => commands.run(id),
    dropFile: (path) => {
      if (dropListeners.size === 0) showNotice("Per aggiungere un video trascinalo sull'elenco delle gare, o usa «Aggiungi video» in Prepara.");
      dropListeners.forEach((l) => l(path));
    },
  };
}
