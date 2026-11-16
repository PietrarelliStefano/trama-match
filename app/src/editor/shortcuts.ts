/**
 * The keys of the Editor, as plain data: the page reads them for its key handler, the tool buttons for their
 * tooltips, and the shortcuts window for its «Editor» section (`EDITOR_SHORTCUTS`).
 */
import type { GraphicType } from "./model";

/** A drawing tool: a kind of graphic, or linked markers (several graphics from one gesture). */
export type Tool = GraphicType | "link";

/** The tools in the order of the toolbar. */
export const TOOLS: Tool[] = ["arrow", "curve", "line", "disc", "rect", "circle", "zone", "link", "spotlight", "lens", "freehand", "text", "timer"];

/**
 * One letter per tool. Not S, F, P (cut, freeze frame, present) nor J, K, L (player),
 * so «Linea» is I, «Faretto» is O (occhio di bue) and «Lente» is E.
 */
export const TOOL_KEYS: Record<Tool, string> = {
  arrow: "A",
  curve: "V",
  line: "I",
  disc: "C",
  rect: "R",
  circle: "Z",
  zone: "G",
  link: "N",
  spotlight: "O",
  lens: "E",
  freehand: "M",
  text: "T",
  timer: "H",
};

/** Names of the tools: in full for tooltips, short under the icons. */
export const TOOL_NAMES: Record<Tool, { full: string; short: string }> = {
  arrow: { full: "Freccia", short: "Freccia" },
  curve: { full: "Freccia curva", short: "Curva" },
  line: { full: "Linea", short: "Linea" },
  disc: { full: "Cerchio", short: "Cerchio" },
  rect: { full: "Rettangolo", short: "Rettang." },
  circle: { full: "Zona", short: "Zona" },
  zone: { full: "Collega", short: "Collega" },
  link: { full: "Zona collegata", short: "Pallini" },
  spotlight: { full: "Faretto", short: "Faretto" },
  lens: { full: "Lente", short: "Lente" },
  freehand: { full: "Mano libera", short: "Mano" },
  text: { full: "Testo", short: "Testo" },
  timer: { full: "Cronometro", short: "Crono" },
};

/** Letters the Editor uses for something else than a tool, and those of the player. */
export const RESERVED_KEYS = ["S", "F", "P", "J", "K", "L"];

/** `KeyboardEvent.code` → tool. */
export function toolOfCode(code: string): Tool | null {
  if (!code.startsWith("Key") || code.length !== 4) return null;
  const letter = code.slice(3);
  return TOOLS.find((t) => TOOL_KEYS[t] === letter) ?? null;
}

export const toolTitle = (t: Tool) => `${TOOL_NAMES[t].full} (${TOOL_KEYS[t]}) · ⇧ o doppio clic: resta attivo fino a Esc`;

export interface ShortcutSection {
  title: string;
  /** Keys, then what they do. */
  rows: [string, string][];
}

/** The «Editor» section of the shortcuts window. */
export const EDITOR_SHORTCUTS: ShortcutSection = {
  title: "Editor",
  rows: [
    ["Spazio", "Riproduci / pausa"],
    ["← →", "1 secondo indietro / avanti (⇧ = 5 secondi)"],
    ["← → ↑ ↓", "Con una grafica selezionata sul video: la spostano (⇧ = passo grande). Dopo un clic sulla timeline, o Esc, ← → tornano alla testina"],
    [", .", "Un fotogramma indietro / avanti"],
    ["S", "Taglia la clip alla testina"],
    ["F", "Fermo immagine alla testina"],
    ["P", "Presenta a tutta finestra"],
    ...TOOLS.map((t): [string, string] => [TOOL_KEYS[t], `Strumento ${TOOL_NAMES[t].full}`]),
    ["⇧ + lettera", "Strumento bloccato: resta attivo dopo ogni disegno"],
    ["Invio", "Chiude la zona o i pallini in corso"],
    ["Esc", "Lascia lo strumento, poi la selezione"],
    ["Canc", "Elimina la clip o la grafica selezionata"],
    ["⌘Z · ⇧⌘Z", "Annulla · ripeti"],
  ],
};
