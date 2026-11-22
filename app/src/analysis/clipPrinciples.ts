/**
 * Principles of the suite's game model on a single clip (mind/docs/MATCH_TRAIN_COLLEGAMENTO.md R2): search by name
 * and phase, add and remove ids (at most 6), the outcome. Pure and tested; the Inspector only shows it.
 */
import type { ClipOutcome, TagEvent } from "../api/types";
import { clipPrinciples } from "./tramaSummary";

export interface ModelPrinciple {
  id: string;
  parent_id: string | null;
  phase: string;
  name: string;
  sort: number;
}

export const MAX_CLIP_PRINCIPLES = 6;

/** The phases of the suite's model (`match-model/1`), in Italian, as Trama Train names them. */
export const PHASE_NAMES: Record<string, string> = {
  possession: "Possesso",
  non_possession: "Non possesso",
  transition_pos: "Transizione positiva",
  transition_neg: "Transizione negativa",
  set_pieces: "Palle inattive",
};

const fold = (s: string) => s.toLocaleLowerCase("it").normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Name shown for a principle: a sub-principle carries its parent («Riaggressione › Pressione sul portatore»). */
export function principleLabel(p: ModelPrinciple, model: readonly ModelPrinciple[]): string {
  const parent = p.parent_id ? model.find((x) => x.id === p.parent_id) : undefined;
  return parent ? `${parent.name} › ${p.name}` : p.name;
}

/** Principles matching the query (name, parent or phase), the ones already on the clip left out, best first. */
export function searchPrinciples(model: readonly ModelPrinciple[], query: string, exclude: readonly string[] = [], limit = 8): ModelPrinciple[] {
  const q = fold(query.trim());
  const scored = model
    .filter((p) => !exclude.includes(p.id))
    .map((p) => {
      const label = fold(principleLabel(p, model));
      const name = fold(p.name);
      const phase = fold(PHASE_NAMES[p.phase] ?? p.phase);
      const score = !q ? 1 : name.startsWith(q) ? 4 : name.includes(q) ? 3 : label.includes(q) ? 2 : phase.includes(q) ? 1 : 0;
      return { p, score };
    })
    .filter((x) => x.score > 0);
  return scored
    .sort((a, b) => b.score - a.score || a.p.sort - b.p.sort || a.p.name.localeCompare(b.p.name, "it"))
    .slice(0, limit)
    .map((x) => x.p);
}

/** The clip with one more principle (no duplicates, at most 6) or one less. */
export function withPrinciple(ev: TagEvent, id: string): TagEvent {
  const now = clipPrinciples(ev);
  if (now.includes(id) || now.length >= MAX_CLIP_PRINCIPLES) return ev;
  return { ...ev, principles: [...now, id] };
}

export function withoutPrinciple(ev: TagEvent, id: string): TagEvent {
  return { ...ev, principles: clipPrinciples(ev).filter((x) => x !== id) };
}

/** Pressing the outcome already set clears it (back to the tag mapping's). */
export function withOutcome(ev: TagEvent, outcome: ClipOutcome): TagEvent {
  return { ...ev, outcome: ev.outcome === outcome ? "" : outcome };
}
