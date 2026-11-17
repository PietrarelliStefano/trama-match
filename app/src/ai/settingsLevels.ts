/**
 * Two levels for the settings windows (Regole delle proposte, Pesi dell'importanza): the few values an analyst tunes
 * are shown first, the rest under «Avanzate», with a search on the labels. Pure helpers, shared by both windows.
 */

/** `essential`: shown at once; `advanced`: under «Avanzate». */
export type Level = "essential" | "advanced";

interface LevelField {
  level: Level;
  label: string;
  hint?: string;
}

interface LevelGroup<F extends LevelField> {
  title: string;
  fields: F[];
}

/** The same groups with only the fields of one level; groups left empty are dropped. */
export function groupsAt<F extends LevelField, G extends LevelGroup<F>>(groups: G[], level: Level): G[] {
  return groups.map((g) => ({ ...g, fields: g.fields.filter((f) => f.level === level) })).filter((g) => g.fields.length > 0);
}

/** Lower case, without accents and quotes: «Sviluppo alto» and "sviluppo alto" are the same search. */
export function normalizeSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[«»"'’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Labels shorter than this continue the row above («entro», «per almeno»). */
const SHORT_LABEL = 16;

/**
 * The groups whose fields match every word of `query`, in the field's label or its explanation; a short label such
 * as «entro» only means something under its group, so for those the group's title counts too. An empty query keeps
 * everything.
 */
export function searchGroups<F extends LevelField, G extends LevelGroup<F>>(groups: G[], query: string): G[] {
  const words = normalizeSearch(query).split(" ").filter(Boolean);
  if (!words.length) return groups;
  return groups
    .map((g) => {
      const title = normalizeSearch(g.title);
      return { ...g, fields: g.fields.filter((f) => {
        const text = `${f.label.length < SHORT_LABEL ? title : ""} ${normalizeSearch(f.label)} ${normalizeSearch(f.hint ?? "")}`;
        return words.every((w) => text.includes(w));
      }) };
    })
    .filter((g) => g.fields.length > 0);
}
