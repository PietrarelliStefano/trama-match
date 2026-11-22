/**
 * The weights behind the order of importance (patterns.ts) as settings of the installation: limits and steps for the
 * window «Pesi dell'importanza», cleaning of what was saved, and the file itself (`Dati/classifica.json`: only what
 * differs from RANKING_DEFAULTS, plus the switch and the model of «Usa le mie scelte», learn.ts).
 * Every key of RankingSettings must have a field here (a test checks it).
 */
import { modelFromSettings, modelToSettings, type LearnedModel } from "./learn";
import { RANKING_DEFAULTS, RANKING_LABELS, type RankingSettings } from "./patterns";
import type { Level } from "./settingsLevels";

export interface RankingField {
  key: keyof RankingSettings;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  /** `essential`: in the first view of the window; `advanced`: under «Avanzate». */
  level: Level;
  /** In the first view: a plain label (the full one, RANKING_LABELS, stays for «Avanzate» and the search). */
  short?: string;
  /** One line under the label: what the value does. */
  hint?: string;
}

export interface RankingGroup {
  title: string;
  /** The heading over its essential values, in the first view. */
  short?: string;
  note?: string;
  fields: RankingField[];
}

type Extra = { level?: Level; short?: string; hint?: string; unit?: string };
const f = (key: keyof RankingSettings, min: number, max: number, step: number, extra: Extra = {}): RankingField => ({
  key, label: RANKING_LABELS[key], unit: extra.unit ?? "", min, max, step, level: extra.level ?? "advanced",
  ...(extra.short ? { short: extra.short } : {}), ...(extra.hint ? { hint: extra.hint } : {}),
});
const share = (key: keyof RankingSettings, extra: Extra = {}) => f(key, 0, 1, 0.05, { unit: "0–1", ...extra });
const essential = (short: string, hint: string, unit?: string): Extra => ({ level: "essential", short, hint, ...(unit ? { unit } : {}) });

export const RANKING_GROUPS: RankingGroup[] = [
  {
    title: "Efficacia di una clip",
    short: "Quanto funziona una clip",
    note: "Le tre quote contano in proporzione tra loro: non devono fare 1.",
    fields: [
      share("outcomeShare", essential("Esito", "Come finisce l'azione, dalla tabella degli esiti.", "quota")),
      share("progressionShare", essential("Progressione", "Avanzamento verso la porta (xT) e velocità.", "quota")),
      share("bypassShare", essential("Avversari superati", "Quanti avversari restano dietro la palla.", "quota")),
    ],
  },
  {
    title: "Quanto vale ogni esito",
    short: "Quanto vale ogni esito",
    note: "Da 0 (il peggio) a 1 (il meglio), per la squadra che ha la palla.",
    fields: [
      share("outShot", essential("Tiro o gol", "Il meglio che può succedere.")),
      share("outBox", essential("Ingresso in area", "Palla portata in area di rigore.")),
      share("outFinalThird", essential("Ultimo terzo", "Palla portata nell'ultimo terzo.")),
      share("outHalfway", essential("Metà campo superata", "Palla portata oltre la metà campo.")),
      share("outFoul", { hint: "Si legge solo dai tag (etichetta o evento fallo)." }),
      share("outKept"),
      share("outLongBall"),
      share("outLostMiddle", essential("Persa nel terzo centrale", "Palla persa a metà campo.")),
      share("outLostOwn", essential("Persa nel proprio terzo", "La perdita pericolosa: il peggio.")),
    ],
  },
  {
    title: "Ultime gare della squadra",
    short: "Ultime gare",
    note: "Con «Ultime gare» in coda, le costanti si cercano anche nelle altre gare della squadra in Trama Match.",
    fields: [f("otherMatches", 1, 9, 1, essential("Altre gare lette", "Le più recenti: 4 = le ultime 5 con questa.", "gare"))],
  },
  {
    title: "Palle inattive (corner, punizioni, rimesse laterali)",
    note: "Tiro o gol valgono come «Esito: tiro o gol».",
    fields: [share("outSetFirst"), share("outSetSecond"), share("outSetCleared"), share("outSetCounter"), f("setShotS", 3, 20, 1, { unit: "s" }), f("setFlightS", 1, 6, 0.5, { unit: "s" })],
  },
  {
    title: "Somiglianza tra due clip",
    note: "Due clip si somigliano per come iniziano (l'esito non conta: come finisce una situazione si calcola dopo). In proporzione tra loro. Sulle palle inattive: percorso = battuta, struttura = giocatori in area e marcatura.",
    fields: [share("routeWeight"), share("structureWeight")],
  },
  {
    title: "Costanti (situazioni ricorrenti)",
    note: "Un gruppo di clip simili è una costante solo se è più stretto di quelli che dà il caso (gli stessi inizi, strutture e pressioni mescolati tra le clip). «Quanto devono ripetersi le situazioni» cambia le ultime due voci.",
    fields: [
      f("clusterQuantile", 0.05, 0.5, 0.01), f("clusterMinDistance", 0, 0.5, 0.01), f("clusterMaxDistance", 0.1, 1, 0.05), f("minPattern", 2, 10, 1, { unit: "clip" }),
      f("shrinkClips", 0, 10, 1, { unit: "clip" }), f("patternChance", 0.01, 1, 0.01), f("minCodeClips", 3, 30, 1, { unit: "clip" }),
    ],
  },
  {
    title: "Cosa si legge di ogni clip",
    note: "Cambiare questi valori fa rileggere le altre gare della squadra.",
    fields: [f("windowS", 4, 30, 1, { unit: "s" }), f("consequenceS", 0, 30, 1, { unit: "s" }), f("openingS", 2, 10, 0.5, { unit: "s" }), f("pressZoneM", 20, 60, 1, { unit: "m" }), f("minPlayers", 5, 10, 1, { unit: "giocatori" })],
  },
  {
    title: "Le mie scelte (sperimentale)",
    fields: [share("learnedShare")],
  },
];

