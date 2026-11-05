/**
 * The commands of the menu bar of the Mac app (engine/matchmind/menus.py) and of whatever else wants to run one.
 *
 * The menu is native and lives outside the page: choosing an item makes the engine run
 * `window.matchmind.command("<id>")` here. The page that owns a command registers a handler while it is on screen
 * (`useCommands`); a command whose page is not open yet navigates there and runs as soon as the page registers.
 * Keep the ids in step with `COMMANDS` in menus.py: a test compares them.
 */
import { navigate, parseRoute, type Route } from "./router";

export const COMMANDS = [
  "projects:new",
  "projects:list",
  "go:gara",
  "go:analisi",
  "go:editor",
  "go:export",
  "go:report",
  "analisi:propose",
  "analisi:rules",
  "analisi:team",
  "analisi:codebook",
  "analisi:export",
  "help:shortcuts",
] as const;
export type CommandId = (typeof COMMANDS)[number];

export const isCommand = (id: string): id is CommandId => (COMMANDS as readonly string[]).includes(id);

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
    if (id === "projects:new") {
      if (route.screen === "project") {
        this.wait(id, "Non riesco ad aprire l'elenco delle gare.");
        this.env.navigate({ screen: "projects" });
      }
      return;
    }
    if (route.screen === "projects" && (id.startsWith("go:") || id.startsWith("analisi:"))) {
      this.env.notice("Apri prima una gara.");
      return;
    }
    if (route.screen === "project" && id.startsWith("analisi:")) {
      this.wait(id, "Collega prima il video nella pagina Gara.");
      if (route.page !== "analisi") this.env.navigate({ ...route, page: "analisi" });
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

// -- the message shown at the bottom of the window ------------------------------------------------------------

let message = "";
let clearTimer = 0;
const listeners = new Set<() => void>();

export function notify(text: string, ms = 3500): void {
  message = text;
  listeners.forEach((l) => l());
  window.clearTimeout(clearTimer);
  clearTimer = window.setTimeout(() => {
    message = "";
    listeners.forEach((l) => l());
  }, ms);
}

export const noticeStore = {
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  get: () => message,
};

export const commands = new CommandBus({
  route: () => parseRoute(window.location.hash),
  navigate,
  later: (fn, ms) => void window.setTimeout(fn, ms),
  notice: notify,
});

declare global {
  interface Window {
    /** Called by the menu bar of the Mac app. */
    matchmind?: { command: (id: string) => void };
  }
}

export function exposeToMenu(): void {
  window.matchmind = { command: (id) => commands.run(id) };
}
