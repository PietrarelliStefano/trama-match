/**
 * The weights behind the order of importance (patterns.ts) as settings of the installation: limits and steps for the
 * window «Pesi dell'importanza», cleaning of what was saved, and the file itself (`Dati/classifica.json`: only what
 * differs from RANKING_DEFAULTS, plus the switch and the model of «Usa le mie scelte», learn.ts).
 * Every key of RankingSettings must have a field here (a test checks it).
 */
import { modelFromSettings, modelToSettings, type LearnedModel } from "./learn";
import { RANKING_DEFAULTS, RANKING_LABELS, type RankingSettings } from "./patterns";

export interface RankingField {
  key: keyof RankingSettings;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
}

export interface RankingGroup {
  title: string;
  note?: string;
  fields: RankingField[];
}

const f = (key: keyof RankingSettings, min: number, max: number, step: number, unit = ""): RankingField => ({ key, label: RANKING_LABELS[key], unit, min, max, step });
const share = (key: keyof RankingSettings) => f(key, 0, 1, 0.05);

export const RANKING_GROUPS: RankingGroup[] = [
  {
    title: "Efficacia di una clip",
    note: "Le tre quote contano in proporzione tra loro: non devono fare 1.",
    fields: [share("outcomeShare"), share("progressionShare"), share("bypassShare")],
  },
  {
    title: "Quanto vale ogni esito",
    note: "Da 0 (il peggio) a 1 (il meglio), per la squadra che ha la palla.",
    fields: [share("outShot"), share("outBox"), share("outFinalThird"), share("outHalfway"), share("outFoul"), share("outKept"), share("outLongBall"), share("outLostMiddle"), share("outLostOwn")],
  },
  {
    title: "Palle inattive (corner, punizioni, rimesse laterali)",
    note: "Tiro o gol valgono come «Esito: tiro o gol».",
    fields: [share("outSetFirst"), share("outSetSecond"), share("outSetCleared"), share("outSetCounter"), f("setShotS", 3, 20, 1), f("setFlightS", 1, 6, 0.5)],
  },
  {
    title: "Somiglianza tra due clip",
    note: "Due clip si somigliano per come iniziano (l'esito non conta: come finisce una situazione si calcola dopo). In proporzione tra loro. Sulle palle inattive: percorso = battuta, struttura = giocatori in area e marcatura.",
    fields: [share("routeWeight"), share("structureWeight")],
  },
  {
    title: "Costanti (situazioni ricorrenti)",
    note: "Un gruppo di clip simili è una costante solo se è più stretto di quelli che dà il caso (gli stessi inizi, strutture e pressioni mescolati tra le clip).",
    fields: [f("clusterQuantile", 0.05, 0.5, 0.01), f("clusterMinDistance", 0, 0.5, 0.01), f("clusterMaxDistance", 0.1, 1, 0.05), f("minPattern", 2, 10, 1), f("patternChance", 0.01, 1, 0.01), f("minCodeClips", 3, 30, 1), f("shrinkClips", 0, 10, 1)],
  },
  {
    title: "Cosa si legge di ogni clip",
    note: "Cambiare questi valori fa rileggere le altre gare della squadra.",
    fields: [f("windowS", 4, 30, 1), f("consequenceS", 0, 30, 1), f("openingS", 2, 10, 0.5), f("pressZoneM", 20, 60, 1), f("minPlayers", 5, 10, 1)],
  },
  {
    title: "Le mie scelte (sperimentale)",
    fields: [share("learnedShare")],
  },
];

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
