/** Linking the report's matches to MatchMind projects, and loading their tags and AI analyses. */
import { api } from "../api/client";
import type { Project, ProjectSummary, ReportDoc, ReportMatch, TeamSide } from "../api/types";
import { guessLeague } from "../workspace/pages/RosterPanel";
import { prepareAnalysis } from "../ai/ai";
import type { ReportMatchInput } from "./aggregate";
import { sameTeam } from "./names";

/** Which side of a project is the team, if any. */
export function sideOf(project: Pick<ProjectSummary, "home_name" | "away_name">, team: string): TeamSide | null {
  if (sameTeam(project.home_name, team)) return "home";
  if (sameTeam(project.away_name, team)) return "away";
  return null;
}

const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/** The project of a match: same date (±1 day) and the team on one side, the opponent on the other. */
export function findProject(match: ReportMatch, team: string, projects: ProjectSummary[]): { id: string; side: TeamSide } | null {
  for (const p of projects) {
    const side = sideOf(p, team);
    if (!side || !p.match_date || dayDiff(p.match_date, match.date) > 1) continue;
    const other = side === "home" ? p.away_name : p.home_name;
    if (!match.opponent || sameTeam(other, match.opponent)) return { id: p.id, side };
  }
  return null;
}

/** Projects with the team, most recent first, as report matches (when the open sources are not used). */
export function matchesFromProjects(team: string, projects: ProjectSummary[], n = 5): ReportMatch[] {
  return projects
    .map((p) => ({ p, side: sideOf(p, team) }))
    .filter((x): x is { p: ProjectSummary; side: TeamSide } => !!x.side)
    .sort((a, b) => (b.p.match_date || b.p.created_at).localeCompare(a.p.match_date || a.p.created_at))
    .slice(0, n)
    .map(({ p, side }) => ({
      date: (p.match_date || p.created_at).slice(0, 10),
      opponent: side === "home" ? p.away_name : p.home_name,
      venue: side === "home" ? "casa" : "trasferta",
      goals_for: null,
      goals_against: null,
      result: "",
      project_id: p.id,
      side,
    }));
}

/** Tags and AI analyses of the linked projects. */
export async function loadInputs(matches: ReportMatch[]): Promise<ReportMatchInput[]> {
  const linked = matches.filter((m) => m.project_id && m.side);
  return Promise.all(
    linked.map(async (m) => {
      const [project, events] = await Promise.all([api.getProject(m.project_id!), api.listEvents(m.project_id!)]);
      const analyses: ReportMatchInput["analyses"] = [];
      for (const v of project.videos) {
        const info = await api.getAnalysis(project.id, v.id).catch(() => null);
        if (!info?.has_data) continue;
        const data = await api.analysisData(project.id, v.id).catch(() => null);
        // Same preparation as in Analisi: on a whole-match video the heat maps must not swap ends at half time.
        if (data) analyses.push({ videoId: v.id, data: prepareAnalysis(data, v.second_half), map: info.team_map });
      }
      return { events, side: m.side!, analyses };
    }),
  );
}

/** The day after an ISO date (ESPN's "before" is exclusive). */
export function dayAfter(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return "";
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** A new report on the analysed team of this match (home when none is set), its last 5 matches up to this one. */
export function newDoc(project: Pick<Project, "analysis_team" | "home_name" | "away_name" | "competition" | "match_date"> & { espn_league?: string }): Partial<ReportDoc> {
  const team = project.analysis_team === "away" ? project.away_name : project.home_name;
  return {
    name: `${team} · ultime 5`, team, league: "", season: 0, source_team: "", matches: [], warnings: [], sources: [],
    summary: null, summary_at: null, notes: "",
    espn_league: project.espn_league || guessLeague(project.competition || ""), until: project.match_date || "",
  };
}
