/**
 * The rules behind the AI's tag proposals, as settings: heights and zones in metres, durations in seconds,
 * numbers of players. Each club sets its own (`Dati/fasi.json`, "Regole" in the Proposte tab); the defaults
 * below are the ones agreed with the analyst and are provisional until tuned on reviewed matches
 * (docs/STATO.md, "Regole delle fasi").
 *
 * Distances are from the own goal line of the team they are about, along the pitch.
 */
import type { TagEvent } from "../api/types";

export interface PhaseRules {
  // Without the ball: the height of the block, from the 4 deepest outfield players of the team defending.
  /** A line lower than this is a low block (blocco basso). */
  lineLowM: number;
  /** A line as high as this, with enough players forward, is a high press (pressing alto). */
  lineHighM: number;
  /** Players of the defending team needed in the zone below for a high press. */
  pressPlayers: number;
  /** The zone: its players are this deep in the half of the team with the ball (m from that team's goal). */
  pressZoneM: number;

  // With the ball: the zone of the pitch the ball is in.
  /** The ball is in the build-up zone (costruzione bassa) up to here. */
  buildUpEndM: number;
  /** From here the ball is in the final third (sviluppo alto); between the two, sviluppo medio. */
  finalThirdStartM: number;

  // Durations and reliability.
  /** A phase shorter than this joins the one before it. */
  minPhaseS: number;
  /** A clip shorter than this is not proposed. */
  minClipS: number;
  /** Proposals less sure than this are not shown. */
  minScore: number;

  // After a recovery.
  /** A counter-attack: the ball advances this far... */
  counterM: number;
  /** ...within this time, reaching the final third. */
  counterS: number;
  /** The clip of a transition runs this long after the recovery. */
  transitionS: number;
  /** And starts this long before it, to show how the ball was won. */
  transitionLeadS: number;
  /** A counter-press: this many players of the team that lost the ball... */
  counterpressPlayers: number;
  /** ...within this distance of the ball in the first 2 s. */
  counterpressM: number;

  // What each proposal carries.
  /** Fill in "Pressione avversaria" (libera / contrastata) on the build-up and middle phases. */
  fillLabels: boolean;
  /** Pressure on the ball carrier: this many opponents... */
  pressurePlayers: number;
  /** ...within this distance of the ball. */
  pressureM: number;
}

export const DEFAULT_RULES: PhaseRules = {
  lineLowM: 28,
  lineHighM: 45,
  pressPlayers: 3,
  pressZoneM: 40,
  buildUpEndM: 35,
  finalThirdStartM: 70,
  minPhaseS: 10,
  minClipS: 8,
  minScore: 0.5,
  counterM: 20,
  counterS: 9,
  transitionS: 10,
  transitionLeadS: 3,
  counterpressPlayers: 2,
  counterpressM: 6,
  fillLabels: true,
  pressurePlayers: 2,
  pressureM: 10,
};

type NumericKey = { [K in keyof PhaseRules]: PhaseRules[K] extends number ? K : never }[keyof PhaseRules];

export interface RuleField {
  key: NumericKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  /** Shown to the analyst as the number: the stored value times this (a share is stored 0–1 and shown as %). */
  scale?: number;
  hint?: string;
}

export interface RuleGroup {
  title: string;
  note?: string;
  fields: RuleField[];
}

export const RULE_GROUPS: RuleGroup[] = [
  {
    title: "Senza palla: altezza del blocco",
    note: "Misurata sui 4 giocatori di movimento più arretrati di chi difende, in metri dalla propria porta.",
    fields: [
      { key: "lineLowM", label: "Blocco basso sotto", unit: "m", min: 10, max: 45, step: 1, hint: "Linea più bassa di così: blocco basso." },
      { key: "lineHighM", label: "Alto da", unit: "m", min: 30, max: 70, step: 1, hint: "Linea alta così o più, con abbastanza giocatori avanti: pressing alto. Senza: blocco medio." },
      { key: "pressPlayers", label: "Giocatori avanti per il pressing alto", unit: "", min: 1, max: 10, step: 1 },
      { key: "pressZoneM", label: "«Avanti» = nei primi", unit: "m", min: 20, max: 60, step: 1, hint: "Metri dalla porta di chi ha palla: è la zona dove devono stare." },
    ],
  },
  {
    title: "Con palla: zone del campo",
    note: "Dove sta la palla, in metri dalla porta di chi attacca.",
    fields: [
      { key: "buildUpEndM", label: "Costruzione bassa fino a", unit: "m", min: 20, max: 50, step: 1 },
      { key: "finalThirdStartM", label: "Sviluppo alto da", unit: "m", min: 55, max: 90, step: 1, hint: "Vale anche per «ultimo terzo» nei contropiedi." },
    ],
  },
  {
    title: "Dopo un recupero",
    fields: [
      { key: "counterM", label: "Contropiede: palla avanti di", unit: "m", min: 10, max: 50, step: 1 },
      { key: "counterS", label: "entro", unit: "s", min: 3, max: 20, step: 1 },
      { key: "transitionLeadS", label: "La clip parte prima del recupero di", unit: "s", min: 0, max: 10, step: 1 },
      { key: "transitionS", label: "e dura dopo il recupero", unit: "s", min: 4, max: 30, step: 1 },
      { key: "counterpressPlayers", label: "Riaggressione: giocatori", unit: "", min: 1, max: 6, step: 1 },
      { key: "counterpressM", label: "entro", unit: "m dalla palla", min: 2, max: 15, step: 1 },
    ],
  },
  {
    title: "Durate e affidabilità",
    fields: [
      { key: "minPhaseS", label: "Una fase più corta di", unit: "s", min: 3, max: 60, step: 1, hint: "Si unisce alla precedente." },
      { key: "minClipS", label: "Clip più corta di", unit: "s", min: 3, max: 30, step: 1, hint: "Non viene proposta." },
      { key: "minScore", label: "Affidabilità minima", unit: "%", min: 0.1, max: 0.95, step: 0.05, scale: 100, hint: "Palla vista poco, calibrazione scarsa o palla contesa abbassano l'affidabilità." },
    ],
  },
  {
    title: "Informazioni di ogni proposta",
    fields: [
      { key: "pressurePlayers", label: "Pressione sul portatore: avversari", unit: "", min: 1, max: 5, step: 1, hint: "«Contrastata» se in media ce ne sono almeno così." },
      { key: "pressureM", label: "entro", unit: "m dalla palla", min: 4, max: 20, step: 1 },
    ],
  },
];

