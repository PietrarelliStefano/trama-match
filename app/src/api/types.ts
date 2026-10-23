export type Part = "1T" | "2T" | "1TS" | "2TS" | "RIG" | "ALTRO";

export const PART_LABELS: Record<Part, string> = {
  "1T": "1° tempo",
  "2T": "2° tempo",
  "1TS": "1° supplementare",
  "2TS": "2° supplementare",
  RIG: "Rigori",
  ALTRO: "Altro",
};

export type ProxyStatus = "none" | "pending" | "running" | "done" | "error";

export interface Video {
  id: string;
  path: string;
  file_name: string;
  part: Part;
  position: number;
  duration: number;
  fps: number;
  width: number;
  height: number;
  video_codec: string;
  audio_codec: string;
  container: string;
  size_bytes: number;
  playable: boolean;
  proxy_status: ProxyStatus;
  proxy_progress: number;
  proxy_error: string;
  kickoff_offset: number | null;
  missing: boolean;
  ready: boolean;
  created_at: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  competition: string;
  match_date: string;
  venue: string;
  home_name: string;
  away_name: string;
  home_color: string;
  away_color: string;
  created_at: string;
  updated_at: string;
  analysis_team: "" | "home" | "away";
  video_count: number;
  duration: number;
}

export interface Project extends ProjectSummary {
  videos: Video[];
}

export type ProjectInput = Pick<
  ProjectSummary,
  "home_name" | "away_name" | "competition" | "match_date" | "venue" | "home_color" | "away_color"
> & { name?: string };

export interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
}

export interface FsListing {
  path: string;
  parent: string | null;
  entries: FsEntry[];
  shortcuts: { label: string; path: string }[];
}

export interface Health {
  ok: boolean;
  version: string;
  ffmpeg: boolean;
  home: string;
}

export type TeamSide = "home" | "away";

export interface Player {
  id: string;
  team: TeamSide;
  number: number | null;
  name: string;
  role: string;
  starter: boolean;
  position: number;
}

export type LabelMap = Record<string, string | string[]>;

/** A tagged item in neutral form: `owner` is the team doing the action. */
export interface TagEvent {
  id: string;
  video_id: string;
  kind: "moment" | "event" | "marker";
  moment: "" | "possesso" | "transizione" | "palla_inattiva" | "gioco_fermo";
  owner: "" | TeamSide;
  attack_phase: string;
  defense_phase: string;
  code: string;
  at: number | null;
  start: number;
  end: number;
  labels: LabelMap;
  players: string[];
  note: string;
  origin: "manual" | "ai";
  status: "confirmed" | "proposed" | "rejected";
}

export interface EventOps {
  upsert: TagEvent[];
  delete: string[];
}

export interface Sequence {
  id: string;
  name: string;
  doc: unknown;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface ExportJob {
  id: string;
  name: string;
  mode: "sequence" | "clips";
  status: "pending" | "running" | "done" | "error";
  progress: number;
  folder: string;
  outputs: string[];
  error: string;
  created_at: string;
  finished_at: string | null;
}
