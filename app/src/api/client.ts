import type { GroundSample } from "../editor/ground";
import type { BoxSample } from "../editor/playerMask";
import type {
  QueueCandidate,
  QueueKind,
  QueueState,
  EspnMatch,
  VideoGuess,
  MatchEvent,
  ExternalImport,
  ExternalProvider,
  ExternalSample,
  ExternalJob,
  SportscodeFile,
  SportscodeSettings,
  MatchFile,
  MatchImport,
  AiStatus, AnalysisData, AnalysisInfo, ClaudeStatus, LineupMatch, OpenForm, ReportBlock, ReportDoc, ReportListItem, ReportMoment, ReportPreviewInfo, ReportSummary, TeamForm, TeamSquad, EventOps, ExportJob, MatchExportJob, FsListing, Health, Part, Player, Project, ProjectInput, ProjectSummary, ProjectWork, Sequence, TagEvent, TeamSide, Video,
} from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Readable text for an engine error: its own message, or the fields FastAPI's validation rejected. */
export function errorMessage(detail: unknown, fallback: string): string {
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail) && detail.length) {
    const fields = detail
      .map((d) => (Array.isArray(d?.loc) ? d.loc.filter((p: unknown) => p !== "body").join(".") : ""))
      .filter(Boolean);
    return fields.length ? `Dati non validi: ${[...new Set(fields)].join(", ")}` : "Dati non validi";
  }
  return fallback;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Il motore di Trama Match non risponde. Verifica che sia avviato.", 0);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.detail;
    // FastAPI's own answer for a route it does not know: the interface is newer than the running engine.
    if (detail === "Not Found" || detail === "Method Not Allowed") {
      throw new ApiError("Il motore in esecuzione è di una versione precedente: chiudi Trama Match e riaprilo per usare questa funzione.", res.status);
    }
    throw new ApiError(errorMessage(detail, "Operazione non riuscita"), res.status);
  }
  return data as T;
}

const enc = encodeURIComponent;

import type { SummaryBody, TagMapping } from "../analysis/tramaSummary";

export interface TramaStatus {
  configured: boolean;
  /** The Keychain is there: without it the link cannot be made (the token never goes in a file). */
  keychain: boolean;
  linked: boolean;
  url: string;
  email: string;
  org_id: string;
  team_id: string;
  team_name: string;
  model_version: string;
  model_updated: string;
  principles: number;
  queued: number;
}
export interface TramaTeam {
  team_id: string;
  org_id: string;
  team_name: string;
  org_name?: string;
}
export interface TramaModel {
  principles?: { id: string; parent_id: string | null; phase: string; name: string; sort: number }[];
  version?: string;
  downloaded_at?: string;
}
export interface TramaSent {
  state: "never" | "queued" | "sent";
  sent_at?: string;
  result?: { findings: number; rejected: { principle_id: string; reason: string }[] };
}

