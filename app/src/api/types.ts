export type Part = "1T" | "2T" | "1TS" | "2TS" | "RIG" | "ALTRO";

export const PART_LABELS: Record<Part, string> = {
  "1T": "1° tempo",
  "2T": "2° tempo",
  "1TS": "1° supplementare",
  "2TS": "2° supplementare",
  RIG: "Rigori",
  ALTRO: "Partita intera",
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
  /** Whole match in one video ("Altro"): where the second half kicks off. */
  second_half: number | null;
  missing: boolean;
  ready: boolean;
  created_at: string;
}

/** What has been done on a match so far (only in the list of matches). */
export interface ProjectWork {
  /** Confirmed tags, and proposals (AI or imported) still waiting for a decision. */
  tags: number;
  proposals: number;
  /** Montages, finished exports, and reports that use this match. */
  sequences: number;
  exports: number;
  reports: number;
  /** Pre-analysis over the match videos: `partial` = some videos done, `analysis_progress` = 0…1 overall. */
  analysis: "none" | "running" | "partial" | "done" | "error";
  analysis_progress: number;
  analysed: number;
  videos: number;
  /** Match videos with the kickoff set, and players in the rosters (absent from an older engine). */
  kickoffs?: number;
  players?: number;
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
  /** ESPN: the match the rosters came from, and the team logos (file names served by /api/logos). */
  espn_league?: string;
  espn_event?: string;
  home_logo?: string;
  away_logo?: string;
  /** Formation of each side as ESPN gives it ("4-2-3-1"); "" = not known. */
  home_formation?: string;
  away_formation?: string;
  /** FotMob match id ("none" = looked for and not found; "" = not looked for yet). */
  fotmob_event?: string;
  /** JSON: what each source says, { home: { espn: "4-2-3-1", fotmob: "4-3-3" }, away: … }. */
  formation_sources?: string;
  /** Rules of the AI's proposals for this match: a profile id ("" = the installation's default) and, as JSON text,
   * the values changed for this match only ("" = none). Read them with ai/ruleProfiles.effectiveRules. */
  rules_profile?: string;
  rules_overrides?: string;
  video_count: number;
  duration: number;
  /** The card's picture (F9): changes when the file changes, null without one. Goes in `api.posterUrl`. */
  poster?: number | null;
  work?: ProjectWork;
}

/** «Importa una gara…» (F8): the new match, how many reports came with it, how many videos are still to find. */
export interface MatchImport {
  project: Project;
  reports: number;
  missing_videos: number;
}

/** «Esporta la gara…» (F8): the file written. */
export interface MatchFile {
  path: string;
  name: string;
  size: number;
}

