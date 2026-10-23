import type { FsListing, Health, Part, Project, ProjectInput, ProjectSummary, Video } from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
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
    throw new ApiError("Il motore di MatchMind non risponde. Verifica che sia avviato.", 0);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.detail;
    const message = typeof detail === "string" ? detail : "Operazione non riuscita";
    throw new ApiError(message, res.status);
  }
  return data as T;
}

const enc = encodeURIComponent;

export const api = {
  health: () => request<Health>("GET", "/api/health"),

  listProjects: () => request<ProjectSummary[]>("GET", "/api/projects"),
  createProject: (input: ProjectInput) => request<Project>("POST", "/api/projects", input),
  getProject: (id: string) => request<Project>("GET", `/api/projects/${enc(id)}`),
  updateProject: (id: string, patch: Partial<ProjectInput>) =>
    request<Project>("PATCH", `/api/projects/${enc(id)}`, patch),
  deleteProject: (id: string) => request<void>("DELETE", `/api/projects/${enc(id)}`),

  addVideo: (projectId: string, path: string, part: Part) =>
    request<Video>("POST", `/api/projects/${enc(projectId)}/videos`, { path, part }),
  updateVideo: (projectId: string, videoId: string, patch: Partial<Pick<Video, "part" | "position" | "kickoff_offset">>) =>
    request<Video>("PATCH", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}`, patch),
  deleteVideo: (projectId: string, videoId: string) =>
    request<void>("DELETE", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}`),
  retryProxy: (projectId: string, videoId: string) =>
    request<Video>("POST", `/api/projects/${enc(projectId)}/videos/${enc(videoId)}/proxy`),
  streamUrl: (projectId: string, video: Video) =>
    // The proxy state is part of the URL so the player reloads once a proxy is ready.
    `/api/projects/${enc(projectId)}/videos/${enc(video.id)}/stream?v=${video.proxy_status}`,

  browse: (path?: string) => request<FsListing>("GET", `/api/fs${path ? `?path=${enc(path)}` : ""}`),
};
