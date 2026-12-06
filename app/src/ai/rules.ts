/**
 * The rules behind the AI's tag proposals, as settings: heights and zones in metres, durations in seconds,
 * numbers of players. Each club sets its own (`Dati/fasi.json`, "Regole" in the Proposte tab); the defaults
 * below are the ones agreed with the analyst and are provisional until tuned on reviewed matches
 * (docs/STATO.md, "Regole delle fasi").
 *
 * Distances are from the own goal line of the team they are about, along the pitch.
 */
import type { TagEvent } from "../api/types";
import type { Level } from "./settingsLevels";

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
  /**
   * A phase whose measure (height of the line, depth of the ball) is within this distance of a threshold could as
   * well be the one next to it: its score is lowered and the reason says so (0 = not used).
   */
  edgeMarginM: number;

  // Who has the ball.
  /**
   * A team has the ball when one of its players is within this distance of it; who has it over time is the most
   * likely sequence given those distances (0 = the older rule: two touches in a row by the other team change it).
   */
  possessionReachM: number;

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

  // Play stopped (foul, ball out, goal): nothing is proposed there.
  /** The players walk: their median speed is under this (m/s)... */
  stopPlayerMs: number;
  /** ...with the ball still or not seen, for at least this long. */
  stopMinS: number;
  /** The ball lying still this long is a stoppage whatever the players do (0 = not used). */
  stopStillS: number;
  /** The ball last seen by a line, or heading over it, and then not seen this long: stopped from that moment (0 = not used). */
  stopOutS: number;

  // Shots and crosses, read on the ball's path.
  /** A shot: the ball faster than this (m/s) towards goal... */
  shotMs: number;
  /** ...from within this distance of it. */
  shotRangeM: number;
  /** A shot whose flight is not seen: from a player's feet to the goal mouth within this time (0 = not used). */
  shotGapS: number;
  /** A shot not seen at all: the ball gone from an attacker's feet and found lying for the goal kick within this time (0 = not used). */
  shotOutS: number;
  /** A header or first-time finish (a ball that comes flying and leaves the attacker towards goal) counts from this close (0 = not used). */
  shotCloseM: number;
  /** No shot when the team defending that goal has had the ball for this long: a back-pass or a clearance (0 = not used). */
  shotHolderS: number;
  /** A cross starts in the last metres of the pitch... */
  crossDepthM: number;
  /** ...at least this far from the middle of it... */
  crossWideM: number;
  /** ...and is in the box within this time. */
  crossS: number;
  /** A cross whose flight is not seen: from the wing to the box within this time (0 = not used). */
  crossGapS: number;
  /** An entry into the box across a stretch where the ball is not seen, no longer than this (0 = only with the ball seen all the way). */
  entryGapS: number;

  // Direct play (gioco diretto) and its mirror for the team defending (difesa palla lunga).
  /** A long ball: from the first metres of the pitch of the team that plays it... */
  directFromM: number;
  /** ...at least this far forward... */
  directM: number;
  /** ...landing past this distance from its own goal... */
  directToM: number;
  /** ...in one flight, within this time (0 = direct play is not proposed). */
  directS: number;
  /** The clip goes on this long after the ball lands (the duel and the second ball). */
  directTailS: number;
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
  edgeMarginM: 3,
  possessionReachM: 2.5,
  counterM: 20,
  counterS: 9,
  transitionS: 10,
  transitionLeadS: 3,
  counterpressPlayers: 2,
  counterpressM: 6,
  fillLabels: true,
  pressurePlayers: 2,
  pressureM: 10,
  stopPlayerMs: 1.5,
  stopMinS: 4,
  stopStillS: 5,
  stopOutS: 3,
  shotMs: 12,
  shotRangeM: 35,
  shotGapS: 1.5,
  shotOutS: 40,
  shotCloseM: 12,
  shotHolderS: 3,
  crossDepthM: 30,
  crossWideM: 20,
  crossS: 1.6,
  crossGapS: 2.5,
  entryGapS: 2.5,
  directFromM: 45,
  directM: 30,
  directToM: 60,
  directS: 4,
  directTailS: 6,
};

type NumericKey = { [K in keyof PhaseRules]: PhaseRules[K] extends number ? K : never }[keyof PhaseRules];

export interface RuleField {
  key: NumericKey;
  /** `essential`: in the first view of the window, with the pitch; `advanced`: under «Avanzate». */
  level: Level;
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
  /** The heading over its essential values, in the first view (the full title is for «Avanzate»). */
  short?: string;
  note?: string;
  fields: RuleField[];
}

