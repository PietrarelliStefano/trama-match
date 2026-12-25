/**
 * Moving between the cells of an editing table with the keyboard, as in a spreadsheet: Enter goes down
 * (⇧ up), ↑ ↓ change row, ← → change cell once the caret is at the edge of the text. Tab keeps its own way.
 * Cells are marked `data-cell="row:col"` inside a `data-grid` element; one handler on the table serves all.
 */

export interface CellState {
  /** "text" for inputs, "select" for menus (↑ ↓ are theirs), "check" for checkboxes, "area" for multi-line text. */
  kind: "text" | "select" | "check" | "area";
  /** Caret (selection) and text length; ignored for menus and checkboxes. */
  start: number;
  end: number;
  length: number;
}

/** Row and column step for a key, or null when the key keeps its usual meaning. */
export function gridStep(key: string, mods: { shift: boolean; alt: boolean; meta: boolean; ctrl: boolean }, cell: CellState): { dr: number; dc: number } | null {
  if (mods.alt || mods.meta || mods.ctrl) return null;
  const edge = cell.kind === "select" || cell.kind === "check";
  switch (key) {
    case "Enter":
      return cell.kind === "area" ? null : { dr: mods.shift ? -1 : 1, dc: 0 };
    case "ArrowDown":
      return cell.kind === "select" || cell.kind === "area" || mods.shift ? null : { dr: 1, dc: 0 };
    case "ArrowUp":
      return cell.kind === "select" || cell.kind === "area" || mods.shift ? null : { dr: -1, dc: 0 };
    case "ArrowLeft":
      return !mods.shift && (edge || (cell.start === 0 && cell.end === 0)) ? { dr: 0, dc: -1 } : null;
    case "ArrowRight":
      return !mods.shift && (edge || (cell.start === cell.length && cell.end === cell.length)) ? { dr: 0, dc: 1 } : null;
    default:
      return null;
  }
}

function stateOf(el: Element): CellState | null {
  if (el instanceof HTMLSelectElement || el.getAttribute("role") === "combobox") return { kind: "select", start: 0, end: 0, length: 0 };
  if (el instanceof HTMLTextAreaElement) return { kind: "area", start: el.selectionStart, end: el.selectionEnd, length: el.value.length };
  if (el instanceof HTMLInputElement) {
    if (el.type === "checkbox") return { kind: "check", start: 0, end: 0, length: 0 };
    return { kind: "text", start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0, length: el.value.length };
  }
  return null;
}

/** `onKeyDown` of a `data-grid` element: moves the focus to the next cell that exists in that direction. */
export function onGridKeyDown(e: { key: string; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean; target: EventTarget; currentTarget: Element; preventDefault: () => void }): void {
  const el = e.target as Element;
  const at = el.getAttribute?.("data-cell");
  const state = at ? stateOf(el) : null;
  if (!at || !state) return;
  const step = gridStep(e.key, { shift: e.shiftKey, alt: e.altKey, meta: e.metaKey, ctrl: e.ctrlKey }, state);
  if (!step) return;
  let [row, col] = at.split(":").map(Number);
  // Skips over places without a control (a row header, a missing cell), up to the edge of the table.
  for (let tries = 0; tries < 40; tries++) {
    row += step.dr;
    col += step.dc;
    if (row < 0 || col < 0) return;
    const next = e.currentTarget.querySelector<HTMLElement>(`[data-cell="${row}:${col}"]`);
    if (next) {
      e.preventDefault();
      next.focus();
      if (next instanceof HTMLInputElement && next.type !== "checkbox") next.select();
      return;
    }
    if (step.dr && !e.currentTarget.querySelector(`[data-cell^="${row}:"]`)) return;
  }
}
