/** The editor's two columns (preview and panel, A7): where the divider may stand, and when the window is too narrow for both. Pure logic. */

/** Under this window width the form and the preview become two tabs. */
export const NARROW_WIDTH = 1200;
export const MIN_FORM = 380;
export const MIN_PREVIEW = 300;
/** The form's share of the room at first: wide enough for the squad table, the page still readable beside it. */
export const DEFAULT_SPLIT = 0.64;

/** The form's width in pixels for a share of the room, both columns kept usable. */
export function formWidth(split: number, room: number): number {
  const wanted = Math.round(room * (Number.isFinite(split) ? split : DEFAULT_SPLIT));
  const max = Math.max(MIN_FORM, room - MIN_PREVIEW);
  return Math.max(Math.min(MIN_FORM, room), Math.min(wanted, max));
}

/** The share to remember after dragging the divider to `x` pixels from the left of the room. */
export function splitAt(x: number, room: number): number {
  if (room <= 0) return DEFAULT_SPLIT;
  return Math.round((formWidth(x / room, room) / room) * 1000) / 1000;
}

/** A7: the panel beside the preview, at first and at least; the preview keeps MIN_PREVIEW. */
export const PANEL_WIDTH = 380;
export const MIN_PANEL = 300;

/** The panel's width after dragging the divider so that `px` lie right of it, the preview kept usable. */
export function panelWidthAt(px: number, room: number): number {
  const max = Math.max(MIN_PANEL, room - MIN_PREVIEW - 10);
  return Math.round(Math.max(MIN_PANEL, Math.min(Number.isFinite(px) ? px : PANEL_WIDTH, max)));
}
