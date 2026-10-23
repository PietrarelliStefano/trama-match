/**
 * Reading neutral events from the analysed team's point of view.
 * Nothing here changes data: switching team only changes names and rows.
 */
import type { TagEvent } from "../api/types";
import { MOMENTO_INFO, type Code, type Codebook, type LabelGroup, type Momento, type MomentCode, type Team } from "./codebook";

export const other = (team: Team): Team => (team === "home" ? "away" : "home");

export function momentoOf(ev: TagEvent, team: Team): Momento | null {
  switch (ev.moment) {
    case "possesso":
      return ev.owner === team ? "FP" : "FNP";
    case "transizione":
      return ev.owner === team ? "TP" : "TN";
    case "palla_inattiva":
      return "PI";
    case "gioco_fermo":
      return "GF";
    default:
      return null;
  }
}

export interface Reading {
  momento: Momento | null;
  /** The code this item is shown under, if known. */
  code: Code | null;
  /** True when the code is read with its own name (`name`), false with `nameOpp`. */
  own: boolean;
  name: string;
  color: string;
  rowKey: string;
}

/**
 * How an item reads for the analysed team. A moment is shown under the
 * analysed team's own slot (attack when on the ball, defense otherwise);
 * when that slot is empty, the other slot is shown from our side.
 */
export function readEvent(ev: TagEvent, team: Team, book: Codebook): Reading {
  if (ev.kind !== "moment") {
    const code = book.byId.get(ev.code) ?? null;
    const own = ev.kind === "marker" || ev.owner === team;
    const name = code ? (own ? code.name : code.nameOpp) : ev.code || "Evento";
    const color = code && code.kind !== "moment" ? code.color : "#9aa3ad";
    return { momento: null, code, own, name, color, rowKey: `ev:${ev.code}:${own ? "o" : "x"}` };
  }
  const momento = momentoOf(ev, team);
  const info = momento ? MOMENTO_INFO[momento] : MOMENTO_INFO.GF;
  let code: MomentCode | null = null;
  let own = true;
  if (ev.moment === "gioco_fermo") {
    code = (book.byId.get("gioco_fermo") as MomentCode) ?? null;
  } else if (ev.moment === "palla_inattiva") {
    code = (book.byId.get(ev.attack_phase) as MomentCode) ?? null;
    own = ev.owner === team;
  } else {
    const ourSlot = ev.owner === team ? ev.attack_phase : ev.defense_phase;
    const theirSlot = ev.owner === team ? ev.defense_phase : ev.attack_phase;
    if (ourSlot) {
      code = (book.byId.get(ourSlot) as MomentCode) ?? null;
      own = true;
    } else if (theirSlot) {
      code = (book.byId.get(theirSlot) as MomentCode) ?? null;
      own = false;
    }
  }
  const name = code ? (own ? code.name : code.nameOpp) : info.long;
  return {
    momento,
    code,
    own,
    name,
    color: info.color,
    rowKey: `mo:${momento}:${code?.id ?? "_"}:${own ? "o" : "x"}`,
  };
}

/** The team a descriptor group talks about (owner for attack groups, the other team for defense groups). */
export function groupTeam(group: LabelGroup, ev: TagEvent): Team | null {
  if (!ev.owner) return null;
  return group.side === "attack" ? ev.owner : other(ev.owner);
}

export function groupName(group: LabelGroup, ev: TagEvent, team: Team): string {
  return groupTeam(group, ev) === team || !group.nameOpp ? group.name : group.nameOpp;
}

export function valueName(group: LabelGroup, valueId: string, ev: TagEvent, team: Team): string {
  const value = group.values.find((x) => x.id === valueId);
  if (!value) return valueId;
  return groupTeam(group, ev) === team || !value.nameOpp ? value.name : value.nameOpp;
}

/**
 * Zones are stored relative to the owner: third 1 = own defensive third,
 * lane 1 = owner's left. On screen the analysed team always attacks to the
 * right, with its left wing at the top.
 */
export interface Cell {
  col: number; // 1..3 left to right on screen
  row: number; // 1..5 top to bottom on screen
}

export function zoneToCell(zone: string, owner: Team | "", team: Team): Cell | null {
  const match = /^([1-3])-([1-5])$/.exec(zone);
  if (!match) return null;
  const third = Number(match[1]);
  const lane = Number(match[2]);
  return owner && owner !== team ? { col: 4 - third, row: 6 - lane } : { col: third, row: lane };
}

export function cellToZone(cell: Cell, owner: Team | "", team: Team): string {
  return owner && owner !== team ? `${4 - cell.col}-${6 - cell.row}` : `${cell.col}-${cell.row}`;
}

export const THIRDS = ["Terzo difensivo", "Terzo centrale", "Terzo offensivo"];
export const LANES = ["Fascia sinistra", "Mezzo spazio sinistro", "Centro", "Mezzo spazio destro", "Fascia destra"];

/** Zone described for the analysed team ("Terzo offensivo · Centro"). */
export function zoneName(zone: string, owner: Team | "", team: Team): string {
  const cell = zoneToCell(zone, owner, team);
  return cell ? `${THIRDS[cell.col - 1]} · ${LANES[cell.row - 1]}` : "";
}
