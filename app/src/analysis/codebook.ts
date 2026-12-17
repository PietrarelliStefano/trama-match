/**
 * The default code window (see docs/PULSANTIERA.md).
 *
 * Everything is defined in neutral terms. A code's `name` is how it reads
 * when the analysed team is the one doing it; `nameOpp` is how the same
 * fact reads, from the analysed team's side, when the opponent does it.
 */

export type Team = "home" | "away";
export type Moment = "possesso" | "transizione" | "palla_inattiva" | "gioco_fermo";
/** attack = describes the team on the ball (owner); defense = the other team. */
export type Side = "attack" | "defense";
export type Momento = "FP" | "FNP" | "TP" | "TN" | "PI" | "GF";

export interface LabelValue {
  id: string;
  name: string;
  nameOpp?: string;
}

export interface LabelGroup {
  id: string;
  name: string;
  nameOpp?: string;
  side: Side;
  exclusive: boolean;
  values: LabelValue[];
}

export interface MomentCode {
  kind: "moment";
  id: string;
  moment: Moment;
  /** Which slot the button fills; null for "gioco fermo". */
  side: Side | null;
  key: string;
  /** ⇧ + key tags the opponent (set pieces). */
  shiftOpp: boolean;
  name: string;
  nameOpp: string;
  groups: string[];
  disabled?: boolean;
  /**
   * One touch: the key makes a clip from `lead` s before to `lag` s after,
   * instead of opening a moment that runs until the next key.
   */
  oneTouch?: boolean;
  lead?: number;
  lag?: number;
  /**
   * A sub-phase (blocco basso, contropiede…): the detail of one of the four moments (`parent`), chosen by hand in the clip.
   * No key and no button in the code window unless the analyst gives it a key; everywhere else it is a moment like the others.
   */
  parent?: string;
}

export interface EventCode {
  kind: "event" | "marker";
  id: string;
  key: string;
  name: string;
  nameOpp: string;
  lead: number;
  lag: number;
  color: string;
  groups: string[];
  custom?: boolean;
  disabled?: boolean;
}

export type Code = MomentCode | EventCode;

export const MOMENTO_INFO: Record<Momento, { label: string; long: string; color: string }> = {
  FP: { label: "FP", long: "Fase di possesso", color: "#4c8dff" },
  FNP: { label: "FNP", long: "Fase di non possesso", color: "#ef5f5a" },
  TP: { label: "TP", long: "Transizione positiva", color: "#37c88a" },
  TN: { label: "TN", long: "Transizione negativa", color: "#f29a3e" },
  PI: { label: "PI", long: "Palle inattive", color: "#a68bf6" },
  GF: { label: "GF", long: "Gioco fermo", color: "#6b7480" },
};

/** Every abbreviation of the interface with its whole name (A3): the tooltips and the «Sigle» of the guide read it. */
export const SIGLE: { sigla: string; long: string }[] = [
  ...(Object.keys(MOMENTO_INFO) as Momento[]).map((k) => ({ sigla: k, long: MOMENTO_INFO[k].long })),
  { sigla: "EV", long: "Evento (istantaneo)" },
];
const SIGLA_LONG = new Map(SIGLE.map((s) => [s.sigla, s.long]));
/** «TN = Transizione negativa»; the sigla itself when unknown. */
export const siglaTitle = (sigla: string): string => (SIGLA_LONG.has(sigla) ? `${sigla} = ${SIGLA_LONG.get(sigla)}` : sigla);

const v = (id: string, name: string, nameOpp?: string): LabelValue => ({ id, name, nameOpp });
const g = (id: string, name: string, side: Side, values: LabelValue[], nameOpp?: string, exclusive = true): LabelGroup => ({
  id, name, nameOpp, side, exclusive, values,
});

