import { useState } from "react";
import { api } from "../api/client";
import type { ProjectSummary } from "../api/types";
import { TeamMark } from "../components/TeamMark";

/** A team colour softened towards the card, so a bright kit does not shout on the dark theme. */
const muted = (color: string) => `color-mix(in srgb, ${color} 72%, var(--panel))`;

type Props = Pick<ProjectSummary, "id" | "poster" | "home_color" | "away_color" | "home_logo" | "away_logo">;

/** The picture at the top of a match card (F9): a frame of the first video, made by the engine
 *  (`poster.py`). Without one (no video, not made yet, failed to load) the two team colours split on the
 *  diagonal, with the logos in the middle when there are any. Decorative: the card's text already says which match it is. */
export function MatchPoster({ id, poster, home_color, away_color, home_logo, away_logo }: Props) {
  // The stamp that failed to load: a new picture (new stamp) is tried again.
  const [failed, setFailed] = useState<number | null>(null);
  const shown = poster != null && poster !== failed;
  const logos = home_logo || away_logo;
  return (
    <div
      className={`match-poster${shown ? " has-picture" : ""}`}
      style={shown ? undefined : { background: `linear-gradient(135deg, ${muted(home_color)} 50%, ${muted(away_color)} 50%)` }}
      aria-hidden="true"
    >
      {shown && <img src={api.posterUrl(id, poster)} alt="" loading="lazy" decoding="async" onError={() => setFailed(poster)} />}
      {logos && (
        <span className="match-poster-marks">
          <TeamMark color={home_color} logo={home_logo} size={shown ? 28 : 44} />
          <TeamMark color={away_color} logo={away_logo} size={shown ? 28 : 44} />
        </span>
      )}
    </div>
  );
}
