/**
 * Named profiles of the rules of the proposals, and the rules of a single match.
 *
 * `Dati/fasi.json` holds several profiles, each with only what differs from the defaults, and which one is the
 * installation's default (the engine reads the first, flat format as one profile «Predefinito»: phase_profiles.py).
 * A match picks a profile (project.rules_profile, "" = the installation's default) and can change some values for
 * itself only (project.rules_overrides, JSON). What the AI uses on a match is always `effectiveRules`.
 */
import { changedRules, DEFAULT_RULES, mergeRules, RULE_GROUPS, type PhaseRules } from "./rules";

export interface RulesProfile {
  id: string;
  name: string;
  /** Only what differs from the defaults. */
  values: Partial<PhaseRules>;
}

export interface RulesSettings {
  version: 2;
  /** The profile of the matches that did not pick one. */
  default: string;
  profiles: RulesProfile[];
}

/** What a match says about its rules (the project's two columns). */
export interface MatchRules {
  rules_profile?: string;
  rules_overrides?: string;
}

export const FIRST_PROFILE: RulesProfile = { id: "predefinito", name: "Predefinito", values: {} };
export const NAME_MAX = 60;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function emptySettings(): RulesSettings {
  return { version: 2, default: FIRST_PROFILE.id, profiles: [{ ...FIRST_PROFILE, values: {} }] };
}

function cleanValues(raw: unknown): Partial<PhaseRules> {
  return changedRules(mergeRules(raw));
}

/** The profiles from what the engine sent: the new format, or the first one (flat differences). */
export function readRulesSettings(raw: unknown): RulesSettings {
  if (!raw || typeof raw !== "object") return emptySettings();
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.profiles)) {
    const out = emptySettings();
    out.profiles[0].values = cleanValues(r);
    return out;
  }
  const profiles: RulesProfile[] = [];
  for (const p of r.profiles as unknown[]) {
    if (!p || typeof p !== "object") continue;
    const { id, name, values } = p as Record<string, unknown>;
    if (typeof id !== "string" || !ID.test(id) || profiles.some((q) => q.id === id)) continue;
    if (typeof name !== "string" || !name.trim() || profiles.some((q) => sameName(q.name, name))) continue;
    profiles.push({ id, name: name.trim(), values: cleanValues(values) });
  }
  if (!profiles.length) return emptySettings();
  const def = typeof r.default === "string" && profiles.some((p) => p.id === r.default) ? (r.default as string) : profiles[0].id;
  return { version: 2, default: def, profiles };
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase("it") === b.trim().toLocaleLowerCase("it");
}

/** The profile with this id, or the installation's default (a match whose profile was deleted falls back to it). */
export function profileOf(settings: RulesSettings, id?: string): RulesProfile {
  return settings.profiles.find((p) => p.id === id) ?? settings.profiles.find((p) => p.id === settings.default) ?? settings.profiles[0] ?? FIRST_PROFILE;
}

/** The values changed for this match only, from the project's JSON text ("" or anything unreadable = none). */
export function parseOverrides(text?: string): Partial<PhaseRules> {
  if (!text) return {};
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    // Only the keys the match set: each one checked and clamped like any saved rule.
    const merged = mergeRules(raw);
    const out: Record<string, number | boolean> = {};
    for (const k of Object.keys(DEFAULT_RULES) as (keyof PhaseRules)[]) if (k in raw) out[k] = merged[k];
    return out as Partial<PhaseRules>;
  } catch {
    return {};
  }
}

export interface EffectiveRules {
  /** What the AI uses on this match: defaults, then the profile, then the match's own values. */
  rules: PhaseRules;
  profile: RulesProfile;
  /** The profile's rules alone (defaults + profile). */
  profileRules: PhaseRules;
  /** The values this match changes, only those that really differ from its profile. */
  overrides: Partial<PhaseRules>;
  /** The match named a profile that no longer exists: it is using the default one. */
  missingProfile: boolean;
}