export interface Project extends ProjectSummary {
  videos: Video[];
  /** Videos that are not part of the match: only the montage uses them. */
  clips?: Video[];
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

/** The night queue of several matches (F7, engine `night_queue.py`). */
export type QueueKind = "analysis" | "proxy" | "export";

export interface QueueItem {
  id: string;
  project_id: string;
  kind: QueueKind;
  /** Video id (analysis, proxy) or export id. */
  target: string;
  status: "waiting" | "running" | "done" | "error" | "skipped";
  added_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string;
  note: string;
  project_name: string;
  /** The video's file name or the export's name. */
  label: string;
  progress: number | null;
  seconds: number | null;
}

export interface QueueSummary {
  done: number;
  error: number;
  skipped: number;
  waiting: number;
  started_at: string | null;
  finished_at: string | null;
  seconds: number | null;
  /** Why the run stopped early (the analyst, the disk): empty when it went to the end. */
  stopped: string;
}

/** «Più gare…» (F7b): a match with pre-analyses still to do. */
export interface QueueCandidate {
  project_id: string;
  name: string;
  /** Videos whose pre-analysis is not done nor queued. */
  videos: number;
  seconds: number;
  /** Of those, how many have no file (and no working copy): the queue will skip them. */
  missing: number;
}

export interface QueueState {
  items: QueueItem[];
  run: { state: "idle" | "running" | "stopping"; started_at: string | null; finished_at: string | null; seen: boolean; stopped: string };
  summary: QueueSummary;
  keepawake: boolean;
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
  /** Minutes played and the minutes of substitution (from ESPN, when imported). */
  minutes?: number | null;
  sub_in?: number | null;
  sub_out?: number | null;
  /** ESPN position of the player ("CD-L", "CM", "AM", "CF-R"…); "" = from the role only. */
  pos?: string;
  /** Place on the pitch from FotMob: x from the own goal, y from the team's left (0–1). */
  slot_x?: number | null;
  slot_y?: number | null;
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
  /** manual: tagged by the analyst; ai: proposed by Trama Match; import: from an outside data provider. */
  origin: "manual" | "ai" | "import";
  status: "confirmed" | "proposed" | "rejected";
  /** AI proposals: reliability 0..1 and the reason, in words. */
  ai_score?: number | null;
  ai_reason?: string;
  /** What the AI proposed in the first place (kept when the analyst edits it), for the quality figures. */
  ai_original?: AiOriginal | null;
  /** Principles of the Trama suite's game model (ids, at most 6) on this clip: they win over the tag mapping. */
  principles?: string[];
  /** Outcome of this clip for its principles ("" = the one of the tag mapping, else neutral). */
  outcome?: "" | ClipOutcome;
}

export type ClipOutcome = "positive" | "negative" | "neutral";

export type AiOriginal = Pick<TagEvent, "kind" | "moment" | "owner" | "attack_phase" | "defense_phase" | "code" | "start" | "end">;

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
  /** "still": a freeze frame saved as a picture (F10a). */
  mode: "sequence" | "clips" | "still";
  /** `queued`: prepared with «Metti in coda», waiting for the night queue (F7). */
  status: "queued" | "pending" | "running" | "done" | "error" | "cancelled";
  progress: number;
  /** The step a running export is at, as the engine says it («Clip 3 di 8», «Unisco»); empty otherwise. */
  step?: string;
  folder: string;
  outputs: string[];
  error: string;
  created_at: string;
  finished_at: string | null;
}

/** An export with its match (`GET /api/exports`, A1). */
export interface MatchExportJob extends ExportJob {
  project_id: string;
  project_name: string;
}

export interface AiStatus {
  installed: boolean;
  folder: string;
  sources?: Record<string, string>;
}

export interface AnalysisStats {
  samples: number;
  fps: number;
  analysable: number;
  calibrated: number;
  with_ball: number;
  positions: number;
  detections: number;
  tracks: number;
  /** Ball candidates discarded as spare balls or off the pitch. */
  spare_balls?: number;
  shots: Record<string, number>;
  elapsed: number;
  // Diagnostics of the pre-analysis (engine pipeline.diagnostics), absent on older analyses.
  cuts?: number;
  cuts_per_min?: number;
  persons_per_sample?: { median: number; mean: number; under_16: number };
  /** How the calibrated samples got their homography. */
  calibration?: Partial<Record<"lines" | "keypoints" | "propagated" | "backfilled" | "replaced", number>>;
  keypoints_only_share?: number;
  align?: { p10: number; median: number };
  /** Times the ball is lost for up to 0.4 / 1 / 2 / 5 s and longer, and `lost`: not seen again before the shot ends. */
  ball_gaps?: Record<string, number>;
  ball_estimated?: number;
  ball_between_samples?: number;
  confidence?: { p10: number; median: number; "under_0.5": number };
  track_median_s?: number;
  smoothed?: { positions: number; tracks: number; median_shift_m: number };
  calibration_checked?: { judged: number; replaced: number };
  /** Broken tracks joined (engine vision/relink.py): absent on analyses made before it. */
  relinked?: { version: number; joined: number; tracks_before?: number };
  /** Options of the pre-analysis that differed from the defaults (engine vision/options.py). */
  options?: Record<string, unknown>;
}

export interface AnalysisInfo {
  video_id: string;
  status: "pending" | "running" | "done" | "error";
  progress: number;
  error: string;
  stats: Partial<AnalysisStats>;
  /** Shirt colour cluster ("0" / "1") → team. */
  team_map: Partial<Record<"0" | "1", TeamSide>> & { home_attacks?: "left" | "right" };
  has_data: boolean;
  created_at: string;
  finished_at: string | null;
}