export const GROUPS: LabelGroup[] = [
  // Possession outcome: values are relative to the team on the ball.
  g("esito", "Esito", "attack", [
    v("tiro", "Tiro", "Tiro subito"),
    v("ingresso_area", "Ingresso in area", "Ingresso in area subito"),
    v("pi_conquistata", "Palla inattiva conquistata", "Palla inattiva concessa"),
    v("palla_persa", "Palla persa", "Recupero palla"),
    v("ricomincia", "Ricomincia da dietro", "Li costringiamo a ricominciare"),
    v("gol", "Gol", "Gol subito"),
  ]),
  g("esito_tr", "Esito", "attack", [
    v("tiro", "Tiro", "Tiro subito"),
    v("ingresso_area", "Ingresso in area", "Ingresso in area subito"),
    v("pi_conquistata", "Palla inattiva conquistata", "Fallo tattico"),
    v("persa_subito", "Palla persa subito", "Recupero immediato"),
    v("consolidato", "Possesso consolidato", "Loro consolidano"),
    v("gol", "Gol", "Gol subito"),
  ]),
  g("esito_pi", "Esito", "attack", [
    v("tiro", "Tiro", "Tiro subito"),
    v("gol", "Gol", "Gol subito"),
    v("seconda_nostra", "Seconda palla nostra", "Seconda palla loro"),
    v("seconda_loro", "Seconda palla loro", "Seconda palla nostra"),
    v("nessun_pericolo", "Nessun pericolo", "Nessun pericolo"),
  ]),
  // Where the ball was, read from the possession (computed by the pre-analysis, never guessed): for the team on the
  // ball the zone, for the team without it the block it implies (the rule of opposites: possession high = low block).
  g("zona_palla", "Zona della palla", "attack", [
    v("bassa", "Zona bassa", "Blocco alto"),
    v("media", "Zona media", "Blocco medio"),
    v("alta", "Zona alta", "Blocco basso"),
  ], "Blocco"),
  g("rinvio_tipo", "Tipo", "attack", [v("rimessa_fondo", "Rimessa dal fondo"), v("da_presa", "Rinvio da presa")]),
  g("rinvio_modo", "Modalità", "attack", [v("corto", "Corto"), v("medio", "Medio"), v("lungo", "Lungo")]),
  g("lato", "Lato", "attack", [v("sx", "Sinistra", "Destra"), v("centro", "Centro"), v("dx", "Destra", "Sinistra")]),
  g("pressione_avv", "Pressione avversaria", "attack", [v("libera", "Libera", "Assente"), v("contrastata", "Contrastata", "Presente")], "Nostra pressione"),
  g("struttura", "Struttura", "attack", [v("catena_laterale", "Catena laterale"), v("centrale", "Centrale"), v("cambio_gioco", "Cambio gioco")]),
  g("duello", "Duello", "attack", [v("vinto", "Vinto", "Perso"), v("perso", "Perso", "Vinto")]),
  g("seconda_palla", "Seconda palla", "attack", [v("nostra", "Nostra", "Loro"), v("loro", "Loro", "Nostra")]),
  g("atteggiamento", "Atteggiamento", "defense", [
    v("pressione_alta", "Pressione alta", "Ci pressano alti"),
    v("lasciamo", "Lasciamo costruire", "Ci lasciano costruire"),
  ]),
  g("innesco", "Innesco", "defense", [
    v("retropassaggio", "Retropassaggio"),
    v("ricezione_esterno", "Ricezione esterno"),
    v("passaggio_laterale", "Passaggio laterale"),
    v("portiere", "Portiere"),
  ]),
  g("orientamento", "Orientamento", "defense", [v("chiusura_centrale", "Chiusura centrale"), v("indirizzo_esterno", "Indirizzo sull'esterno")]),
  g("linea", "Linea difensiva", "defense", [v("a4", "A 4"), v("a5", "A 5")]),
  g("duello_d", "Duello", "defense", [v("vinto", "Vinto", "Perso"), v("perso", "Perso", "Vinto")]),
  g("seconda_d", "Seconda palla", "defense", [v("nostra", "Nostra", "Loro"), v("loro", "Loro", "Nostra")]),
  g("recupero", "Modalità di recupero", "attack", [
    v("intercetto", "Intercetto", "Passaggio intercettato"),
    v("contrasto", "Contrasto vinto", "Contrasto perso"),
    v("errore", "Errore avversario", "Nostro errore"),
  ], "Causa della perdita"),
  g("battuta", "Battuta", "attack", [
    v("corta", "Corta"), v("primo_palo", "Primo palo"), v("centro", "Centro"), v("secondo_palo", "Secondo palo"), v("limite", "Limite"),
  ]),
  g("traiettoria", "Traiettoria", "attack", [v("rientrare", "A rientrare"), v("uscire", "A uscire")]),
  g("marcatura", "Marcatura", "defense", [v("zona", "A zona"), v("uomo", "A uomo"), v("mista", "Mista")]),
  g("punizione_tipo", "Tipo", "attack", [v("diretta", "Diretta in porta"), v("cross", "Cross in area"), v("schema", "Schema"), v("rapida", "Ripresa rapida")]),
  g("rimessa_tipo", "Tipo", "attack", [v("lunga_area", "Lunga in area"), v("corta", "Corta"), v("rapida", "Ripresa rapida")]),
  g("rigore_esito", "Esito", "attack", [v("gol", "Gol", "Gol subito"), v("parato", "Parato"), v("fuori", "Fuori")]),
  // Events
  g("tiro_esito", "Esito", "attack", [v("in_porta", "In porta"), v("fuori", "Fuori"), v("respinto", "Respinto"), v("palo", "Palo")]),
  g("tiro_da", "Da", "attack", [v("dentro_area", "Dentro l'area"), v("fuori_area", "Fuori area")]),
  g("corpo", "Parte del corpo", "attack", [v("destro", "Destro"), v("sinistro", "Sinistro"), v("testa", "Testa")]),
  g("gol_origine", "Origine", "attack", [v("azione", "Azione"), v("palla_inattiva", "Palla inattiva"), v("transizione", "Transizione")]),
  g("ingresso_modo", "Modo", "attack", [v("passaggio", "Passaggio"), v("conduzione", "Conduzione"), v("cross", "Cross")]),
  g("cross_esito", "Esito", "attack", [v("riuscito", "Riuscito"), v("non_riuscito", "Non riuscito")]),
  g("cross_tipo", "Tipo", "attack", [v("dal_fondo", "Dal fondo"), v("trequarti", "Dalla trequarti"), v("basso", "Basso")]),
  g("linea_superata", "Linea", "attack", [v("prima", "Prima"), v("seconda", "Seconda"), v("ultima", "Ultima")]),
  g("linea_modo", "Modo", "attack", [v("passaggio", "Passaggio"), v("conduzione", "Conduzione")]),
  g("fallo_tipo", "Tipo", "attack", [v("tattico", "Tattico"), v("normale", "Normale")]),
  g("cartellino_colore", "Colore", "attack", [v("giallo", "Giallo"), v("rosso", "Rosso")]),
];

