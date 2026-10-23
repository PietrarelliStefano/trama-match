"""HTTP API used by the MatchMind interface (localhost only)."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .. import __version__, fs, media
from ..config import Settings, load_settings
from ..jobs import JobRunner
from ..store import PARTS, NotFound, ProjectStore


class ProjectIn(BaseModel):
    home_name: str = Field(min_length=1, max_length=80)
    away_name: str = Field(min_length=1, max_length=80)
    name: str = ""
    competition: str = ""
    match_date: str = ""
    venue: str = ""
    home_color: str = ""
    away_color: str = ""


class ProjectPatch(BaseModel):
    name: str | None = None
    competition: str | None = None
    match_date: str | None = None
    venue: str | None = None
    home_name: str | None = None
    away_name: str | None = None
    home_color: str | None = None
    away_color: str | None = None


class VideoIn(BaseModel):
    path: str
    part: str = "1T"


class VideoPatch(BaseModel):
    part: str | None = None
    position: int | None = None
    kickoff_offset: float | None = None


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    store = ProjectStore(settings.projects_dir)
    jobs = JobRunner(store)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        jobs.resume()
        yield
        jobs.shutdown()

    app = FastAPI(title="MatchMind engine", version=__version__, lifespan=lifespan)
    app.state.store = store
    app.state.jobs = jobs

    @app.exception_handler(NotFound)
    async def not_found(_: Request, exc: NotFound) -> JSONResponse:
        return JSONResponse({"detail": "Elemento non trovato"}, status_code=404)

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        try:
            media.require_tools()
            ffmpeg = True
        except media.MediaError:
            ffmpeg = False
        return {"ok": True, "version": __version__, "ffmpeg": ffmpeg, "home": str(settings.home)}

    # -- projects ----------------------------------------------------------
    @app.get("/api/projects")
    def list_projects() -> list[dict[str, Any]]:
        return store.list_projects()

    @app.post("/api/projects", status_code=201)
    def create_project(body: ProjectIn) -> dict[str, Any]:
        return store.create_project(body.model_dump())

    @app.get("/api/projects/{project_id}")
    def get_project(project_id: str) -> dict[str, Any]:
        return store.get_project(project_id)

    @app.patch("/api/projects/{project_id}")
    def update_project(project_id: str, body: ProjectPatch) -> dict[str, Any]:
        return store.update_project(project_id, body.model_dump(exclude_unset=True))

    @app.delete("/api/projects/{project_id}", status_code=204)
    def delete_project(project_id: str) -> None:
        store.delete_project(project_id)

    # -- videos ------------------------------------------------------------
    @app.post("/api/projects/{project_id}/videos", status_code=201)
    def add_video(project_id: str, body: VideoIn) -> dict[str, Any]:
        store.get_project(project_id, with_videos=False)
        if body.part not in PARTS:
            raise HTTPException(422, f"Parte di gara non valida: {body.part}")
        path = Path(body.path).expanduser()
        try:
            info = media.probe(path)
        except media.MediaError as exc:
            raise HTTPException(422, str(exc)) from exc
        video = store.add_video(project_id, path.resolve(), body.part, info)
        if not info.playable:
            jobs.enqueue_proxy(project_id, video["id"])
            video = store.get_video(project_id, video["id"])
        return video

    @app.patch("/api/projects/{project_id}/videos/{video_id}")
    def update_video(project_id: str, video_id: str, body: VideoPatch) -> dict[str, Any]:
        changes = body.model_dump(exclude_unset=True)
        if "part" in changes and changes["part"] not in PARTS:
            raise HTTPException(422, f"Parte di gara non valida: {changes['part']}")
        return store.update_video(project_id, video_id, changes)

    @app.delete("/api/projects/{project_id}/videos/{video_id}", status_code=204)
    def delete_video(project_id: str, video_id: str) -> None:
        store.delete_video(project_id, video_id)

    @app.post("/api/projects/{project_id}/videos/{video_id}/proxy", status_code=202)
    def retry_proxy(project_id: str, video_id: str) -> dict[str, Any]:
        store.get_video(project_id, video_id)
        jobs.enqueue_proxy(project_id, video_id)
        return store.get_video(project_id, video_id)

    @app.get("/api/projects/{project_id}/videos/{video_id}/stream")
    def stream_video(project_id: str, video_id: str) -> FileResponse:
        video = store.get_video(project_id, video_id)
        if video["proxy_status"] == "done" and Path(video["proxy_path"]).is_file():
            path = Path(video["proxy_path"])
        elif video["playable"] and not video["missing"]:
            path = Path(video["path"])
        elif video["missing"]:
            raise HTTPException(404, "Il file video non si trova più nel percorso salvato")
        else:
            raise HTTPException(409, "Il video è in preparazione")
        # FileResponse answers HTTP Range requests, so seeking is instant.
        return FileResponse(path, media_type="video/mp4" if path.suffix.lower() != ".webm" else "video/webm")

    # -- local files -------------------------------------------------------
    @app.get("/api/fs")
    def browse(path: str | None = Query(default=None)) -> dict[str, Any]:
        try:
            return fs.list_dir(path)
        except FileNotFoundError as exc:
            raise HTTPException(404, f"Cartella non trovata: {exc}") from exc
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc

    if settings.static_dir:
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="app")

    return app
