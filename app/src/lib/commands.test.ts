import { describe, expect, it } from "vitest";
import { COMMAND_INFO, CommandBus, COMMANDS, isCommand, type CommandEnv } from "./commands";
import type { Route } from "./router";

/** A bus on a pretend window: the route is a variable, time moves when the test says so. */
function setup(start: Route) {
  const state = { route: start, notices: [] as string[], timers: [] as (() => void)[] };
  const env: CommandEnv = {
    route: () => state.route,
    navigate: (r) => void (state.route = r),
    later: (fn) => void state.timers.push(fn),
    notice: (t) => void state.notices.push(t),
  };
  return { bus: new CommandBus(env), state };
}
const inProject = (page: "gara" | "analisi" | "editor" | "report" = "gara"): Route => ({ screen: "project", projectId: "p1", page });

describe("comandi del menu", () => {
  it("conosce solo i suoi comandi", () => {
    expect(COMMANDS.every(isCommand)).toBe(true);
    expect(isCommand("cancella:tutto")).toBe(false);
    const { bus, state } = setup(inProject());
    bus.run("cancella:tutto");
    expect(state.notices).toEqual([]);
  });

  it("esegue il comando della pagina aperta", () => {
    const { bus } = setup(inProject("analisi"));
    const done: string[] = [];
    bus.register("analisi:rules", () => done.push("regole"));
    bus.run("analisi:rules");
    expect(done).toEqual(["regole"]);
  });

  it("dopo che la pagina se ne va il comando non c'è più", () => {
    const { bus, state } = setup(inProject("analisi"));
    const off = bus.register("go:gara", () => undefined);
    off();
    state.route = { screen: "projects" };
    bus.run("go:gara");
    expect(state.notices).toEqual(["Apri prima una gara."]);
  });

  it("un comando dell'Analisi porta alla pagina e parte quando è aperta", () => {
    const { bus, state } = setup(inProject("gara"));
    const done: string[] = [];
    bus.run("analisi:rules");
    expect(state.route).toEqual(inProject("analisi"));
    expect(done).toEqual([]);
    bus.register("analisi:rules", () => done.push("regole"));
    expect(done).toEqual(["regole"]);
    state.timers.forEach((t) => t());
    expect(state.notices).toEqual([]);           // it ran: no complaint afterwards
  });

  it("senza video l'Analisi non risponde e lo dice", () => {
    const { bus, state } = setup(inProject("analisi"));
    bus.run("analisi:export");
    state.timers.forEach((t) => t());
    expect(state.notices).toEqual(["Collega prima il video in Prepara."]);
    bus.register("analisi:export", () => state.notices.push("troppo tardi"));
    expect(state.notices).toHaveLength(1);        // the wait is over
  });

  it("senza una gara aperta i comandi di pagina chiedono di aprirne una", () => {
    const { bus, state } = setup({ screen: "projects" });
    bus.run("go:editor");
    bus.run("analisi:propose");
    expect(state.notices).toEqual(["Apri prima una gara.", "Apri prima una gara."]);
  });

  it("«Nuova gara» da una gara apre l'elenco e poi la finestra", () => {
    const { bus, state } = setup(inProject("editor"));
    const done: string[] = [];
    bus.run("projects:new");
    expect(state.route).toEqual({ screen: "projects" });
    bus.register("projects:new", () => done.push("nuova"));
    expect(done).toEqual(["nuova"]);
  });

  it("«Importa una gara» da una gara apre l'elenco; «Esporta la gara» dall'elenco chiede quale", () => {
    const { bus, state } = setup(inProject("analisi"));
    const done: string[] = [];
    bus.run("projects:import");
    expect(state.route).toEqual({ screen: "projects" });
    bus.register("projects:import", () => done.push("importa"));
    expect(done).toEqual(["importa"]);
    bus.run("projects:export");
    expect(state.notices).toEqual(["Apri prima una gara, oppure usa «Esporta» sulla sua scheda."]);
  });

  it("un errore del comando non rompe il menu", () => {
    const { bus, state } = setup(inProject());
    bus.register("go:report", () => {
      throw new Error("boom");
    });
    bus.run("go:report");
    expect(state.notices).toEqual(["Il comando non è riuscito."]);
  });

  it("l'ultimo che si registra risponde, e togliere il vecchio non toglie il nuovo", () => {
    const { bus } = setup(inProject());
    const done: string[] = [];
    const first = bus.register("go:gara", () => done.push("1"));
    bus.register("go:gara", () => done.push("2"));
    first();
    bus.run("go:gara");
    expect(done).toEqual(["2"]);
  });
});