/** The one place that says which rules a match uses: «Rifai le proposte», the preview and the comparisons go through it. */
export function effectiveRules(settings: RulesSettings, match: MatchRules | null | undefined): EffectiveRules {
  const wanted = match?.rules_profile || "";
  const profile = profileOf(settings, wanted || settings.default);
  const missingProfile = !!wanted && profile.id !== wanted;
  const profileRules = mergeRules(profile.values);
  const own = parseOverrides(match?.rules_overrides);
  const rules = mergeRules({ ...profileRules, ...own });
  return { rules, profile, profileRules, overrides: overridesFor(rules, profileRules), missingProfile };
}

/** The values of `rules` that differ from `base`: what a match keeps of its own on top of its profile. */
export function overridesFor(rules: PhaseRules, base: PhaseRules): Partial<PhaseRules> {
  const out: Record<string, number | boolean> = {};
  for (const k of Object.keys(DEFAULT_RULES) as (keyof PhaseRules)[]) if (rules[k] !== base[k]) out[k] = rules[k];
  return out as Partial<PhaseRules>;
}

/** Where a value comes from, for the dialog: changed for this match, in the profile, or the default. */
export function ruleSource(key: keyof PhaseRules, profile: RulesProfile, overrides: Partial<PhaseRules>): "match" | "profile" | "default" {
  if (key in overrides) return "match";
  if (key in profile.values) return "profile";
  return "default";
}

/** `wanted`, or `wanted (2)`, `wanted (3)`…: never the name of another profile. */
export function uniqueName(names: string[], wanted: string): string {
  const base = (wanted.trim() || "Profilo").slice(0, NAME_MAX);
  if (!names.some((n) => sameName(n, base))) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base.slice(0, NAME_MAX - String(i).length - 3)} (${i})`;
    if (!names.some((n) => sameName(n, candidate))) return candidate;
  }
}

/** A new id from the name ("Serie C" → "serie-c", or "serie-c-2" when taken). */
export function newProfileId(settings: RulesSettings, name: string): string {
  const base = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "profilo";
  const taken = new Set(settings.profiles.map((p) => p.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** A name the analyst typed for a profile: what is wrong with it ("" = fine). */
export function nameProblem(settings: RulesSettings, name: string, exceptId?: string): string {
  const n = name.trim();
  if (!n) return "Scrivi un nome.";
  if (n.length > NAME_MAX) return `Al massimo ${NAME_MAX} caratteri.`;
  if (settings.profiles.some((p) => p.id !== exceptId && sameName(p.name, n))) return "C'è già un profilo con questo nome.";
  return "";
}

// -- the profile as a file, to pass to another installation ------------------------------------------------------

export const PROFILE_FILE_FORMAT = "matchmind-regole-fasi";
export const PROFILE_FILE_VERSION = 1;

export interface ProfileFile {
  format: typeof PROFILE_FILE_FORMAT;
  version: number;
  name: string;
  /** All the values of the profile (not only the differences): the file means the same with other defaults. */
  values: PhaseRules;
  app_version: string;
  exported_at: string;
}

export function profileFile(profile: RulesProfile, appVersion: string, now = new Date()): ProfileFile {
  return {
    format: PROFILE_FILE_FORMAT,
    version: PROFILE_FILE_VERSION,
    name: profile.name,
    values: mergeRules(profile.values),
    app_version: appVersion,
    exported_at: now.toISOString(),
  };
}

export function profileFileName(profile: RulesProfile): string {
  return `Regole ${profile.name}`.replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, " ").trim().slice(0, 80) + ".json";
}

export type ReadProfile = { ok: true; name: string; values: Partial<PhaseRules>; notices: string[] } | { ok: false; error: string };

const FIELD_BY_KEY = new Map(RULE_GROUPS.flatMap((g) => g.fields).map((f) => [f.key as string, f]));

function shown(key: string, v: number): string {
  const f = FIELD_BY_KEY.get(key);
  const n = Math.round(v * (f?.scale ?? 1) * 100) / 100;
  return `${String(n).replace(".", ",")}${f?.unit && !f.unit.includes(" ") ? ` ${f.unit}` : ""}`;
}

function labelOf(key: string): string {
  const f = FIELD_BY_KEY.get(key);
  if (!f) return key;
  const group = RULE_GROUPS.find((g) => g.fields.includes(f));
  // Labels like "entro" only make sense under their group: say which.
  return f.label.length < 12 && group ? `${group.title} › ${f.label}` : f.label;
}

/**
 * A profile file chosen by the analyst, checked with the same rules as the saved ones: unknown keys are ignored,
 * values out of range are brought inside, and each of these is said in a notice. Only what differs from the
 * defaults is kept.
 */
export function readProfileFile(text: string): ReadProfile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "Il file non è un profilo di regole: non è un JSON leggibile." };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Il file non è un profilo di regole." };
  const r = raw as Record<string, unknown>;
  if (r.format !== PROFILE_FILE_FORMAT) return { ok: false, error: "Il file non è un profilo di regole di Trama Match." };
  if (typeof r.version === "number" && r.version > PROFILE_FILE_VERSION) {
    return { ok: false, error: "Il profilo è stato salvato da una versione più recente di Trama Match: aggiorna il programma." };
  }
  const values = r.values;
  if (!values || typeof values !== "object" || Array.isArray(values)) return { ok: false, error: "Il file non contiene regole." };
  const given = values as Record<string, unknown>;
  const notices: string[] = [];
  const known = new Set<string>(Object.keys(DEFAULT_RULES));
  const unknown = Object.keys(given).filter((k) => !known.has(k));
  if (unknown.length) notices.push(`Ignorate ${unknown.length === 1 ? "una regola sconosciuta" : `${unknown.length} regole sconosciute`} (forse di un'altra versione): ${unknown.join(", ")}.`);
  const wrongType = Object.keys(given).filter((k) => known.has(k) && typeof given[k] !== typeof DEFAULT_RULES[k as keyof PhaseRules]);
  if (wrongType.length) notices.push(`Valori non validi, usato il predefinito: ${wrongType.map(labelOf).join(", ")}.`);
  const merged = mergeRules(given);
  for (const [key, f] of FIELD_BY_KEY) {
    const v = given[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const got = merged[f.key];
    if (v < f.min || v > f.max) notices.push(`${labelOf(key)}: ${shown(key, v)} fuori dai limiti, portato a ${shown(key, got)}.`);
  }
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, NAME_MAX) : "Profilo importato";
  return { ok: true, name, values: changedRules(merged), notices };
}

