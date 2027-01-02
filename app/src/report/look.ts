/**
 * R3: the report follows the linked montage (the analyst's choice of 2/1/2027, PROGETTAZIONE.md §3.5quinquies). With a
 * montage linked in «Le clip del video», colour, background and crest of the report are those of the montage's
 * «Logo e colori», so a change made in the Montaggio shows in the report too. Without one, ESPN or the cover, as before.
 * Pure logic, tested.
 */
import type { ProjectSummary, ReportDoc } from "../api/types";
import type { StudioTheme } from "../editor/theme";
import { lookFrom } from "../editor/theme";
import type { ReportImages } from "./compose";

export interface MontageLook {
  /** The montage it comes from, named in the cover's panel. */
  name: string;
  accent: string;
  background: string;
  /** The montage's crest: a data URL of one's own, or a logo file of the match (ESPN); null = the team's name. */
  logo: string | null;
}

type TeamFields = Pick<ProjectSummary, "analysis_team" | "home_color" | "away_color"> & { home_logo?: string; away_logo?: string };

/** The look of a montage as its banner draws it (editor/theme.studioLook), with the crest by name rather than by URL. */
export function montageLook(name: string, theme: StudioTheme | undefined, project: TeamFields): MontageLook {
  const side = theme?.side ?? (project.analysis_team === "away" ? "away" : "home");
  const teamColor = side === "home" ? project.home_color : project.away_color;
  const teamLogo = side === "home" ? project.home_logo : project.away_logo;
  const accent = theme?.accent ?? (theme?.logo && theme.logoAccent ? theme.logoAccent : teamColor);
  const look = lookFrom(side, accent || "#e6ad46", theme?.background, null, !!theme?.accent);
  return { name, accent: look.accent, background: look.background, logo: theme?.noLogo ? null : theme?.logo ?? teamLogo ?? null };
}

/** The document as the report draws it: the montage's colour in place of the cover's. Never saved. */
export const withLook = (doc: ReportDoc, look: MontageLook | null | undefined): ReportDoc =>
  look ? { ...doc, cover: { season: "", coach: "", ...doc.cover, color: look.accent } } : doc;

/**
 * The montage's crest in the report's pictures: on the cover and in the header, on the team's side of the next match.
 * `logo` is the crest as a data URL (null: the team's name, no crest).
 */
export function withLogo(images: ReportImages, doc: Pick<ReportDoc, "next">, logo: string | null): ReportImages {
  const out: ReportImages = { ...images, logo: logo ?? undefined };
  if (doc.next) {
    if (doc.next.team_is_home) out.home_logo = logo ?? undefined;
    else out.away_logo = logo ?? undefined;
  }
  return out;
}