export const RULE_GROUPS: RuleGroup[] = [
  {
    title: "Senza palla: altezza del blocco",
    short: "Senza palla",
    note: "Misurata sui 4 giocatori di movimento più arretrati di chi difende, in metri dalla propria porta.",
    fields: [
      { key: "lineLowM", level: "essential", label: "Blocco basso sotto", unit: "m", min: 10, max: 45, step: 1, hint: "Linea di chi difende più bassa: blocco basso." },
      { key: "lineHighM", level: "essential", label: "Linea alta da", unit: "m", min: 30, max: 70, step: 1, hint: "Con giocatori avanti è pressing alto, senza è medio." },
      { key: "pressPlayers", level: "essential", label: "Giocatori avanti per il pressing alto", unit: "giocatori", min: 1, max: 10, step: 1, hint: "Di chi difende, nella zona del pressing." },
      { key: "pressZoneM", level: "essential", label: "Zona del pressing: i primi", unit: "m", min: 20, max: 60, step: 1, hint: "Metri dalla porta di chi ha palla." },
    ],
  },
  {
    title: "Con palla: zone del campo",
    short: "Con palla",
    note: "Dove sta la palla, in metri dalla porta di chi attacca.",
    fields: [
      { key: "buildUpEndM", level: "essential", label: "Costruzione bassa fino a", unit: "m", min: 20, max: 50, step: 1, hint: "Poi sviluppo medio, fino allo sviluppo alto." },
      { key: "finalThirdStartM", level: "essential", label: "Sviluppo alto da", unit: "m", min: 55, max: 90, step: 1, hint: "L'ultimo terzo, anche per i contropiedi." },
    ],
  },
  {
    title: "Dopo un recupero",
    short: "Contropiede",
    fields: [
      { key: "possessionReachM", level: "advanced", label: "Possesso: palla entro", unit: "m da un giocatore", min: 0, max: 6, step: 0.5, hint: "Chi ha la palla si decide da quanto è vicino il giocatore più vicino di ogni squadra, campione per campione. 0 = regola di prima (due tocchi di fila dell'altra squadra)." },
      { key: "counterM", level: "essential", label: "Contropiede: palla avanti di", unit: "m", min: 10, max: 50, step: 1, hint: "Dal recupero, arrivando nell'ultimo terzo." },
      { key: "counterS", level: "essential", label: "Contropiede: entro", unit: "s", min: 3, max: 20, step: 1, hint: "Secondi dal recupero." },
      { key: "transitionLeadS", level: "advanced", label: "La clip parte prima del recupero di", unit: "s", min: 0, max: 10, step: 1 },
      { key: "transitionS", level: "advanced", label: "e dura dopo il recupero", unit: "s", min: 4, max: 30, step: 1 },
      { key: "counterpressPlayers", level: "advanced", label: "Riaggressione: giocatori", unit: "", min: 1, max: 6, step: 1 },
      { key: "counterpressM", level: "advanced", label: "entro", unit: "m dalla palla", min: 2, max: 15, step: 1 },
    ],
  },
  {
    title: "Durate e affidabilità",
    short: "Durata delle clip",
    fields: [
      { key: "minPhaseS", level: "advanced", label: "Una fase più corta di", unit: "s", min: 3, max: 60, step: 1, hint: "Si unisce alla precedente." },
      { key: "minClipS", level: "essential", label: "Clip più corta di", unit: "s", min: 3, max: 30, step: 1, hint: "Più corta non viene proposta." },
      { key: "minScore", level: "advanced", label: "Affidabilità minima", unit: "%", min: 0.1, max: 0.95, step: 0.05, scale: 100, hint: "Palla vista poco, calibrazione scarsa o palla contesa abbassano l'affidabilità." },
      { key: "edgeMarginM", level: "advanced", label: "Fase «al limite» entro", unit: "m da una soglia", min: 0, max: 8, step: 0.5, hint: "Linea difensiva o palla così vicine a una soglia: la fase potrebbe essere quella accanto. L'affidabilità scende e la motivazione lo dice. 0 = non usare." },
    ],
  },
  {
    title: "Gioco fermo",
    note: "Fallo, palla fuori, gol, cambio: lì non viene proposto nulla, e la ripresa non conta come recupero.",
    fields: [
      { key: "stopPlayerMs", level: "advanced", label: "Giocatori sotto", unit: "m/s", min: 0.5, max: 3, step: 0.1, hint: "Velocità mediana dei giocatori, con la palla ferma o non vista." },
      { key: "stopMinS", level: "advanced", label: "per almeno", unit: "s", min: 2, max: 15, step: 1 },
      { key: "stopStillS", level: "advanced", label: "Oppure palla ferma per", unit: "s", min: 0, max: 15, step: 1, hint: "Palla ferma nello stesso punto così a lungo: gioco fermo anche se i giocatori si muovono. 0 = non usare." },
      { key: "stopOutS", level: "advanced", label: "Palla uscita e non vista per", unit: "s", min: 0, max: 15, step: 0.5, hint: "Palla vista l'ultima volta vicino a una linea, o diretta fuori: il gioco è fermo da quel momento. 0 = non usare." },
    ],
  },
  {
    title: "Tiri, cross e ingressi in area",
    note: "Letti sul percorso della palla, da quando lascia i piedi di un giocatore.",
    fields: [
      { key: "shotMs", level: "advanced", label: "Tiro: palla verso la porta più veloce di", unit: "m/s", min: 6, max: 25, step: 1 },
      { key: "shotRangeM", level: "advanced", label: "da non più di", unit: "m dalla porta", min: 15, max: 50, step: 1 },
      { key: "shotGapS", level: "advanced", label: "Tiro col volo non visto: in porta entro", unit: "s", min: 0, max: 5, step: 0.5, hint: "Palla dai piedi di chi attacca, non vista, poi davanti alla porta. 0 = non usare." },
      { key: "shotOutS", level: "advanced", label: "Tiro non visto, poi rimessa dal fondo entro", unit: "s", min: 0, max: 90, step: 5, hint: "Palla dai piedi di chi attacca, poi ferma davanti alla porta per la rimessa dal fondo (anche se vista nel frattempo). 0 = non usare." },
      { key: "shotCloseM", level: "advanced", label: "Tiro di prima o di testa: da non più di", unit: "m dalla porta", min: 0, max: 20, step: 1, hint: "Palla che arriva in volo a chi attacca e riparte verso la porta, anche piano. 0 = non usare." },
      { key: "shotHolderS", level: "advanced", label: "Niente tiro se chi difende ha la palla da", unit: "s", min: 0, max: 10, step: 0.5, hint: "Una palla veloce verso la propria porta da chi è in possesso da un po' è un retropassaggio o un rinvio. 0 = non usare." },
      { key: "crossDepthM", level: "advanced", label: "Cross: dagli ultimi", unit: "m di campo", min: 15, max: 50, step: 1 },
      { key: "crossWideM", level: "advanced", label: "ad almeno", unit: "m dal centro", min: 10, max: 30, step: 1, hint: "20 m dal centro è il lato dell'area di rigore." },
      { key: "crossS", level: "advanced", label: "in area entro", unit: "s", min: 0.8, max: 4, step: 0.2 },
      { key: "crossGapS", level: "advanced", label: "Cross col volo non visto: in area entro", unit: "s", min: 0, max: 5, step: 0.5, hint: "Palla dai piedi sulla fascia, non vista, poi in area. 0 = non usare." },
      { key: "entryGapS", level: "advanced", label: "Ingresso in area con la palla non vista per al massimo", unit: "s", min: 0, max: 5, step: 0.5, hint: "Palla fuori area, non vista, poi ritrovata in area vicino a un giocatore. 0 = solo con la palla vista di continuo." },
    ],
  },
  {
    title: "Gioco diretto e difesa su palla lunga",
    note: "Una palla lunga in un solo volo: gioco diretto per chi la gioca, difesa su palla lunga per chi la subisce.",
    fields: [
      { key: "directFromM", level: "advanced", label: "Palla lunga: giocata entro i primi", unit: "m", min: 20, max: 60, step: 1, hint: "Metri dalla porta di chi la gioca." },
      { key: "directM", level: "advanced", label: "in avanti di almeno", unit: "m", min: 15, max: 60, step: 1 },
      { key: "directToM", level: "advanced", label: "arrivando oltre", unit: "m", min: 40, max: 95, step: 1, hint: "Metri dalla porta di chi la gioca." },
      { key: "directS", level: "advanced", label: "entro", unit: "s", min: 0, max: 8, step: 0.5, hint: "0 = il gioco diretto non viene proposto." },
      { key: "directTailS", level: "advanced", label: "La clip continua dopo l'arrivo per", unit: "s", min: 2, max: 15, step: 1, hint: "Per vedere il duello e la seconda palla." },
    ],
  },
  {
    title: "Informazioni di ogni proposta",
    fields: [
      { key: "pressurePlayers", level: "advanced", label: "Pressione sul portatore: avversari", unit: "", min: 1, max: 5, step: 1, hint: "«Contrastata» se in media ce ne sono almeno così." },
      { key: "pressureM", level: "advanced", label: "entro", unit: "m dalla palla", min: 4, max: 20, step: 1 },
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
  /** Events read on the ball's path (tiro, cross, ingresso_area): how many of each. */
  events: Record<string, number>;
}

/** What a set of proposals looks like, to see the effect of the rules before applying them. */
export function phaseSummary(tags: TagEvent[]): PhaseSummary {
  const out: PhaseSummary = { total: 0, attack: {}, defense: {}, transitions: {}, pressure: {}, events: {} };
  const add = (map: Record<string, PhaseCount>, key: string, seconds: number) => {
    const c = (map[key] ??= { n: 0, seconds: 0 });
    c.n++;
    c.seconds += seconds;
  };
  for (const e of tags) {
    if (e.kind === "event" && e.code) out.events[e.code] = (out.events[e.code] ?? 0) + 1;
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
