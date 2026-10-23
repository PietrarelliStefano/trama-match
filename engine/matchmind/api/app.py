"""HTTP API used by the MatchMind interface (localhost only)."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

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
    analysis_team: Literal["", "home", "away"] | None = None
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


class PlayerIn(BaseModel):
    id: str | None = None
    number: int | None = Field(default=None, ge=0, le=999)
    name: str = Field(min_length=1, max_length=80)
    role: str = Field(default="", max_length=20)
    starter: bool = False


class RosterIn(BaseModel):
    players: list[PlayerIn]


class EventIn(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    video_id: str
    kind: Literal["moment", "event", "marker"]
    moment: str = ""
    owner: Literal["", "home", "away"] = ""
    attack_phase: str = ""
    defense_phase: str = ""
    code: str = ""
    at: float | None = None
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    labels: dict[str, str | list[str]] = {}
    players: list[str] = []
    note: str = ""
    origin: Literal["manual", "ai"] = "manual"
    status: Literal["confirmed", "proposed", "rejected"] = "confirmed"


class EventBatch(BaseModel):
    upsert: list[EventIn] = []
    delete: list[str] = []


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

    # -- rosters -----------------------------------------------------------
    @app.get("/api/projects/{project_id}/players")
    def list_players(project_id: str) -> list[dict[str, Any]]:
        return store.list_players(project_id)

    @app.put("/api/projects/{project_id}/players/{team}")
    def replace_players(project_id: str, team: Literal["home", "away"], body: RosterIn) -> list[dict[str, Any]]:
        return store.replace_players(project_id, team, [p.model_dump() for p in body.players])

    # -- events ------------------------------------------------------------
    @app.get("/api/projects/{project_id}/events")
    def list_events(project_id: str, video_id: str | None = None) -> list[dict[str, Any]]:
        return store.list_events(project_id, video_id)

    @app.post("/api/projects/{project_id}/events/batch")
    def apply_events(project_id: str, body: EventBatch) -> dict[str, int]:
        for event in body.upsert:
            if event.end < event.start:
                raise HTTPException(422, "La fine di un evento non può precedere l'inizio")
        store.apply_events(project_id, [e.model_dump() for e in body.upsert], body.delete)
        return {"upserted": len(body.upsert), "deleted": len(body.delete)}

    # -- user settings -----------------------------------------------------
    codebook_path = settings.home / "pulsantiera.json"

    @app.get("/api/settings/codebook")
    def get_codebook() -> dict[str, Any]:
        """User customisations of the default code window (empty = defaults)."""
        try:
            return json.loads(codebook_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {}

    @app.put("/api/settings/codebook")
    def put_codebook(body: dict[str, Any]) -> dict[str, Any]:
        codebook_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = codebook_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(codebook_path)
        return body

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
