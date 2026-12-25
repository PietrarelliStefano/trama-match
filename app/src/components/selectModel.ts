/**
 * The keyboard of `Select` (A6, PROGETTAZIONE.md §14.A6): pure, so it is tested without a DOM. The component only
 * turns key events into `selectKey` calls and applies what comes back.
 *
 *   const flat = flatOptions(options);
 *   const r = selectKey(state, flat, valueIndex, { key: "ArrowDown" }, Date.now());
 *   // r.state (open, active, typed letters), r.choose (a value to pick), r.handled (preventDefault)
 *
 * It follows the WAI-ARIA «select-only combobox»: closed, the letters pick at once (like the Mac menu and the old
 * native selects); open, they move the active option and Enter, Space or Tab pick it.
 */

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
}

export interface SelectGroup {
  group: string;
  options: SelectOption[];
}

export type SelectItems = readonly (SelectOption | SelectGroup)[];

export const isGroup = (item: SelectOption | SelectGroup): item is SelectGroup => "group" in item;

/** The options in order, groups flattened. */
export function flatOptions(items: SelectItems): SelectOption[] {
  return items.flatMap((item) => (isGroup(item) ? item.options : [item]));
}

/** Letters typed within this time make one search. */
export const TYPE_AHEAD_MS = 500;
/** Page Up / Page Down move by this many options. */
export const PAGE = 10;

export interface SelectState {
  open: boolean;
  /** The active option while open (index in the flat list), -1 for none. */
  active: number;
  /** Letters typed for the search, and when the last one was. */
  query: string;
  queryAt: number;
}

export const CLOSED: SelectState = { open: false, active: -1, query: "", queryAt: 0 };

export interface KeyInput {
  key: string;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
}

export interface KeyResult {
  state: SelectState;
  /** A value to choose (closing or not, as `state.open` says). */
  choose?: string;
  /** The key was used: the component stops it. Tab is never stopped (the focus moves on). */
  handled: boolean;
}

const enabled = (flat: SelectOption[], i: number) => i >= 0 && i < flat.length && !flat[i].disabled;

/** The next enabled option from `from` in `dir`, or `from` itself when there is none. */
export function step(flat: SelectOption[], from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < flat.length; i += dir) if (enabled(flat, i)) return i;
  return enabled(flat, from) ? from : edge(flat, dir === 1 ? "first" : "last");
}

/** The first or last enabled option, -1 when all are disabled. */
export function edge(flat: SelectOption[], which: "first" | "last"): number {
  if (which === "first") {
    for (let i = 0; i < flat.length; i++) if (enabled(flat, i)) return i;
  } else {
    for (let i = flat.length - 1; i >= 0; i--) if (enabled(flat, i)) return i;
  }
  return -1;
}

/** `PAGE` options further, stopping at the last enabled one. */
export function page(flat: SelectOption[], from: number, dir: 1 | -1): number {
  let at = from < 0 ? edge(flat, dir === 1 ? "first" : "last") : from;
  for (let n = 0; n < PAGE; n++) {
    const next = step(flat, at, dir);
    if (next === at) break;
    at = next;
  }
  return at;
}

/** Lower case, without accents: «È» is found with «e». */
export const fold = (text: string): string => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * The option the typed letters lead to. The search starts at the current option (more letters refine the same
 * one); the same letter repeated goes to the next option with that initial, round the list.
 */
export function search(flat: SelectOption[], from: number, query: string): number {
  if (!query || !flat.length) return -1;
  const q = fold(query);
  const repeated = q.length > 1 && [...q].every((c) => c === q[0]);
  const prefix = repeated ? q[0] : q;
  const start = repeated || q.length === 1 ? from + 1 : Math.max(from, 0);
  for (let n = 0; n < flat.length; n++) {
    const i = (((start + n) % flat.length) + flat.length) % flat.length;
    if (enabled(flat, i) && fold(flat[i].label).startsWith(prefix)) return i;
  }
  return -1;
}

const printable = (k: KeyInput) => k.key.length === 1 && !k.metaKey && !k.ctrlKey && !k.altKey;

/** One key on a `Select`. `valueIndex` = the chosen option (-1 if the value is not among the options). */
export function selectKey(state: SelectState, flat: SelectOption[], valueIndex: number, k: KeyInput, now: number): KeyResult {
  const typing = state.query !== "" && now - state.queryAt < TYPE_AHEAD_MS;
  // Letters (and a space in the middle of a search): the type-ahead.
  if (printable(k) && (k.key !== " " || typing)) {
    const query = (typing ? state.query : "") + k.key;
    const from = state.open ? state.active : valueIndex;
    const found = search(flat, from, query);
    const next = { ...state, query, queryAt: now };
    if (found < 0) return { state: next, handled: true };
    if (state.open) return { state: { ...next, active: found }, handled: true };
    return { state: next, choose: flat[found].value, handled: true };
  }
  const reset = { ...state, query: "", queryAt: 0 };
  if (!state.open) {
    if (k.key === "Enter" || k.key === " " || k.key === "ArrowDown" || k.key === "ArrowUp") {
      const active = enabled(flat, valueIndex) ? valueIndex : edge(flat, "first");
      return { state: { ...reset, open: true, active }, handled: true };
    }
    return { state, handled: false };
  }
  const move = (active: number): KeyResult => ({ state: { ...reset, active }, handled: true });
  const pick = (handled: boolean): KeyResult => {
    const value = enabled(flat, state.active) ? flat[state.active].value : undefined;
    return { state: CLOSED, choose: value, handled };
  };
  switch (k.key) {
    case "ArrowDown":
      return move(step(flat, state.active, 1));
    case "ArrowUp":
      return k.altKey ? pick(true) : move(step(flat, state.active, -1));
    case "Home":
      return move(edge(flat, "first"));
    case "End":
      return move(edge(flat, "last"));
    case "PageDown":
      return move(page(flat, state.active, 1));
    case "PageUp":
      return move(page(flat, state.active, -1));
    case "Enter":
    case " ":
      return pick(true);
    case "Tab":
      return pick(false);
    case "Escape":
      return { state: CLOSED, handled: true };
    default:
      return { state, handled: false };
  }
}
