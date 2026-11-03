import { api } from "../api/client";

interface Props {
  color: string;
  logo?: string;
  size?: number;
}

/** The team's logo when there is one (from ESPN), else its colour dot. */
export function TeamMark({ color, logo, size = 16 }: Props) {
  if (logo) return <img className="team-logo" src={api.logoUrl(logo)} alt="" width={size} height={size} />;
  return <i className="team-dot" style={{ background: color }} />;
}