/**
 * [track id, kind (0 player, 1 goalkeeper, 2 referee), team (0/1, -1 unknown, -3 referee), x1, y1, x2, y2, pitch position,
 * detector confidence?, raw pitch position?]. The last two are optional (analyses from November 2026 on): the
 * position at [7] is then the one smoothed along the track (engine vision/smooth.py) and [9] the one measured on the frame.
 */
export type AnalysisObject = [
  number, number, number, number, number, number, number, [number, number] | null,
  (number | null)?, ([number, number] | null)?,
];

export interface AnalysisSample {
  t: number;
  shot: "campo_largo" | "campo_medio" | "primo_piano" | "altro" | "replay";
  cut: boolean;
  q: number;
  H?: number[];
  objs: AnalysisObject[];
  /** [x, y (0..1), confidence, pitch position] */
  ball: [number, number, number, [number, number] | null] | null;
  /** Where the calibration comes from: "l" lines, "k" keypoints only, "p" carried by the camera, "b" walked back, "r" replaced. */
  cs?: "l" | "k" | "p" | "b" | "r";
  /** Share of the pitch lines in view matched by the calibration (0..1). */
  al?: number;
  /** Estimated pitch position of the ball where it is not seen (a short gap between two sightings): never in `ball`. */
  ball_est?: [number, number];
  /** Balls seen between this sample and the next: [seconds after t, x, y (0..1), confidence, pitch position]. */
  ball_mid?: [number, number, number, number, [number, number] | null][];
}

export interface AnalysisData {
  version: number;
  fps: number;
  pitch: [number, number];
  teams: { colors_bgr: [number, number, number][] | null };
  samples: AnalysisSample[];
}

// ---------------------------------------------------------------------------
// Opponent report (phase 5)

export interface OpenStats {
  tiri: number | null;
  tiri_in_porta: number | null;
  corner: number | null;
  falli: number | null;
  gialli: number | null;
  rossi: number | null;
}

/** A recent match of the opponent, from the open sources and/or a Trama Match project. */
export interface ReportMatch {
  date: string;
  opponent: string;
  venue: "casa" | "trasferta" | "";
  goals_for: number | null;
  goals_against: number | null;
  result: "V" | "N" | "P" | "";
  for?: OpenStats;
  against?: OpenStats;
  xg?: number | null;
  xga?: number | null;
  ppda?: number | null;
  /** ESPN box score of the team and of its opponent (possesso, passaggi, contrasti…). */
  box_for?: EspnBox;
  box_against?: EspnBox;
  formation?: string;
  scorers?: string[];
  /** ESPN match sheet of the team (line-ups with positions, substitutions, goals), for the formations page. */
  sheet?: MatchSheet | null;
  /** The sheet as the source gave it, kept while `sheet` is the analyst's («Annulla le modifiche»). */
  sheet_auto?: MatchSheet | null;
  /** The team's n-th match of the league season; home and away names; stadium. */
  matchday?: number | null;
  home?: string;
  away?: string;
  venue_name?: string;
  event_id?: string;
  /** Trama Match project of this match (its tags and AI analysis feed the report). */
  project_id?: string | null;
  /** Which side of that project is the opponent. */
  side?: TeamSide | null;
}

/** ESPN box-score figures of one team in one match (names as the engine's espn.BOX). */
export type EspnBox = Partial<Record<
  | "possesso" | "tiri" | "tiri_in_porta" | "corner" | "falli" | "fuorigioco" | "parate" | "passaggi" | "passaggi_riusciti"
  | "cross" | "cross_riusciti" | "lanci" | "lanci_riusciti" | "contrasti" | "contrasti_vinti" | "intercetti" | "respinte"
  | "gialli" | "rossi",
  number
>>;

/** A player of the squad over the report's matches (ESPN). */
export interface SquadPlayer {
  name: string;
  number: number | null;
  role: string;
  starts: number;
  apps: number;
  minutes: number;
  goals: number;
}

