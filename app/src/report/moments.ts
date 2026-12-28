/** Key moments of the report (F10b): edits of the list, pure. */
import type { ReportMoment } from "../api/types";

export const patchMoment = (moments: ReportMoment[], id: string, patch: Partial<Pick<ReportMoment, "title" | "observation" | "implication">>): ReportMoment[] =>
  moments.map((m) => (m.id === id ? { ...m, ...patch } : m));

/** One place up (-1) or down (+1); at the ends nothing changes. */
export function moveMoment(moments: ReportMoment[], id: string, step: -1 | 1): ReportMoment[] {
  const i = moments.findIndex((m) => m.id === id);
  const j = i + step;
  if (i < 0 || j < 0 || j >= moments.length) return moments;
  const out = [...moments];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}