const FIELDS = RULE_GROUPS.flatMap((g) => g.fields);

/** Rules from whatever was saved: unknown or out-of-range values fall back to the defaults, the two ladders stay in order. */
export function mergeRules(raw?: unknown): PhaseRules {
  const out: PhaseRules = { ...DEFAULT_RULES };
  const given = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  for (const f of FIELDS) {
    const v = given[f.key];
    if (typeof v === "number" && Number.isFinite(v)) {
      const clamped = Math.min(f.max, Math.max(f.min, v));
      out[f.key] = Number((Math.round(clamped / f.step) * f.step).toFixed(4));
    }
  }
  if (typeof given.fillLabels === "boolean") out.fillLabels = given.fillLabels;
  if (out.lineLowM >= out.lineHighM) out.lineLowM = out.lineHighM - 1;
  if (out.buildUpEndM >= out.finalThirdStartM) out.buildUpEndM = out.finalThirdStartM - 1;
  return out;
}

/** What is wrong with a draft, in the analyst's words (empty = fine). */
export function ruleProblems(rules: PhaseRules): string[] {
  const out: string[] = [];
  if (rules.lineLowM >= rules.lineHighM) out.push("Il blocco basso deve finire prima dell'alto.");
  if (rules.buildUpEndM >= rules.finalThirdStartM) out.push("La costruzione bassa deve finire prima dello sviluppo alto.");
  return out;
}

export function isDefault(rules: PhaseRules): boolean {
  return (Object.keys(DEFAULT_RULES) as (keyof PhaseRules)[]).every((k) => rules[k] === DEFAULT_RULES[k]);
}

/** Only what the club changed: saved like this, a later change of the defaults still reaches what it never touched. */
export function changedRules(rules: PhaseRules): Partial<PhaseRules> {
  const out: Record<string, number | boolean> = {};
  for (const k of Object.keys(DEFAULT_RULES) as (keyof PhaseRules)[]) if (rules[k] !== DEFAULT_RULES[k]) out[k] = rules[k];
  return out as Partial<PhaseRules>;
}

export interface PhaseCount {
  n: number;
  seconds: number;
}

export interface PhaseSummary {
  total: number;
  /** Phases of possession by where the ball is, and of the team without it by block, plus transitions. */
  attack: Record<string, PhaseCount>;
  defense: Record<string, PhaseCount>;
  transitions: Record<string, PhaseCount>;
  pressure: Record<string, number>;
}

/** What a set of proposals looks like, to see the effect of the rules before applying them. */
export function phaseSummary(tags: TagEvent[]): PhaseSummary {
  const out: PhaseSummary = { total: 0, attack: {}, defense: {}, transitions: {}, pressure: {} };
  const add = (map: Record<string, PhaseCount>, key: string, seconds: number) => {
    const c = (map[key] ??= { n: 0, seconds: 0 });
    c.n++;
    c.seconds += seconds;
  };
  for (const e of tags) {
    if (e.kind !== "moment") continue;
    out.total++;
    const s = e.end - e.start;
    if (e.moment === "possesso") {
      add(out.attack, e.attack_phase, s);
      add(out.defense, e.defense_phase, s);
      const p = e.labels?.pressione_avv;
      if (typeof p === "string") out.pressure[p] = (out.pressure[p] ?? 0) + 1;
    } else if (e.moment === "transizione") {
      add(out.transitions, e.attack_phase, s);
    }
  }
  return out;
}