export interface TeamForm {
  team: string;
  team_id: string;
  league: string;
  league_name: string;
  /** File name under /api/logos ("" = none). */
  logo: string;
  matches: ReportMatch[];
  players: SquadPlayer[];
  formations: string[];
  formation: string;
  warnings: string[];
  sources: string[];
}

export interface ReportSummary {
  sintesi: string;
  fase_possesso: string;
  fase_non_possesso: string;
  transizioni: string;
  palle_inattive: string;
  punti_forza: string[];
  punti_deboli: string[];
  indicazioni: string[];
  _model?: string;
  _usage?: { input_tokens: number; output_tokens: number };
}

export interface ReportDoc {
  id: string;
  name: string;
  /** The team the report is about (the analyst's own or an opponent), as the analyst calls it. */
  team: string;
  /** ESPN competition the matches come from ("" = not used). */
  espn_league?: string;
  /** Last match day included (YYYY-MM-DD; "" = up to today). */
  until?: string;
  /** Logo file under /api/logos. */
  logo?: string;
  /** Most used formation and the one of each match. */
  formation?: string;
  formations?: string[];
  players?: SquadPlayer[];
  league: string;
  season: number;
  /** Name on football-data.co.uk ("" = open data not used). */
  source_team: string;
  matches: ReportMatch[];
  warnings: string[];
  sources: string[];
  summary: ReportSummary | null;
  summary_at: string | null;
  notes: string;
  created_at?: string;
  updated_at?: string;
  /** Team report on the analyst's model (version 2): the parts the analyst edits. Old documents are normalised. */
  version?: number;
  squad?: SquadRow[];
  squad_info?: { coach: string; color: string; season_matches: number; sources: string[]; warnings: string[] } | null;
  next?: NextMatch | null;
  cover?: { season: string; coach: string; color: string };
  overview?: { formation: string; slots: OverviewSlot[] | null; injured: string; suspended: string; doubts: string };
  /** Comment under each block of «Analisi dati», «Palle inattive»… (ids: compose.COMMENT_BLOCKS). */
  comments?: Record<string, string>;
  /** Set-piece tables and texts as edited; null = computed from the data. */
  set_pieces?: SetPieceDoc | null;
  /** R1 «Solo dati sicuri»: on unless false; off, the blocks estimated from the video come back, labelled. */
  safe_only?: boolean;
  /** Sections included in the PDF. */
  sections?: Record<ReportSection, boolean>;
  /**
   * Key moments chosen in the Montaggio (F10b), at most 12, in the order of the PDF. They come in only through
   * `POST /api/reports/{id}/moments` and go out through `DELETE …/moments/{id}`: a save changes texts and order only.
   */
  moments?: ReportMoment[];
  /** R2: the montages whose clips the report explains, at most 6 (reports.MAX_CLIP_LINKS). */
  clip_links?: ReportClipLink[];
  /**
   * R2: the analyst's explanation of each clip, by «<montage id>:<item id>» (the first item of its number). Changed only
   * through `PUT …/clip-notes` and `DELETE …/clips/{key}` (the Montaggio writes them too): a save never changes them.
   */
  clip_notes?: Record<string, ReportClipNote>;
  /** R2: the picture of each clip (a frame of the video with its graphics), by the same key; only the engine sets them. */
  clip_images?: Record<string, string>;
}

export interface ReportClipLink {
  project_id: string;
  sequence_id: string;
}

export interface ReportClipNote {
  /** What happens and why (the long text, only in the report). */
  explanation: string;
  /** What it means for the next match. */
  lesson: string;
}

export type ReportSection = "rosa" | "overview" | "numeri" | "dati" | "formazioni" | "inattive" | "clip" | "momenti";

/** A freeze frame of a montage in the report: the picture, the top-down view at the same instant and what it says. */
export interface ReportMoment {
  id: string;
  project_id: string;
  video_id: string;
  /** Time in the video. */
  t: number;
  /** «Casa – Ospiti 1–2», the match's header row in the section. */
  match: string;
  /** Date of the match, YYYY-MM-DD. */
  date: string;
  /** Minute of the match («30'», «45+2'»), empty if the video has no kickoff mark. */
  minute: string;
  /** Score at that instant, from the ESPN goals; null without the match's events. */
  score: string | null;
  title: string;
  observation: string;
  implication: string;
  /** File names in the report's folder (`GET /api/reports/{id}/files/{name}`). */
  still: string;
  field: string | null;
}

