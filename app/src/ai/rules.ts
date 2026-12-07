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
  // The zone of the ball in a possession (zona bassa / media / alta; for the team without the ball, by the rule of
  // opposites, blocco alto / medio / basso).
  /** The ball is in the low zone up to here. */
  buildUpEndM: number;
  /** From here the ball is in the high zone (the final third); between the two, the middle zone. */
  finalThirdStartM: number;

  // Durations and reliability.
  /** The ball must stay in a new zone this long for the possession to be cut there (shorter: it joins the clip before). */
  minPhaseS: number;
  /** A clip shorter than this is not proposed. */
  minClipS: number;
  /** Proposals less sure than this are not shown. */
  minScore: number;
  // Who has the ball.
  /**
   * A team has the ball when one of its players is within this distance of it; who has it over time is the most
   * likely sequence given those distances (0 = the older rule: two touches in a row by the other team change it).
   */
  possessionReachM: number;

  // After a recovery.
  /** A counter-attack (contropiede; otherwise consolidamento): the ball advances this far... */
  counterM: number;
  /** ...within this time, reaching the final third. */
  counterS: number;
  /** The clip of a transition runs this long after the recovery. */
  transitionS: number;
  /** And starts this long before it, to show how the ball was won. */
  transitionLeadS: number;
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
  buildUpEndM: 35,
  finalThirdStartM: 70,
  minPhaseS: 10,
  minClipS: 8,
  minScore: 0.5,
  possessionReachM: 2.5,
  counterM: 20,
  counterS: 9,
  transitionS: 10,
  transitionLeadS: 3,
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
    title: "Zona della palla",
    short: "Zona della palla",
    note: "Dove sta la palla, in metri dalla porta di chi attacca. Per chi difende vale al contrario: zona alta = blocco basso.",
    fields: [
      { key: "buildUpEndM", level: "essential", label: "Costruzione bassa fino a", unit: "m", min: 20, max: 50, step: 1, hint: "Zona bassa. Per chi difende, al contrario: pressing alto." },
      { key: "finalThirdStartM", level: "essential", label: "Sviluppo alto da", unit: "m", min: 55, max: 90, step: 1, hint: "Zona alta, l'ultimo terzo, anche per i contropiedi. Per chi difende: blocco basso." },
    ],
  },
  {
    title: "Dopo un recupero",
    short: "Contropiede",
    fields: [
      { key: "possessionReachM", level: "advanced", label: "Possesso: palla entro", unit: "m da un giocatore", min: 0, max: 6, step: 0.5, hint: "Chi ha la palla si decide da quanto è vicino il giocatore più vicino di ogni squadra, campione per campione. 0 = regola di prima (due tocchi di fila dell'altra squadra)." },
      { key: "counterM", level: "essential", label: "Contropiede: palla avanti di", unit: "m", min: 10, max: 50, step: 1, hint: "Dal recupero, arrivando nell'ultimo terzo; altrimenti è consolidamento." },
      { key: "counterS", level: "essential", label: "Contropiede: entro", unit: "s", min: 3, max: 20, step: 1, hint: "Secondi dal recupero." },
      { key: "transitionLeadS", level: "advanced", label: "La clip parte prima del recupero di", unit: "s", min: 0, max: 10, step: 1 },
      { key: "transitionS", level: "advanced", label: "e dura dopo il recupero", unit: "s", min: 4, max: 30, step: 1 },
    ],
  },
  {
    title: "Durate e affidabilità",
    short: "Durata delle clip",
    fields: [
      { key: "minPhaseS", level: "advanced", label: "Cambio di zona più breve di", unit: "s", min: 3, max: 60, step: 1, hint: "Non spezza il possesso: resta nella clip di prima." },
      { key: "minClipS", level: "essential", label: "Clip più corta di", unit: "s", min: 3, max: 30, step: 1, hint: "Più corta non viene proposta." },
      { key: "minScore", level: "advanced", label: "Affidabilità minima", unit: "%", min: 0.1, max: 0.95, step: 0.05, scale: 100, hint: "Palla vista poco, calibrazione scarsa o palla contesa abbassano l'affidabilità." },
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
];

const FIELDS = RULE_GROUPS.flatMap((g) => g.fields);

/** Rules from whatever was saved: unknown or out-of-range values fall back to the defaults, the zones stay in order. */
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
  if (out.buildUpEndM >= out.finalThirdStartM) out.buildUpEndM = out.finalThirdStartM - 1;
  return out;
}

/** What is wrong with a draft, in the analyst's words (empty = fine). */
export function ruleProblems(rules: PhaseRules): string[] {
  const out: string[] = [];
  if (rules.buildUpEndM >= rules.finalThirdStartM) out.push("La zona bassa deve finire prima della zona alta.");
  return out;
}

export function isDefault(rules: PhaseRules): boolean {
  return (Object.keys(DEFAULT_RULES) as (keyof PhaseRules)[]).every((k) => rules[k] === DEFAULT_RULES[k]);
}

/** Only what the club changed: saved like this, a later change of the defaults still reaches what it never touched. */
export function changedRules(rules: PhaseRules): Partial<PhaseRules> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(DEFAULT_RULES) as (keyof PhaseRules)[]) if (rules[k] !== DEFAULT_RULES[k]) out[k] = rules[k];
  return out as Partial<PhaseRules>;
}

export interface PhaseCount {
  n: number;
  seconds: number;
}

export interface PhaseSummary {
  total: number;
  /** Possessions by the zone of the ball (bassa / media / alta), long balls, and the transitions (of which counter-attacks). */
  zones: Record<string, PhaseCount>;
  direct: PhaseCount;
  transitions: number;
  transitionSeconds: number;
  counters: number;
  /** Events read on the ball's path (tiro, cross, ingresso_area): how many of each. */
  events: Record<string, number>;
}

/** What a set of proposals looks like, to see the effect of the rules before applying them. */
export function phaseSummary(tags: TagEvent[]): PhaseSummary {
  const out: PhaseSummary = { total: 0, zones: {}, direct: { n: 0, seconds: 0 }, transitions: 0, transitionSeconds: 0, counters: 0, events: {} };
  for (const e of tags) {
    if (e.kind === "event" && e.code) out.events[e.code] = (out.events[e.code] ?? 0) + 1;
    if (e.kind !== "moment") continue;
    out.total++;
    const s = e.end - e.start;
    if (e.moment === "possesso" && e.attack_phase === "gioco_diretto") {
      out.direct.n++;
      out.direct.seconds += s;
    } else if (e.moment === "possesso") {
      const z = typeof e.labels?.zona_palla === "string" ? e.labels.zona_palla : "";
      const c = (out.zones[z] ??= { n: 0, seconds: 0 });
      c.n++;
      c.seconds += s;
    } else if (e.moment === "transizione") {
      out.transitions++;
      out.transitionSeconds += s;
      if (e.attack_phase === "contropiede") out.counters++;
    }
  }
  return out;
}
