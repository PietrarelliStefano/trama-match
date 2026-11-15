/** Which rows of the Bin are selected after a click: plain, with ⌘/Ctrl (one more or one less) or with ⇧ (a range). */

export interface BinSelection {
  ids: Set<string>;
  /** The row a ⇧-click extends from. */
  anchor: string | null;
}

export const NO_SELECTION: BinSelection = { ids: new Set(), anchor: null };

/**
 * `visible` are the ids of the rows on screen, in order. A plain click on the only selected row clears the
 * selection; a ⇧-click selects from the anchor to the clicked row, replacing what was selected.
 */
export function clickSelection(sel: BinSelection, visible: string[], id: string, mod: { shift?: boolean; toggle?: boolean } = {}): BinSelection {
  if (!visible.includes(id)) return sel;
  if (mod.shift) {
    const anchor = sel.anchor && visible.includes(sel.anchor) ? sel.anchor : id;
    const [a, b] = [visible.indexOf(anchor), visible.indexOf(id)];
    return { ids: new Set(visible.slice(Math.min(a, b), Math.max(a, b) + 1)), anchor };
  }
  if (mod.toggle) {
    const ids = new Set(sel.ids);
    if (!ids.delete(id)) return { ids: ids.add(id), anchor: id };
    // Taken away: the next range starts from a row still selected.
    const anchor = sel.anchor && ids.has(sel.anchor) ? sel.anchor : ([...ids].pop() ?? null);
    return { ids, anchor };
  }
  if (sel.ids.size === 1 && sel.ids.has(id)) return NO_SELECTION;
  return { ids: new Set([id]), anchor: id };
}

/** The selected rows still on screen, in the order of the list: filters hide rows without forgetting them. */
export function selectedVisible<T>(sel: BinSelection, rows: T[], idOf: (row: T) => string): T[] {
  return rows.filter((r) => sel.ids.has(idOf(r)));
}