/** A player of the squad table (section 1): ESPN bio and season, FotMob foot; every cell editable. */
export interface SquadRow {
  name: string;
  number: number | null;
  /** ESPN roster position (G, D, M, F) and the role in words ("Difensore centrale"). */
  position: string;
  role: string;
  birth: string | null;
  age: number | null;
  /** Country code (ESPN, "ITA") and name. */
  country: string;
  nationality: string;
  height: number | null;
  foot: string;
  apps: number;
  starts: number;
  minutes: number;
  goals: number;
  assists: number;
  shots: number;
  on_target: number;
  fouls_won: number;
  yellow: number;
  red: number;
  injured: string;
  /** Fields the analyst changed: kept when the squad is loaded again. */
  edited?: string[];
  /** Left out of the PDF. */
  hidden?: boolean;
}

export interface NextMatch {
  event_id?: string;
  date: string;
  time: string;
  home: string;
  away: string;
  home_logo?: string;
  away_logo?: string;
  home_color?: string;
  away_color?: string;
  team_is_home: boolean;
  stadium: string;
  city: string;
  matchday: number | null;
  competition: string;
}

export interface TeamSquad {
  team: string;
  team_id: string;
  league: string;
  league_name: string;
  color: string;
  logo: string;
  coach: string;
  next: NextMatch | null;
  season_matches: number;
  players: SquadRow[];
  warnings: string[];
  sources: string[];
}

/** A place of the probable formation (section 2), x across (0 = left) and y along (0 = own goal) the pitch. */
export interface OverviewSlot {
  x: number;
  y: number;
  starter: string;
  /** "14 Shomurodov 190 Dx", one per line. */
  alternatives: string;
}

export interface SetPieceTable {
  kind: "table";
  id: string;
  title: string;
  columns: string[];
  rows: { label: string; cells: string[] }[];
}

export interface SetPieceText {
  kind: "text";
  id: string;
  title: string;
  text: string;
}

export type SetPieceItem = SetPieceTable | SetPieceText;

export interface SetPieceDoc {
  for: SetPieceItem[];
  against: SetPieceItem[];
}

export interface SheetPlayer {
  name: string;
  number: number | null;
  role: string;
  pos: string;
  starter: boolean;
  sub_in: number | null;
  sub_out: number | null;
  minutes?: number;
  /** Place on the pitch, when a source gave it (as Player.slot_x / slot_y). */
  slot_x?: number | null;
  slot_y?: number | null;
}

export interface MatchSheet {
  home: string;
  away: string;
  side: TeamSide;
  formation: string;
  opp_formation: string;
  players: SheetPlayer[];
  opponents: SheetPlayer[];
  subs: { minute: string; period: number; side: "" | TeamSide; in: string; out: string; seconds: number | null }[];
  /** `how`: «rigore», «autogol», «testa», «punizione» or "" (ESPN play type; missing in sheets read before R1). */
  goals: { minute: string; player: string; side: "" | TeamSide; own: boolean; penalty: boolean; how?: string }[];
  /** Where it comes from: ESPN when not said, the project's roster («rosa») or written by the analyst («mano»). */
  source?: "rosa" | "mano";
  /** Changed by the analyst: loading from ESPN again leaves it as it is. */
  edited?: boolean;
}

export interface ReportListItem {
  id: string;
  name: string;
  team: string;
  updated_at: string;
  created_at?: string;
  /** The match the report prepares, when known. */
  next?: { home: string; away: string; date: string; matchday: number | null } | null;
  matches?: number;
}

/** Where a block with a `ref` was drawn in the PDF: page from 1, rectangle as fractions of the page. */
export interface ReportMark { ref: string; page: number; x: number; y: number; w: number; h: number }
export interface ReportPreviewInfo { pages: number; marks: ReportMark[]; version: string }

