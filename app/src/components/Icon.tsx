import type { LucideIcon } from "lucide-react";

/**
 * An icon of the suite's set (`lucide-react`, stroke 2, as `@trama/ui`), in place of the Unicode symbols used before
 * (EM2 of docs/PIANO_ESTETICA.md). Always decorative: the button around it carries the name (aria-label or its text).
 * Key names in hints (⌘ ⇧ ↑ ↓) stay text: they are what is printed on the keys.
 */
export function Icon({ icon: Glyph, size = 16, className }: { icon: LucideIcon; size?: number; className?: string }) {
  return <Glyph className={className ? `icon ${className}` : "icon"} size={size} strokeWidth={2} aria-hidden="true" focusable="false" />;
}