/**
 * «Quanto devono ripetersi le situazioni», in words: how strict a group of similar clips must be to be a pattern
 * (patternChance) and how many clips a code needs before patterns are looked for (minCodeClips). «Normale» is the
 * default; the exact numbers stay under «Avanzate».
 */
export type RepeatLevel = "poco" | "normale" | "molto";

export const REPEAT_LEVELS: { id: RepeatLevel; label: string; hint: string; values: Pick<RankingSettings, "patternChance" | "minCodeClips"> }[] = [
  { id: "poco", label: "Poco", hint: "Più costanti, anche con poche clip per codice: qualcuna può essere un caso.", values: { patternChance: 0.2, minCodeClips: 6 } },
  { id: "normale", label: "Normale", hint: "Il predefinito: una costante solo se il caso ne dà una così stretta meno di 5 volte su 100.", values: { patternChance: RANKING_DEFAULTS.patternChance, minCodeClips: RANKING_DEFAULTS.minCodeClips } },
  { id: "molto", label: "Molto", hint: "Meno costanti, solo quelle molto chiare e con più clip per codice.", values: { patternChance: 0.01, minCodeClips: 12 } },
];

/** Which of the three the settings are (null: numbers changed by hand under «Avanzate»). */
export function repeatLevel(s: RankingSettings): RepeatLevel | null {
  return REPEAT_LEVELS.find((l) => l.values.patternChance === s.patternChance && l.values.minCodeClips === s.minCodeClips)?.id ?? null;
}

export function withRepeatLevel(s: RankingSettings, level: RepeatLevel): RankingSettings {
  const l = REPEAT_LEVELS.find((x) => x.id === level);
  return l ? { ...s, ...l.values } : s;
}

export const RANKING_FIELDS = RANKING_GROUPS.flatMap((g) => g.fields);

/** Settings from whatever was saved or typed: unknown values fall back to the defaults, the others are brought within their limits and steps. */
export function cleanRanking(raw?: unknown): RankingSettings {
  const out: RankingSettings = { ...RANKING_DEFAULTS };
  const given = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  for (const field of RANKING_FIELDS) {
    const v = given[field.key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const clamped = Math.min(field.max, Math.max(field.min, v));
    out[field.key] = Number((Math.round(clamped / field.step) * field.step).toFixed(4));
  }
  if (out.clusterMinDistance > out.clusterMaxDistance) out.clusterMinDistance = out.clusterMaxDistance;
  return out;
}

/** What is wrong with a draft, in the analyst's words (empty = fine). */
export function rankingProblems(s: RankingSettings): string[] {
  const out: string[] = [];
  if (s.outcomeShare + s.progressionShare + s.bypassShare <= 0) out.push("L'efficacia ha bisogno di almeno una quota sopra zero (esito, progressione o avversari superati).");
  if (s.routeWeight + s.structureWeight <= 0) out.push("La somiglianza ha bisogno di almeno un peso sopra zero (percorso o struttura).");
  if (s.clusterMinDistance > s.clusterMaxDistance) out.push("La distanza «sempre la stessa situazione» non può superare la distanza massima dentro una costante.");
  if (s.outLostOwn > s.outShot) out.push("Una palla persa nel proprio terzo non può valere più di un tiro.");
  return out;
}

export function isDefaultRanking(s: RankingSettings): boolean {
  return (Object.keys(RANKING_DEFAULTS) as (keyof RankingSettings)[]).every((k) => s[k] === RANKING_DEFAULTS[k]);
}

/** Only what was changed: saved like this, a later change of the defaults still reaches what was never touched. */
export function changedRanking(s: RankingSettings): Partial<RankingSettings> {
  const out: Partial<RankingSettings> = {};
  for (const k of Object.keys(RANKING_DEFAULTS) as (keyof RankingSettings)[]) if (s[k] !== RANKING_DEFAULTS[k]) out[k] = s[k];
  return out;
}

/** What the weights window edits and the ranking uses. */
export interface RankingChoice {
  settings: RankingSettings;
  /** «Usa le mie scelte (sperimentale)». */
  useLearned: boolean;
  /** The model fitted on the analyst's choices, kept also while switched off. */
  model: LearnedModel | null;
}

export const DEFAULT_CHOICE: RankingChoice = { settings: RANKING_DEFAULTS, useLearned: false, model: null };

/** The saved file (numbers and switches only) as a choice. */
export function choiceFromFile(raw: unknown): RankingChoice {
  const model = modelFromSettings(raw);
  const on = !!raw && typeof raw === "object" && (raw as Record<string, unknown>).useLearned === true;
  return { settings: cleanRanking(raw), useLearned: on && !!model, model };
}

/** The file to save, and what the ranking is asked with (the worker reads weights and model from it). */
export function choiceToFile(c: RankingChoice): Record<string, number | boolean> {
  return { ...changedRanking(c.settings), ...(c.model ? modelToSettings(c.model) : {}), ...(c.useLearned && c.model ? { useLearned: true } : {}) };
}
