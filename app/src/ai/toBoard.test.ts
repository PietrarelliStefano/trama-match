import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AnalysisData, AnalysisObject, AnalysisSample } from "../api/types";
import { BOARD_LIMITS, boardFromAction, keyInstants, MAX_KEYS, MIN_KEYS, teamColors } from "./toBoard";

const vendor = (name: string) => JSON.parse(readFileSync(new URL(`../../../vendor/trama/${name}`, import.meta.url), "utf8"));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a JSON Schema node can hold anything
type Schema = Record<string, any>;
/** Enough JSON Schema for the generated board format: errors as paths, empty when valid. */
function check(schema: Schema, value: unknown, path = "$"): string[] {
  const errs: string[] = [];
  if (schema.anyOf || schema.oneOf) {
    const opts: Schema[] = schema.anyOf ?? schema.oneOf;
    return opts.some((o) => check(o, value, path).length === 0) ? [] : [`${path}: nessuna alternativa valida`];
  }
  if (schema.const !== undefined && value !== schema.const) errs.push(`${path}: atteso ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${path}: ${String(value)} non ammesso`);
  const type = schema.type;
  const typeOk =
    !type ||
    (type === "object" && typeof value === "object" && value !== null && !Array.isArray(value)) ||
    (type === "array" && Array.isArray(value)) ||
    (type === "string" && typeof value === "string") ||
    (type === "number" && typeof value === "number") ||
    (type === "integer" && Number.isInteger(value)) ||
    (type === "boolean" && typeof value === "boolean");
  if (!typeOk) return [...errs, `${path}: atteso ${type}`];
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${path}: troppo corto`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${path}: troppo lungo`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(`${path}: formato`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${path}: < ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${path}: > ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errs.push(`${path}: ≤ ${schema.exclusiveMinimum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${path}: pochi elementi`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${path}: troppi elementi`);
    if (schema.items) value.forEach((v, i) => errs.push(...check(schema.items, v, `${path}[${i}]`)));
  }
  if (type === "object") {
    const obj = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!(k in obj)) errs.push(`${path}.${k}: manca`);
    for (const [k, v] of Object.entries(obj)) {
      if (schema.properties?.[k]) errs.push(...check(schema.properties[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}.${k}: campo non ammesso`);
      else if (typeof schema.additionalProperties === "object") errs.push(...check(schema.additionalProperties, v, `${path}.${k}`));
    }
  }
  return errs;
}

/** An invented action: home (cluster 0) builds up to the right, the ball turns twice. */
function action(): AnalysisData {
  const samples: AnalysisSample[] = [];
  for (let i = 0; i <= 50; i++) {
    const t = 100 + i * 0.2;
    const objs: AnalysisObject[] = [];
    for (let k = 0; k < 6; k++) objs.push([k + 1, 0, 0, 0, 0, 0, 0, [20 + k * 6 + i * 0.3, 10 + k * 9]]);
    for (let k = 0; k < 6; k++) objs.push([k + 21, 0, 1, 0, 0, 0, 0, [60 + k * 5 + i * 0.1, 12 + k * 8]]);
    objs.push([40, 2, -3, 0, 0, 0, 0, [50, 34]]);
    const bx = i < 15 ? 20 + i : i < 30 ? 35 : 35 + (i - 30);
    const by = i < 15 ? 30 : i < 30 ? 30 + (i - 15) : 45;
    samples.push({ t, shot: "campo_largo", cut: false, q: 1, objs, ball: [0.5, 0.5, 0.9, [bx, by]] });
  }
  return { version: 3, fps: 5, pitch: [105, 68], teams: { colors_bgr: null }, samples };
}

const colors = {
  A: { primary: "#2f6fdb", secondary: "#1b3f86", text: "#ffffff" },
  B: { primary: "#e4572e", secondary: "#8a2c12", text: "#ffffff" },
};
const base = {
  map: { "0": "home" as const, "1": "away" as const, home_attacks: "right" as const },
  start: 100,
  end: 110,
  title: "Uscita dal basso · 12'",
  names: { A: "Noi", B: "Avversaria" },
  colors,
  id: "6f1c1b1e-0000-4000-8000-0000000000c1",
  now: "2026-11-22T10:00:00.000Z",
};

describe("da partita a lavagna", () => {
  it("sceglie da 3 a 8 istanti: inizio, svolte del pallone, fine", () => {
    const keys = keyInstants(action(), 100, 110);
    expect(keys[0]).toBe(100);
    expect(keys.at(-1)).toBe(110);
    expect(keys.length).toBeGreaterThanOrEqual(MIN_KEYS);
    expect(keys.length).toBeLessThanOrEqual(MAX_KEYS);
    expect(keys.some((t) => Math.abs(t - 103) < 0.3)).toBe(true);
  });

  it("dà un documento board/2 valido per lo schema della suite, con la nostra squadra in A verso destra", () => {
    const board = boardFromAction({ ...base, data: action(), team: "home", tags: ["Costruzione dal basso"] })!;
    expect(check(vendor("board-2.schema.json"), board)).toEqual([]);
    const limits = vendor("board-limits.json");
    expect(BOARD_LIMITS.maxEntities).toBe(limits.maxEntities);
    expect((board.entities as unknown[]).length).toBeLessThanOrEqual(limits.maxEntities);
    const ents = board.entities as { id: string; team?: string; kind: string }[];
    expect(ents.filter((e) => e.team === "A")).toHaveLength(6);
    expect(ents.filter((e) => e.team === "B")).toHaveLength(6);
    expect(ents.some((e) => e.kind === "ball")).toBe(true);
    // No referee, no names.
    expect(JSON.stringify(board)).not.toMatch(/t40|arbitr/);
    const first = (board.phases as { positions: Record<string, { x: number }> }[])[0]!.positions;
    expect(first.t1!.x).toBeLessThan(first.t21!.x);
  });

  it("se analizziamo la squadra che attacca a sinistra, il campo si gira: in A e verso destra", () => {
    const board = boardFromAction({ ...base, data: action(), team: "away" })!;
    const ents = board.entities as { id: string; team?: string }[];
    expect(ents.find((e) => e.id === "t21")?.team).toBe("A");
    const first = (board.phases as { positions: Record<string, { x: number }> }[])[0]!.positions;
    // Away was on the right attacking left: mirrored, it now stands on the left.
    expect(first.t21!.x).toBeLessThan(first.t1!.x);
  });

  it("senza abbastanza giocatori visti non fa nulla", () => {
    const empty: AnalysisData = { ...action(), samples: action().samples.map((s) => ({ ...s, objs: [] })) };
    expect(boardFromAction({ ...base, data: empty, team: "home" })).toBeNull();
  });

  it("colori della squadra: bordo più scuro e testo leggibile", () => {
    const inks = { light: "#eeeeee", dark: "#111111" };
    expect(teamColors("#f2c230", inks)).toEqual({ primary: "#f2c230", secondary: "#856b1a", text: "#111111" });
    expect(teamColors("#1b3f86", inks).text).toBe("#eeeeee");
    expect(teamColors("rosso", inks).primary).toBe("#111111");
  });
});
