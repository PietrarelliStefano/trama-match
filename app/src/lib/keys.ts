/** Input types where the keyboard writes text (shortcuts must not fire there). */
const TEXT_INPUT_TYPES = new Set([
  "", "text", "search", "email", "password", "url", "tel", "number",
  "date", "datetime-local", "time", "month", "week",
]);

/**
 * True when a key event on `target` is meant as typing: text-like inputs,
 * textareas and contentEditable elements. Buttons, checkboxes, sliders and
 * selects do not count, so page shortcuts keep working after clicking them; an open `Select` (A6) does, so its
 * list gets the letters and the arrows.
 */
export function isTyping(target: EventTarget | null): boolean {
  if (!target || typeof (target as Node).nodeType !== "number") return false;
  const el = target as HTMLElement;
  if (isOpenSelect(el)) return true;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA") return !(el as HTMLTextAreaElement).readOnly;
  if (tag === "INPUT") {
    const input = el as HTMLInputElement;
    const type = (input.getAttribute("type") ?? "").toLowerCase();
    return TEXT_INPUT_TYPES.has(type) && !input.readOnly;
  }
  return false;
}

const attr = (target: EventTarget | null, name: string): string | null => {
  const el = target as { getAttribute?: (n: string) => string | null } | null;
  return typeof el?.getAttribute === "function" ? el.getAttribute(name) : null;
};

/** The button of a `Select` (components/Select.tsx), open or closed: its arrows are its own, like a native select. */
export const isSelect = (target: EventTarget | null): boolean =>
  attr(target, "role") === "combobox" || (target as { tagName?: string } | null)?.tagName === "SELECT";

/** A `Select` with its list open: Esc closes the list, not the window or the panel under it. */
export const isOpenSelect = (target: EventTarget | null): boolean => attr(target, "data-select-open") === "true";
