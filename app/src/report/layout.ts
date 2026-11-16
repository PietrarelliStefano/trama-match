/** The editor's two columns: where the divider may stand, and when the window is too narrow for both. Pure logic. */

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
