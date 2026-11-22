/**
 * «Ultime gare della squadra» for the order of importance: which other Trama Match projects have the analysed team
 * (linked by name like the report does: report/inputs.ts), and what the queue says about them.
 * Page side only: report/inputs.ts brings the interface with it, the worker must not import this file.
 */
import type { Project, ProjectSummary, TeamSide } from "../api/types";
import { matchesFromProjects } from "../report/inputs";

export interface TeamMatch {
  projectId: string;
  side: TeamSide;
  /** «Team B (12/10)»: the opponent and the day. */
  label: string;
  /** Changes when the project does: what was read of it is kept until then. */
  stamp: string;
}

/** Other matches read with this one: with it, «le ultime 5» (the setting `otherMatches` of the weights, same default). */
export const OTHER_MATCHES = 4;

const day = (p: Pick<ProjectSummary, "match_date" | "created_at">) => (p.match_date || p.created_at || "").slice(0, 10);

/** The team's other projects, most recent first, up to this match's day (when it has one). */
export function otherTeamMatches(
  project: Pick<Project, "id" | "home_name" | "away_name" | "match_date">, team: TeamSide, projects: ProjectSummary[], n = OTHER_MATCHES,
): TeamMatch[] {
  const name = team === "home" ? project.home_name : project.away_name;
  const until = (project.match_date || "").slice(0, 10);
  const pool = projects.filter((p) => p.id !== project.id && (!until || day(p) <= until));
  const byId = new Map(pool.map((p) => [p.id, p]));
  return matchesFromProjects(name, pool, n).map((m) => {
    const d = m.date ? `${m.date.slice(8, 10)}/${m.date.slice(5, 7)}` : "";
    return { projectId: m.project_id!, side: m.side!, label: `${m.opponent}${d ? ` (${d})` : ""}`, stamp: byId.get(m.project_id!)?.updated_at ?? "" };
  });
}

export type OthersState =
  | { status: "off" }
  | { status: "loading"; done: number; total: number }
  /** `used` matches gave clips, out of `found` projects with the team. */
  | { status: "ready"; used: number; found: number; labels: string[] }
  | { status: "error" };

/** What the queue shows under the switch. */
export function othersMessage(state: OthersState, teamName: string): string {
  if (state.status === "off") return "";
  if (state.status === "loading") return state.total ? `Leggo le altre gare (${Math.min(state.total, state.done + 1)} di ${state.total})…` : "Cerco le altre gare…";
  if (state.status === "error") return "Non sono riuscito a leggere le altre gare: l'ordine usa solo questa.";
  if (!state.found) return `Nessun'altra gara di ${teamName} in Trama Match: l'ordine usa solo questa.`;
  if (!state.used) {
    return `${state.found === 1 ? "L'altra gara" : `Le altre ${state.found} gare`} di ${teamName} non ${state.found === 1 ? "ha" : "hanno"} tag importati con la pre-analisi: l'ordine usa solo questa.`;
  }
  const skipped = state.found - state.used;
  return `Costanti su ${state.used + 1} gare: questa e ${state.labels.join(", ")}.${skipped ? ` ${skipped === 1 ? "Un'altra è" : `Altre ${skipped} sono`} senza tag importati o pre-analisi.` : ""}`;
}