export const api = {
  health: () => request<Health>("GET", "/api/health"),

  listProjects: () => request<ProjectSummary[]>("GET", "/api/projects"),
  guessFromVideo: (path: string) => request<VideoGuess>("POST", "/api/espn/guess", { path }),
  espnLeagues: () => request<{ id: string; name: string }[]>("GET", "/api/espn/leagues"),
  searchEspn: (projectId: string, league: string) =>
    request<{ league: string; matches: EspnMatch[] }>("GET", `/api/projects/${projectId}/espn/search?league=${enc(league)}`),
  importEspn: (projectId: string, body: { league: string; event_id: string; swapped: boolean }) =>
    request<{ project: Project; players: Player[]; formations: Record<TeamSide, string>; date_changed?: boolean }>("POST", `/api/projects/${projectId}/espn/import`, body),
  matchEvents: (projectId: string) =>
    request<{ events: MatchEvent[]; linked: boolean }>("GET", `/api/projects/${projectId}/espn/match-events`),
  logoUrl: (name: string) => `/api/logos/${enc(name)}`,
  posterUrl: (projectId: string, stamp: number) => `/api/projects/${enc(projectId)}/poster?v=${stamp}`,
  teamSquad: (league: string, team: string, before?: string) =>
    request<TeamSquad>("GET", `/api/espn/team-squad?league=${enc(league)}&team=${enc(team)}${before ? `&before=${enc(before)}` : ""}`),
  teamForm: (league: string, team: string, before?: string) =>
    request<TeamForm>("GET", `/api/espn/team-form?league=${enc(league)}&team=${enc(team)}${before ? `&before=${enc(before)}` : ""}`),
  externalProviders: () => request<{ providers: ExternalProvider[]; samples: ExternalSample[] }>("GET", "/api/external/providers"),
  importExternal: (projectId: string, body: ExternalImport) =>
    request<ExternalJob>("POST", `/api/projects/${enc(projectId)}/external/import`, body),
  externalJobs: (projectId: string) => request<ExternalJob[]>("GET", `/api/projects/${enc(projectId)}/external/jobs`),
  cancelExternalJob: (projectId: string, jobId: string) =>
    request<ExternalJob>("POST", `/api/projects/${enc(projectId)}/external/jobs/${enc(jobId)}/cancel`),
  retryExternalJob: (projectId: string, jobId: string) =>
    request<ExternalJob>("POST", `/api/projects/${enc(projectId)}/external/jobs/${enc(jobId)}/retry`),
  parseSportscode: (projectId: string, source: { path?: string; text?: string }) =>
    request<SportscodeFile>("POST", `/api/projects/${enc(projectId)}/sportscode/parse`, source),
  getSportscodeMap: () => request<SportscodeSettings>("GET", "/api/settings/sportscode"),
  saveSportscodeMap: (body: SportscodeSettings) => request<SportscodeSettings>("PUT", "/api/settings/sportscode", body),
  createSample: (sample: string) =>
    request<{ project: Project; job: ExternalJob }>("POST", `/api/external/samples/${enc(sample)}`),
  createProject: (input: ProjectInput) => request<Project>("POST", "/api/projects", input),
  getProject: (id: string) => request<Project>("GET", `/api/projects/${enc(id)}`),
  /** The work summary of one match (the same as `ProjectSummary.work` in the list). */
  projectWork: (id: string) => request<ProjectWork>("GET", `/api/projects/${enc(id)}/work`),
  updateProject: (id: string, patch: Partial<ProjectInput> & { analysis_team?: "" | TeamSide; rules_profile?: string; rules_overrides?: Record<string, number | boolean> }) =>
    request<Project>("PATCH", `/api/projects/${enc(id)}`, patch),
  deleteProject: (id: string) => request<void>("DELETE", `/api/projects/${enc(id)}`),
  /** «Esporta la gara…» (F8): one .zip in the folder (empty = the Desktop); never the videos. */
  exportProject: (id: string, folder: string) => request<MatchFile>("POST", `/api/projects/${enc(id)}/export`, { folder }),
  /** «Importa una gara…» (F8): always a new match. */
  importProject: (path: string) => request<MatchImport>("POST", "/api/projects/import", { path }),
  transferFolder: () => request<{ folder: string }>("GET", "/api/match-files/folder"),
  revealMatchFile: (path: string) => request<void>("POST", "/api/match-files/reveal", { path }),
  /** «Trova il file…»: the same video (same length) in a new place; the missing ones in the same folder follow. */
  relinkVideo: (projectId: string, videoId: string, path: string) =>
    request<{ video: Video; relinked: Video[] }>("POST", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/relink`, { path }),

  addVideo: (projectId: string, path: string, part: Part) =>
    request<Video>("POST", `/api/projects/${enc(projectId)}/videos`, { path, part }),
  addExternalClip: (projectId: string, path: string) =>
    request<Video>("POST", `/api/projects/${enc(projectId)}/videos`, { path, part: "CLIP" }),
  updateVideo: (projectId: string, videoId: string, patch: Partial<Pick<Video, "part" | "position" | "kickoff_offset" | "second_half">>) =>
    request<Video>("PATCH", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}`, patch),
  deleteVideo: (projectId: string, videoId: string) =>
    request<void>("DELETE", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}`),
  /** The night queue of several matches (F7). */
  queue: () => request<QueueState>("GET", "/api/queue"),
  addToQueue: (projectId: string, kind: QueueKind, target: string) =>
    request<QueueState>("POST", "/api/queue/items", { project_id: projectId, kind, target }),
  /** «Più gare…» (F7b): the matches with pre-analyses still to do, then all of theirs at the end of the queue. */
  queueCandidates: () => request<QueueCandidate[]>("GET", "/api/queue/candidates"),
  addMatchesToQueue: (projectIds: string[]) => request<QueueState>("POST", "/api/queue/batch", { project_ids: projectIds }),
  removeFromQueue: (itemId: string) => request<QueueState>("DELETE", `/api/queue/items/${enc(itemId)}`),
  orderQueue: (ids: string[]) => request<QueueState>("PUT", "/api/queue/order", { ids }),
  startQueue: () => request<QueueState>("POST", "/api/queue/start"),
  stopQueue: () => request<QueueState>("POST", "/api/queue/stop"),
  clearQueue: () => request<QueueState>("POST", "/api/queue/clear"),
  queueSeen: () => request<QueueState>("POST", "/api/queue/seen"),
  retryProxy: (projectId: string, videoId: string) =>
    request<Video>("POST", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/proxy`),
  streamUrl: (projectId: string, video: Video) =>
    // The proxy state is part of the URL so the player reloads once a proxy is ready.
    `/api/projects/${enc(projectId)}/videos/${enc(video.id)}/stream?v=${video.proxy_status}`,

  listPlayers: (projectId: string) => request<Player[]>("GET", `/api/projects/${enc(projectId)}/players`),
  espnFormations: (projectId: string) =>
    request<{ project: Project; players: Player[] }>("POST", `/api/projects/${enc(projectId)}/espn/formations`),
  fotmobLineup: (projectId: string) =>
    request<{ project: Project; players: Player[] }>("POST", `/api/projects/${enc(projectId)}/fotmob/lineup`),
  fotmobEvents: (projectId: string) => request<{ events: MatchEvent[] }>("GET", `/api/projects/${enc(projectId)}/fotmob/events`),
  savePlayers: (projectId: string, team: TeamSide, players: Partial<Player>[]) =>
    request<Player[]>("PUT", `/api/projects/${enc(projectId)}/players/${team}`, { players }),

  listEvents: (projectId: string) => request<TagEvent[]>("GET", `/api/projects/${enc(projectId)}/events`),
  applyEvents: (projectId: string, ops: EventOps) =>
    request<{ upserted: number; deleted: number }>("POST", `/api/projects/${enc(projectId)}/events/batch`, ops),

  // Link to the Trama suite (engine/trama_match/trama_link).
  tramaStatus: () => request<TramaStatus>("GET", "/api/trama/status"),
  tramaSettings: (body: { url: string; key: string }) => request<TramaStatus>("PUT", "/api/trama/settings", body),
  tramaLogin: () => request<{ url: string }>("POST", "/api/trama/login?apri=true"),
  tramaLogout: () => request<TramaStatus>("POST", "/api/trama/logout"),
  tramaTeams: () => request<TramaTeam[]>("GET", "/api/trama/teams"),
  tramaTeam: (team: TramaTeam) => request<TramaStatus>("PUT", "/api/trama/team", team),
  tramaModel: (refresh = false) => request<TramaModel>("GET", `/api/trama/model${refresh ? "?refresh=true" : ""}`),
  tramaMapping: () => request<TagMapping>("GET", "/api/trama/mapping"),
  saveTramaMapping: (mapping: TagMapping) =>
    request<{ mapping: TagMapping; synced: boolean }>("PUT", "/api/trama/mapping", mapping),
  tramaSuggestEvent: (playedOn: string, opponent: string) =>
    request<{ event_id: string; starts_at: string; opponent: string | null }[]>(
      "GET", `/api/trama/suggest-event?played_on=${enc(playedOn)}&opponent=${enc(opponent)}`),
  tramaSent: (projectId: string) => request<TramaSent>("GET", `/api/trama/sent/${enc(projectId)}`),
  tramaSend: (projectId: string, summary: SummaryBody) =>
    request<TramaSent & { queued: number }>("POST", "/api/trama/send", { project_id: projectId, summary }),
  tramaBoard: (title: string, doc: Record<string, unknown>) =>
    request<{ id: string; url: string }>("POST", "/api/trama/board?apri=true", { title, doc }),
  tramaFlush: () => request<{ sent: string[]; queued: number; offline: boolean }>("POST", "/api/trama/flush"),

  getCodebook: () => request<Record<string, unknown>>("GET", "/api/settings/codebook"),
  /** Profiles of the rules of the proposals (Dati/fasi.json; read with ai/ruleProfiles.readRulesSettings). */
  getRuleProfiles: () => request<unknown>("GET", "/api/settings/phase-profiles"),
  saveRuleProfiles: (body: object) => request<unknown>("PUT", "/api/settings/phase-profiles", body),
  /** «Esporta profilo» into a folder chosen with the file browser: never overwrites, gives back the file written. */
  saveRuleProfileFile: (folder: string, fileName: string, content: object) =>
    request<{ path: string }>("POST", "/api/settings/phase-profiles/file", { folder, file_name: fileName, content }),
  /** Weights of the order of importance (Dati/classifica.json): only what differs from the defaults. */
  getRankingSettings: () => request<Record<string, number | boolean>>("GET", "/api/settings/ranking"),
  saveRankingSettings: (body: Record<string, number | boolean>) => request<Record<string, number | boolean>>("PUT", "/api/settings/ranking", body),
  saveCodebook: (body: object) => request<Record<string, unknown>>("PUT", "/api/settings/codebook", body),

  listSequences: (projectId: string) => request<Sequence[]>("GET", `/api/projects/${enc(projectId)}/sequences`),
  createSequence: (projectId: string, name: string, doc?: unknown) =>
    request<Sequence>("POST", `/api/projects/${enc(projectId)}/sequences`, { name, doc }),
  updateSequence: (projectId: string, id: string, patch: { name?: string; doc?: unknown }) =>
    request<Sequence>("PUT", `/api/projects/${enc(projectId)}/sequences/${enc(id)}`, patch),
  deleteSequence: (projectId: string, id: string) =>
    request<void>("DELETE", `/api/projects/${enc(projectId)}/sequences/${enc(id)}`),

  trackPoints: (projectId: string, videoId: string, body: { points: { idx: number; x: number; y: number }[]; start: number; end: number }) =>
    request<{ tracks: Record<string, { t: number; x: number; y: number }[]>; lost: number[]; clamped: boolean; source: "ai" | "image" }>(
      "POST", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/track-points`, body),
  ballPath: (projectId: string, videoId: string, start: number, end: number) =>
    request<{ available: boolean; keys: { t: number; x: number }[]; cuts: number[] }>(
      "GET", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/ball-path?start=${start.toFixed(3)}&end=${end.toFixed(3)}`),
  frontMaskUrl: (projectId: string, videoId: string, t: number) =>
    `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/front-mask?t=${t.toFixed(3)}`,
  playerBoxes: (projectId: string, videoId: string, start: number, end: number) =>
    request<{ available: boolean; samples: BoxSample[] }>(
      "GET", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/player-boxes?start=${start}&end=${end}`),
  groundPlane: (projectId: string, videoId: string, start: number, end: number) =>
    request<{ available: boolean; samples: GroundSample[]; lines?: number[][] }>(
      "GET", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/ground?start=${start}&end=${end}`),
  createLayerBatch: (projectId: string) => request<{ batch: string }>("POST", `/api/projects/${enc(projectId)}/export-layers`),
  putLayer: async (projectId: string, batch: string, file: string, png: Blob) => {
    const res = await fetch(`/api/projects/${enc(projectId)}/export-layers/${enc(batch)}/${enc(file)}`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: png });
    if (!res.ok) throw new ApiError("Grafica non inviata al motore", res.status);
  },
  exportFolder: (projectId: string) => request<{ folder: string }>("GET", `/api/projects/${enc(projectId)}/export-folder`),
  listExports: (projectId: string) => request<ExportJob[]>("GET", `/api/projects/${enc(projectId)}/exports`),
  /** Exports of every match not over yet, plus those over in the last `recentS` seconds (A1: the job centre). */
  allExports: (recentS = 3600) => request<MatchExportJob[]>("GET", `/api/exports?recent_s=${recentS}`),
  createExport: (projectId: string, body: object) => request<ExportJob>("POST", `/api/projects/${enc(projectId)}/exports`, body),
  /** The folder an export would write to, or an error in Italian when it cannot be used (asked before preparing the graphics). */
  checkExportFolder: (projectId: string, folder: string) =>
    request<{ folder: string }>("GET", `/api/projects/${enc(projectId)}/export-folder/check?folder=${encodeURIComponent(folder)}`),
  /** «Annulla»: stops an export queued or running; nothing of it stays in the folder. */
  cancelExport: (projectId: string, id: string) => request<ExportJob>("POST", `/api/projects/${enc(projectId)}/exports/${enc(id)}/cancel`),
  deleteExport: (projectId: string, id: string) => request<void>("DELETE", `/api/projects/${enc(projectId)}/exports/${enc(id)}`),
  revealExport: (projectId: string, id: string) =>
    request<void>("POST", `/api/projects/${enc(projectId)}/exports/${enc(id)}/reveal`),
  exportFileUrl: (projectId: string, id: string, index: number) =>
    `/api/projects/${enc(projectId)}/exports/${enc(id)}/file/${index}`,

  aiStatus: () => request<AiStatus>("GET", "/api/ai/status"),
  getAnalysis: (projectId: string, videoId: string) =>
    request<AnalysisInfo | null>("GET", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/analysis`),
  startAnalysis: (projectId: string, videoId: string) =>
    request<AnalysisInfo>("POST", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/analysis`),
  setTeamMap: (projectId: string, videoId: string, team_map: AnalysisInfo["team_map"]) =>
    request<AnalysisInfo>("PATCH", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/analysis`, {
      team_map: { "0": team_map["0"], "1": team_map["1"] },
      home_attacks: team_map.home_attacks ?? null,
    }),
  relinkAnalysis: (projectId: string, videoId: string) =>
    request<AnalysisInfo>("POST", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/analysis/relink`),
  analysisData: (projectId: string, videoId: string) =>
    request<AnalysisData>("GET", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/analysis/data`),

  openLeagues: () => request<{ leagues: { id: string; name: string }[]; season: number }>("GET", "/api/opendata/leagues"),
  openTeams: (league: string, season: number) =>
    request<{ teams: string[] }>("GET", `/api/opendata/${enc(league)}/teams?season=${season}`),
  openForm: (league: string, season: number, team: string, n = 5) =>
    request<OpenForm>("GET", `/api/opendata/${enc(league)}/form?season=${season}&n=${n}&team=${enc(team)}`),
  searchLineups: (projectId: string, league: string) =>
    request<{ league: string; season: number; matches: LineupMatch[]; source: string }>(
      "GET", `/api/projects/${enc(projectId)}/lineups/search?league=${enc(league)}`),
  importLineup: (projectId: string, body: { league: string; season: number; match_id: string; swapped: boolean }) =>
    request<Player[]>("POST", `/api/projects/${enc(projectId)}/lineups/import`, body),
  claudeStatus: () => request<ClaudeStatus>("GET", "/api/settings/claude"),
  setClaudeKey: (api_key: string) => request<ClaudeStatus>("PUT", "/api/settings/claude", { api_key }),
  removeClaudeKey: () => request<ClaudeStatus>("DELETE", "/api/settings/claude"),
  listReports: () => request<ReportListItem[]>("GET", "/api/reports"),
  createReport: (doc: Partial<ReportDoc>) => request<ReportDoc>("POST", "/api/reports", doc),
  getReport: (id: string) => request<ReportDoc>("GET", `/api/reports/${enc(id)}`),
  saveReport: (doc: ReportDoc) => request<ReportDoc>("PUT", `/api/reports/${enc(doc.id)}`, doc),
  deleteReport: (id: string) => request<void>("DELETE", `/api/reports/${enc(id)}`),
  /** The report as a PDF file (built by the engine from the preview blocks). */
  reportPdf: async (id: string, body: { blocks: ReportBlock[]; title: string; footer: string; file_name: string; max_pages?: number }): Promise<Blob & { warning?: string }> => {
    let res: Response;
    try {
      res = await fetch(`/api/reports/${enc(id)}/pdf`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      throw new ApiError("Il motore di Trama Match non risponde. Verifica che sia avviato.", 0);
    }
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new ApiError(errorMessage(data?.detail, "PDF non creato"), res.status);
    }
    // The engine says here when the PDF still runs past the page limit.
    const header = res.headers.get("X-Trama-Warning");
    const blob: Blob & { warning?: string } = await res.blob();
    if (header) {
      try { blob.warning = decodeURIComponent(header); } catch { blob.warning = header; }
    }
    return blob;
  },
  /** Builds the PDF behind the preview pages (501 when the engine cannot draw pages: the preview falls back). */
  reportPreview: async (id: string, body: { blocks: ReportBlock[]; title: string; footer: string }, signal?: AbortSignal): Promise<ReportPreviewInfo> => {
    const res = await fetch(`/api/reports/${enc(id)}/preview`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(errorMessage(data?.detail, "Anteprima non creata"), res.status);
    return data as ReportPreviewInfo;
  },
  reportPreviewPageUrl: (id: string, page: number, version: string, width = 1240) => `/api/reports/${enc(id)}/preview/${page}?width=${width}&v=${enc(version)}`,
  /** F10b: the pictures of the key moments, next to the report. */
  reportFileUrl: (id: string, name: string) => `/api/reports/${enc(id)}/files/${enc(name)}`,
  putReportFile: async (id: string, name: string, jpeg: Blob) => {
    const res = await fetch(`/api/reports/${enc(id)}/files/${enc(name)}`, { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: jpeg });
    const data = res.ok ? null : await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(errorMessage(data?.detail, "Immagine non inviata al report"), res.status);
  },
  addReportMoment: (id: string, moment: ReportMoment) => request<ReportDoc>("POST", `/api/reports/${enc(id)}/moments`, moment),
  removeReportMoment: (id: string, momentId: string) => request<ReportDoc>("DELETE", `/api/reports/${enc(id)}/moments/${enc(momentId)}`),
  /** R2: the explanation of a clip of a montage (both texts empty takes it out); the report as the engine has it. */
  putClipNote: (id: string, key: string, note: { explanation: string; lesson: string }) =>
    request<ReportDoc>("PUT", `/api/reports/${enc(id)}/clip-notes`, { key, ...note }),
  removeReportClip: (id: string, key: string) => request<ReportDoc>("DELETE", `/api/reports/${enc(id)}/clips/${enc(key)}`),
  reportSummary: (id: string, facts: unknown, only?: string[]) => request<ReportSummary>("POST", `/api/reports/${enc(id)}/summary`, { facts, ...(only ? { only } : {}) }),

  browse: (path?: string, kind: "video" | "data" | "archive" = "video") =>
    request<FsListing>("GET", `/api/fs?kind=${kind}${path ? `&path=${enc(path)}` : ""}`),
};
