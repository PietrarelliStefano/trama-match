/** Input types where the keyboard writes text (shortcuts must not fire there). */
const TEXT_INPUT_TYPES = new Set([
  "", "text", "search", "email", "password", "url", "tel", "number",
  "date", "datetime-local", "time", "month", "week",
]);

/**
 * True when a key event on `target` is meant as typing: text-like inputs,
 * textareas and contentEditable elements. Buttons, checkboxes, sliders and
 * selects do not count, so page shortcuts keep working after clicking them.
 */
export function isTyping(target: EventTarget | null): boolean {
  if (!target || typeof (target as Node).nodeType !== "number") return false;
  const el = target as HTMLElement;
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