/** The settings with a profile read from a file added (its name made unique). */
export function withImported(settings: RulesSettings, name: string, values: Partial<PhaseRules>): { settings: RulesSettings; profile: RulesProfile } {
  const unique = uniqueName(settings.profiles.map((p) => p.name), name);
  const profile: RulesProfile = { id: newProfileId(settings, unique), name: unique, values };
  return { settings: { ...settings, profiles: [...settings.profiles, profile] }, profile };
}

/**
 * The profile a new match starts from (A4): a women's competition starts from «Femminile», if the analyst kept it
 * (by id, or a profile with that name), everything else from the installation's default (""). Wired to «Nuova gara»
 * once the competitions know their gender (D2).
 */
export function startingProfile(gender: "men" | "women" | "" | undefined, settings: RulesSettings): string {
  if (gender !== "women") return "";
  const women = settings.profiles.find((p) => p.id === "femminile") ?? settings.profiles.find((p) => sameName(p.name, "Femminile"));
  return women && women.id !== settings.default ? women.id : "";
}

/** «Professionisti» or «Professionisti · 2 valori di questa gara»: what a match uses, in one line (Prepara, AI). */
export function profileLine(settings: RulesSettings, match: MatchRules | null | undefined): string {
  const eff = effectiveRules(settings, match);
  const n = Object.keys(eff.overrides).length;
  return n ? `${eff.profile.name} · ${n === 1 ? "1 valore" : `${n} valori`} di questa gara` : eff.profile.name;
}