export interface OpenForm {
  league: string;
  season: string;
  team: string;
  understat_team: string | null;
  matches: ReportMatch[];
  warnings: string[];
  sources: string[];
}

export interface EspnMatch {
  id: string;
  date: string;
  home: string;
  away: string;
  home_goals: number | null;
  away_goals: number | null;
  /** ESPN lists the teams the other way round from the project. */
  swapped: boolean;
  /** The competition it was found in (it may not be the one asked). */
  league?: string;
  league_name?: string;
}

/** A match recognised from a video file name (ESPN), with what a new match needs. */
export interface VideoGuess {
  date: string | null;
  duration: number;
  file_name: string;
  error?: string;
  matches: (EspnMatch & { league: string; league_name: string; home_color: string; away_color: string; venue: string })[];
}

export interface LineupMatch {
  id: string;
  date: string;
  home: string;
  away: string;
  home_goals: number | null;
  away_goals: number | null;
  /** The source lists the teams the other way round from the project. */
  swapped: boolean;
}

export interface ClaudeStatus {
  configured: boolean;
  hint: string;
  model: string;
  /** Where the key is, or where a new one would go: the Mac's Keychain, or segreti.json (600) when there is none. */
  storage?: "keychain" | "file";
  /** Said on the page when the key is (or would be) in the file. */
  warning?: string;
}

/** `ref`: a name the engine gives back with the place where the block was drawn (preview → field). */
export type ReportBlock = ReportBlockBody & { ref?: string };
type ReportBlockBody =
  | { type: "title"; text: string; subtitle?: string; logo?: string }
  | { type: "heading" | "paragraph" | "note"; text: string; bold?: boolean }
  | { type: "bullets"; items: string[] }
  /** `report_file`: a picture of the report's folder (a key moment), read by the engine in place of `src`. */
  | { type: "image"; src?: string; report_file?: string; caption?: string; width?: number; max_height?: number }
  | { type: "images"; items: { src: string; caption?: string }[]; width?: number; max_height?: number }
  /** With `room` (mm): a new page only when less than that is left on this one. */
  | { type: "pagebreak"; room?: number }
  /** R1: `accent` is the colour of the whole report (the video's), `on_accent` the ink on it, `background` the dark. */
  | { type: "header"; home: string; away: string; home_logo?: string; away_logo?: string; home_color?: string; away_color?: string; lines: string[];
      team?: string; logo?: string; subtitle?: string; next?: string; accent?: string; on_accent?: string; background?: string; sources?: string }
  | { type: "cover"; title: string; matchday: string; season: string; competition: string; logo?: string; team: string; color: string; coach: string; when: string; stadium: string; next?: string; sections: { label: string; source?: string }[] }
  | { type: "section"; text: string; number?: string; source?: string }
  /** R1 «Risultati e numeri»: the last results, a row of big figures, team against opponents, grouped bars. */
  | { type: "form"; items: { result: string; score: string; opponent: string; venue: string; date: string }[] }
  | { type: "kpis"; items: { value: string; label: string }[] }
  | { type: "compare"; team: string; opponents: string; rows: { label: string; team: string; opponents: string; a: number; b: number }[] }
  | { type: "bars"; labels: string[]; series: { label: string; values: number[] }[] }
  | { type: "band"; text: string; color?: string; width?: number }
  | { type: "subheading"; text: string }
  /** R2: the banner of a clip of the video, printed (number on the team's colour, title, short text, where it is). */
  | { type: "clipbar"; number: string; title: string; text?: string; meta?: string }
  /** `placeholder`: an empty comment shown in the preview only (A7), never in the exported PDF. */
  | { type: "comment"; text: string; placeholder?: boolean }
  | { type: "fields"; items: { label: string; text: string }[] }
  | { type: "table"; columns: string[]; rows: string[][]; widths?: number[]; style?: "model" | "plain" | "grid"; numbered?: boolean; align?: ("left" | "center" | "right")[]; size?: number; shade?: (string | null)[][]; bold?: number[] }
  | { type: "columns"; widths?: number[]; items: ReportBlock[][]; border?: boolean; backgrounds?: (string | null)[]; valign?: "top" | "middle" }
  /** `keep`: never split across two pages; `border` defaults to true. */
  | { type: "box"; items: ReportBlock[]; keep?: boolean; border?: boolean }
  | { type: "spacer"; height: number };

