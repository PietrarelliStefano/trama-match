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
 * One letter per tool. Not S, F, P, D (cut, freeze frame, present, Disegna) nor J, K, L (player),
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

/** Names of the tools, in full: the buttons are icons, the name and the key are in the tooltip (EM5). */
export const TOOL_NAMES: Record<Tool, { full: string }> = {
  arrow: { full: "Freccia" },
  curve: { full: "Freccia curva" },
  line: { full: "Linea" },
  disc: { full: "Cerchio" },
  rect: { full: "Rettangolo" },
  circle: { full: "Zona" },
  zone: { full: "Collega" },
  link: { full: "Zona collegata" },
  spotlight: { full: "Faretto" },
  lens: { full: "Lente" },
  freehand: { full: "Mano libera" },
  text: { full: "Testo" },
  timer: { full: "Cronometro" },
};

/** Letters the Editor uses for something else than a tool, and those of the player. */
export const RESERVED_KEYS = ["S", "F", "P", "D", "J", "K", "L"];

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
  title: "Montaggio",
  rows: [
    ["Spazio", "Riproduci / pausa"],
    ["← →", "1 secondo indietro / avanti (⇧ = 5 secondi)"],
    ["← → ↑ ↓", "Con una grafica selezionata sul video: la spostano (⇧ = passo grande). Dopo un clic sulla timeline, o Esc, ← → tornano alla testina"],
    [", .", "Un fotogramma indietro / avanti"],
    ["S", "Taglia la clip alla testina"],
    ["F", "Fermo immagine alla testina: si apre Disegna"],
    ["D", "Disegna: il video grande con strumenti e barra rapida"],
    ["⌘I", "In Disegna: Dettagli (tutte le impostazioni della grafica)"],
    ["P", "Presenta a tutta finestra"],
    ...TOOLS.map((t): [string, string] => [TOOL_KEYS[t], `Strumento ${TOOL_NAMES[t].full}`]),
    ["⇧ + lettera", "Strumento bloccato: resta attivo dopo ogni disegno"],
    ["Invio", "Chiude la zona o i pallini in corso"],
    ["Esc", "Lascia lo strumento, poi la selezione; in Disegna: chiude Dettagli, lascia lo strumento, poi esce"],
    ["Canc", "Elimina la clip o la grafica selezionata"],
    ["⌘Z · ⇧⌘Z", "Annulla · ripeti"],
  ],
};