describe("comandi e dati della pagina", () => {
  it("un comando arrivato mentre la pagina carica aspetta i dati, anche oltre l'attesa normale", () => {
    const { bus, state } = setup(inProject("gara"));
    const done: string[] = [];
    bus.run("analisi:propose");                    // from Gara: goes to Analisi
    const release = bus.hold("analisi:propose");   // Analisi is on screen, still loading
    state.timers.splice(0).forEach((t) => t());   // WAIT_MS passes
    expect(state.notices).toEqual([]);
    state.timers.splice(0).forEach((t) => t());   // and again
    expect(state.notices).toEqual([]);
    release();
    bus.register("analisi:propose", () => done.push("proposte"));
    expect(done).toEqual(["proposte"]);
    state.timers.splice(0).forEach((t) => t());
    expect(state.notices).toEqual([]);
  });

  it("con la pagina in caricamento il comando dal menu parte appena è pronta", () => {
    const { bus } = setup(inProject("analisi"));
    const done: string[] = [];
    const release = bus.hold("analisi:export");
    bus.run("analisi:export");
    expect(done).toEqual([]);
    release();
    bus.register("analisi:export", () => done.push("export"));
    expect(done).toEqual(["export"]);
  });

  it("se la pagina se ne va durante il caricamento il comando si arrende", () => {
    const { bus, state } = setup(inProject("analisi"));
    const release = bus.hold("analisi:rules");
    bus.run("analisi:rules");
    release();
    state.timers.splice(0).forEach((t) => t());
    expect(state.notices).toEqual(["La pagina non ha finito di caricare: riprova."]);
  });
});

describe("comandi di Montaggio, Report e Aiuto", () => {
  it("ogni comando ha un nome per i menu e la paletta", () => {
    for (const id of COMMANDS) expect(COMMAND_INFO[id].label, id).toBeTruthy();
    const keys = COMMANDS.map((id) => COMMAND_INFO[id].keys).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("le pagine sono i quattro passi, ⌘1…⌘4, e l'export non è più una pagina (A1)", () => {
    expect(COMMANDS.filter((id) => id.startsWith("go:"))).toEqual(["go:gara", "go:analisi", "go:editor", "go:report"]);
    expect(["go:gara", "go:analisi", "go:editor", "go:report"].map((id) => COMMAND_INFO[id as "go:gara"].keys)).toEqual(["⌘1", "⌘2", "⌘3", "⌘4"]);
    expect(COMMAND_INFO["go:gara"].label).toBe("Vai a Prepara");
    expect(COMMAND_INFO["go:editor"].label).toBe("Vai al Montaggio");
    expect(isCommand("go:export")).toBe(false);
  });

  it("un comando del montaggio porta all'Editor e parte quando la pagina lo registra", () => {
    const { bus, state } = setup(inProject("gara"));
    const done: string[] = [];
    bus.run("editor:new");
    expect(state.route).toEqual(inProject("editor"));
    bus.register("editor:new", () => done.push("nuovo"));
    expect(done).toEqual(["nuovo"]);
    state.timers.forEach((t) => t());
    expect(state.notices).toEqual([]);
  });

  it("finché la pagina non lo registra, il comando dice che qui non è disponibile", () => {
    const { bus, state } = setup(inProject("report"));
    bus.run("report:pdf");
    expect(state.route).toEqual(inProject("report"));
    state.timers.forEach((t) => t());
    expect(state.notices).toEqual(["Questo comando non è disponibile qui: usa i pulsanti della pagina Report."]);
  });

  it("senza una gara aperta chiedono di aprirne una", () => {
    const { bus, state } = setup({ screen: "projects" });
    bus.run("editor:export");
    bus.run("report:new");
    expect(state.notices).toEqual(["Apri prima una gara.", "Apri prima una gara."]);
  });

  it("«Partita di esempio» da una gara apre l'elenco e poi la finestra", () => {
    const { bus, state } = setup(inProject("analisi"));
    const done: string[] = [];
    bus.run("help:sample");
    expect(state.route).toEqual({ screen: "projects" });
    bus.register("help:sample", () => done.push("esempio"));
    expect(done).toEqual(["esempio"]);
  });
});