export const FLAGS: LabelValue[] = [v("chiave", "Momento chiave"), v("staff", "Per lo staff")];

const m = (
  id: string, moment: Moment, side: Side | null, key: string, name: string, nameOpp: string, groups: string[], shiftOpp = false,
  clip?: [number, number],
): MomentCode => ({
  kind: "moment", id, moment, side, key, shiftOpp, name, nameOpp, groups,
  ...(clip ? { oneTouch: true, lead: clip[0], lag: clip[1] } : {}),
});

// One-touch defaults: short, sudden moments; the phases stay continuous.
const TRANSITION: [number, number] = [2, 8];

/** A sub-phase of `parent`: no key of its own, chosen in the clip (docs/PULSANTIERA.md §3). */
const sub = (parent: string, c: MomentCode): MomentCode => ({ ...c, key: "", parent });

export const MOMENT_CODES: MomentCode[] = [
  // The four moments: the only phases with a key, and the only ones the AI proposes.
  m("fase_possesso", "possesso", "attack", "Q", "Fase di possesso", "Loro fase di possesso", ["esito", "zona_palla", "pressione_avv"]),
  m("fase_non_possesso", "possesso", "defense", "A", "Fase di non possesso", "Loro fase di non possesso", ["esito", "zona_palla"]),
  m("transizione_pos", "transizione", "attack", "Z", "Transizione positiva", "Loro transizione positiva", ["esito_tr", "recupero"], false, TRANSITION),
  m("transizione_neg", "transizione", "defense", "X", "Transizione negativa", "Loro transizione negativa", ["esito_tr", "recupero"], false, TRANSITION),
  // Sub-phases of FP (the analysed team on the ball, attack slot)
  sub("fase_possesso", m("rinvio", "possesso", "attack", "", "Rinvio del portiere", "Loro rinvio del portiere", ["esito", "rinvio_tipo", "rinvio_modo", "lato"])),
  sub("fase_possesso", m("costruzione_bassa", "possesso", "attack", "", "Costruzione bassa", "Loro costruzione bassa", ["esito", "pressione_avv"])),
  sub("fase_possesso", m("sviluppo", "possesso", "attack", "", "Sviluppo", "Loro sviluppo", ["esito", "pressione_avv"])),
  sub("fase_possesso", m("sviluppo_medio", "possesso", "attack", "", "Sviluppo medio", "Loro sviluppo medio", ["esito", "pressione_avv"])),
  sub("fase_possesso", m("sviluppo_alto", "possesso", "attack", "", "Sviluppo alto", "Loro sviluppo alto", ["esito", "struttura"])),
  sub("fase_possesso", m("gioco_diretto", "possesso", "attack", "", "Gioco diretto", "Loro gioco diretto", ["esito", "duello", "seconda_palla"])),
  // Sub-phases of FNP (the opponent on the ball, how we defend: defense slot)
  sub("fase_non_possesso", m("pressione_rinvio", "possesso", "defense", "", "Pressione sul rinvio", "Contro pressione sul rinvio", ["esito", "atteggiamento"])),
  sub("fase_non_possesso", m("pressing_alto", "possesso", "defense", "", "Pressing alto", "Contro pressing alto", ["esito", "innesco"])),
  sub("fase_non_possesso", m("blocco_medio", "possesso", "defense", "", "Blocco medio", "Contro blocco medio", ["esito", "orientamento"])),
  sub("fase_non_possesso", m("blocco_basso", "possesso", "defense", "", "Blocco basso", "Contro blocco basso", ["esito", "linea"])),
  sub("fase_non_possesso", m("difesa_palla_lunga", "possesso", "defense", "", "Difesa palla lunga", "Palla lunga contro la loro difesa", ["esito", "duello_d", "seconda_d"])),
  // Sub-phases of TP (we have just won the ball) and TN (we have just lost it)
  sub("transizione_pos", m("contropiede", "transizione", "attack", "", "Contropiede", "Contropiede subito", ["esito_tr", "recupero"], false, TRANSITION)),
  sub("transizione_pos", m("consolidamento", "transizione", "attack", "", "Consolidamento", "Loro consolidamento", ["esito_tr", "recupero"], false, TRANSITION)),
  sub("transizione_neg", m("riaggressione", "transizione", "defense", "", "Riaggressione", "Riaggressione subita", ["esito_tr", "recupero"], false, TRANSITION)),
  sub("transizione_neg", m("temporeggiamento", "transizione", "defense", "", "Temporeggiamento", "Loro temporeggiamento", ["esito_tr", "recupero"], false, TRANSITION)),
  sub("transizione_neg", m("ripiegamento", "transizione", "defense", "", "Ripiegamento", "Loro ripiegamento", ["esito_tr", "recupero"], false, TRANSITION)),
  // Set pieces: key = for us, ⇧ + key = against
  m("corner", "palla_inattiva", "attack", "Y", "Corner a favore", "Corner contro", ["esito_pi", "battuta", "traiettoria", "marcatura"], true, [2, 12]),
  m("punizione", "palla_inattiva", "attack", "U", "Punizione a favore", "Punizione contro", ["esito_pi", "punizione_tipo"], true, [3, 10]),
  m("rimessa_laterale", "palla_inattiva", "attack", "I", "Rimessa laterale a favore", "Rimessa laterale contro", ["esito_pi", "rimessa_tipo"], true, [1, 6]),
  m("rigore", "palla_inattiva", "attack", "O", "Rigore a favore", "Rigore contro", ["rigore_esito"], true, [3, 8]),
  m("calcio_inizio", "palla_inattiva", "attack", "P", "Calcio d'inizio a favore", "Calcio d'inizio contro", [], true, [1, 8]),
  m("gioco_fermo", "gioco_fermo", null, "H", "Gioco fermo", "Gioco fermo", []),
];