// ---------------------------------------------------------------------------
// Outside tracking and event data

export interface ExternalProvider {
  id: string;
  label: string;
  files: { role: string; label: string; optional: boolean }[];
}

export interface ExternalSample {
  id: string;
  label: string;
  /** What the sample contains, in a line. */
  description: string;
  credit: string;
}

export interface ExternalImport {
  provider: string;
  files: Record<string, string>;
  tracking: boolean;
  events: "proposed" | "confirmed" | "none";
  roster: boolean;
}

export interface ExternalSummary {
  source: string;
  home: string;
  away: string;
  videos: number;
  samples: number;
  tags: number;
  players: number;
}

/** An import of outside data (provider files or a sample match) running in the background. */
export interface ExternalJob {
  id: string;
  kind: "files" | "sample";
  label: string;
  status: "pending" | "running" | "done" | "error" | "cancelled";
  /** Current step: download, read, video, write, save. */
  step: string;
  progress: number;
  error: string;
  summary: ExternalSummary | null;
  created_at: string;
  finished_at: string | null;
}

/** A moment of the match from ESPN: kind, period, seconds from that period's kickoff, side of the project. */
export interface MatchEvent {
  source: "key" | "commentary";
  kind: "gol" | "giallo" | "rosso" | "cambio" | "tiro_porta" | "tiro_fuori" | "tiro_respinto" | "corner" | "fuorigioco";
  period: number;
  seconds: number;
  minute: string;
  side: "" | TeamSide;
  text: string;
  players: string[];
}

/** Sportscode / Hudl XML timeline, as the engine reads it (POST /sportscode/parse). */
export interface SportscodeLabel {
  group: string;
  text: string;
}

export interface SportscodeInstance {
  id: string;
  /** Seconds from the start of the tagged video file. */
  start: number;
  end: number;
  code: string;
  labels: SportscodeLabel[];
  /** free_text of the instance. */
  note: string;
}

export interface SportscodeFile {
  instances: SportscodeInstance[];
  rows: { code: string; color: string }[];
  /** Instances without code, start or end. */
  skipped: number;
  file: string;
}

/**
 * Who does the code: the analysed team ("us"), the opponent ("them"), home or away,
 * or "auto" = from the code's text or the instance's team label, per instance.
 */
export type SportscodeTeam = "us" | "them" | "home" | "away" | "auto";

/** Where a Sportscode code goes in the code window; `ignore` = not imported. */
export interface SportscodeTarget {
  code?: string;
  team?: SportscodeTeam;
  ignore?: boolean;
}

/** What an ungrouped label of a Sportscode file is, when the phases are written as labels (label-level files). */
export type SportscodeLabelKind = "phase" | "player" | "outcome" | "note" | "ignore";

export interface SportscodeLabelTarget {
  kind: SportscodeLabelKind;
  /** kind "phase": the moment of the code window. */
  code?: string;
  /** kind "outcome": "gol" | "tiro" | "area" | "persa". */
  outcome?: string;
  /** kind "outcome": whose outcome it is (for "persa": who loses the ball). */
  team?: "us" | "them";
}

/** A row of a label-level file ("Possesso" / "NonPossesso"): who has the ball, and the moment for clips without a phase label. */
export interface SportscodeSide {
  ball: "us" | "them";
  /** "" = clips without a phase label are not imported. */
  fallback?: string;
}

/** Dati/sportscode.json: the club's mapping, keyed by the normalised Sportscode code (and label, for label-level files). */
export interface SportscodeSettings {
  codes?: Record<string, SportscodeTarget>;
  labels?: Record<string, SportscodeLabelTarget>;
  sides?: Record<string, SportscodeSide>;
  /** multi: "primary" (one tag for the first phase of the clip's side) or "each" (one tag per phase label). */
  options?: { multi?: string };
}