const e = (
  id: string, key: string, name: string, nameOpp: string, lead: number, lag: number, color: string, groups: string[],
): EventCode => ({ kind: "event", id, key, name, nameOpp, lead, lag, color, groups });

export const EVENT_CODES: EventCode[] = [
  e("tiro", "1", "Tiro", "Tiro subito", 8, 3, "#f5c542", ["tiro_esito", "tiro_da", "corpo"]),
  e("gol", "2", "Gol", "Gol subito", 15, 8, "#ffd84d", ["gol_origine"]),
  e("occasione", "3", "Grande occasione", "Grande occasione concessa", 10, 4, "#f0a35e", []),
  e("ingresso_area", "4", "Ingresso in area", "Ingresso in area subito", 5, 3, "#5fc7d9", ["ingresso_modo"]),
  e("cross", "5", "Cross", "Cross subito", 5, 3, "#78b7f0", ["cross_esito", "cross_tipo"]),
  e("linea_superata", "6", "Linea superata", "Linea superata subita", 4, 3, "#8ad17a", ["linea_superata", "linea_modo"]),
  e("cambio_gioco", "7", "Cambio gioco", "Cambio gioco avversario", 3, 3, "#9aa7ff", []),
  e("fallo", "8", "Fallo commesso", "Fallo subito", 4, 3, "#d98a8a", ["fallo_tipo"]),
  e("fuorigioco", "9", "Fuorigioco", "Fuorigioco avversario", 6, 2, "#c4a3e0", []),
  e("cartellino", "0", "Cartellino", "Cartellino avversario", 6, 3, "#e8d44d", ["cartellino_colore"]),
  { kind: "marker", id: "segnaposto", key: "M", name: "Segnaposto", nameOpp: "Segnaposto", lead: 3, lag: 3, color: "#d0d4da", groups: [] },
];

/** The four moments and their sub-phases, in the order of the code window. */
export const SUB_PHASES: Record<string, string[]> = {};
for (const c of MOMENT_CODES) if (c.parent) (SUB_PHASES[c.parent] ??= []).push(c.id);

/** The moment a phase belongs to: the phase itself for the four moments and for set pieces. */
const PARENT = new Map(MOMENT_CODES.filter((c) => c.parent).map((c) => [c.id, c.parent!]));
export const parentPhase = (id: string): string => PARENT.get(id) ?? id;

/** Moments with a button in the code window: a sub-phase only once the analyst gave it a key. */
export const inCodeWindow = (c: MomentCode): boolean => !c.disabled && (!c.parent || !!c.key);

/** Keys the code window must never use (player and app shortcuts). */
export const RESERVED_KEYS = new Set(["J", "K", "L"]);

export interface CodeOverride {
  oneTouch?: boolean;
  name?: string;
  nameOpp?: string;
  key?: string;
  lead?: number;
  lag?: number;
  color?: string;
  disabled?: boolean;
}

export interface CodebookSettings {
  codes?: Record<string, CodeOverride>;
  customEvents?: EventCode[];
}

export interface Codebook {
  moments: MomentCode[];
  events: EventCode[];
  byId: Map<string, Code>;
  groups: Map<string, LabelGroup>;
}

export function buildCodebook(settings: CodebookSettings = {}): Codebook {
  const over = settings.codes ?? {};
  const moments = MOMENT_CODES.map((c) => ({ ...c, ...pick(over[c.id], ["name", "nameOpp", "key", "disabled", "oneTouch", "lead", "lag"]) }));
  const custom = (settings.customEvents ?? []).map((c) => ({ ...c, kind: "event" as const, custom: true, groups: c.groups ?? [] }));
  const events = [...EVENT_CODES, ...custom].map((c) => ({ ...c, ...pick(over[c.id], ["name", "nameOpp", "key", "lead", "lag", "color", "disabled"]) }));
  const byId = new Map<string, Code>();
  for (const c of [...moments, ...events]) byId.set(c.id, c);
  return { moments, events, byId, groups: new Map(GROUPS.map((gr) => [gr.id, gr])) };
}

function pick<T extends object, K extends keyof T>(obj: T | undefined, keys: K[]): Partial<T> {
  const out: Partial<T> = {};
  if (!obj) return out;
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** Duplicate keys within the same key space (letters/digits), for the editor. */
export function keyConflicts(book: Codebook): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  for (const c of [...book.moments, ...book.events]) {
    if (c.disabled || !c.key) continue;
    const list = seen.get(c.key) ?? [];
    list.push(c.id);
    seen.set(c.key, list);
  }
  for (const [k, ids] of seen) if (ids.length < 2 && !RESERVED_KEYS.has(k)) seen.delete(k);
  return seen;
}
