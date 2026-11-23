"""HTTP API used by the Trama Match interface (localhost only)."""

from __future__ import annotations

import base64
import bisect
import binascii
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StrictBool, StrictFloat, StrictInt

from .. import __version__, fs, media
from ..config import Settings, env, load_settings
from ..jobs import JobRunner
from ..store import PARTS, NotFound, ProjectStore
from .. import claude, opendata, phase_profiles, report_pdf, trama_link
from ..opendata import form as opendata_form
from ..opendata import espn, fotmob
from ..opendata.names import similarity
from ..opendata import lineups as opendata_lineups
from ..reports import ReportStore


# Shirt colours as #rrggbb: the analysis pairs them with the shirt clusters.
COLOR = r"^#[0-9a-fA-F]{6}$"
COLOR_OR_EMPTY = r"^(#[0-9a-fA-F]{6})?$"


class ProjectIn(BaseModel):
    home_name: str = Field(min_length=1, max_length=80)
    away_name: str = Field(min_length=1, max_length=80)
    name: str = ""
    competition: str = ""
    match_date: str = ""
    venue: str = ""
    home_color: str = Field(default="", pattern=COLOR_OR_EMPTY)
    away_color: str = Field(default="", pattern=COLOR_OR_EMPTY)


class ProjectPatch(BaseModel):
    analysis_team: Literal["", "home", "away"] | None = None
    name: str | None = None
    competition: str | None = None
    match_date: str | None = None
    venue: str | None = None
    home_name: str | None = None
    away_name: str | None = None
    home_color: str | None = Field(default=None, pattern=COLOR)
    away_color: str | None = Field(default=None, pattern=COLOR)
    home_formation: str | None = Field(default=None, max_length=20)
    away_formation: str | None = Field(default=None, max_length=20)
    # The rules of the proposals for this match: a profile of Dati/fasi.json ("" = the installation's default)
    # and the values changed for this match only (stored as JSON text, like formation_sources).
    rules_profile: str | None = Field(default=None, pattern=r"^$|^[a-z0-9][a-z0-9-]{0,39}$")
    rules_overrides: dict[str, StrictBool | StrictInt | StrictFloat] | None = Field(default=None, max_length=60)


class ExternalImportIn(BaseModel):
    provider: str
    files: dict[str, str]
    tracking: bool = True
    events: Literal["proposed", "confirmed", "none"] = "proposed"
    roster: bool = True


class SportscodeParseIn(BaseModel):
    # Either a file chosen with the file browser, or the file's text (dropped or pasted in the interface).
    path: str | None = None
    text: str | None = Field(default=None, max_length=50 * 1024 * 1024)


class VideoGuessIn(BaseModel):
    path: str


class EspnImportIn(BaseModel):
    league: str
    event_id: str
    swapped: bool = False


class VideoIn(BaseModel):
    path: str
    part: str = "1T"


class VideoPatch(BaseModel):
    part: str | None = None
    position: int | None = None
    kickoff_offset: float | None = None
    second_half: float | None = None


class PlayerIn(BaseModel):
    id: str | None = None
    number: int | None = Field(default=None, ge=0, le=999)
    name: str = Field(min_length=1, max_length=80)
    role: str = Field(default="", max_length=20)
    pos: str = Field(default="", max_length=12)
    slot_x: float | None = Field(default=None, ge=0, le=1)
    slot_y: float | None = Field(default=None, ge=0, le=1)
    starter: bool = False
    minutes: int | None = Field(default=None, ge=0, le=200)
    sub_in: int | None = Field(default=None, ge=0, le=200)
    sub_out: int | None = Field(default=None, ge=0, le=200)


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
    origin: Literal["manual", "ai", "import"] = "manual"
    status: Literal["confirmed", "proposed", "rejected"] = "confirmed"
    ai_score: float | None = Field(default=None, ge=0, le=1)
    ai_reason: str = Field(default="", max_length=500)
    ai_original: dict[str, Any] | None = None
    # Principles of the suite's game model (ids) and the outcome of this clip: they win over the tag mapping.
    principles: list[Annotated[str, Field(max_length=64)]] = Field(default_factory=list, max_length=6)
    outcome: Literal["", "positive", "negative", "neutral"] = ""


class EventBatch(BaseModel):
    upsert: list[EventIn] = []
    delete: list[str] = []


class SequenceIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    doc: dict[str, Any] | None = None


class SequencePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    doc: dict[str, Any] | None = None


class OverlayIn(BaseModel):
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    file: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}\.png$")


class LensIn(BaseModel):
    square: bool = False
    # [frame, spot x, spot y, lens x, lens y, radius, zoom] for each frame the lens shows.
    frames: list[list[float]] = []


class ExportItemIn(BaseModel):
    kind: Literal["clip", "freeze", "card"]
    video_id: str = ""
    name: str = ""
    src_in: float = Field(default=0, ge=0)
    src_out: float = Field(default=0, ge=0)
    speed: float = Field(default=1, gt=0.05, le=4)
    at: float = Field(default=0, ge=0)
    duration: float = Field(default=0, ge=0, le=600)
    transition: Literal["cut", "dissolve"] = "cut"
    transition_duration: float = Field(default=0, ge=0, le=5)
    overlays: list[OverlayIn] = []
    under: list[OverlayIn] = []
    lenses: list[LensIn] = []


class OutputIn(BaseModel):
    width: int = Field(default=1920, ge=320, le=3840)
    height: int = Field(default=1080, ge=180, le=2160)
    fps: int = Field(default=25, ge=10, le=60)
    codec: Literal["h264", "hevc"] = "h264"
    quality: Literal["alta", "media", "leggera"] = "alta"
    audio: bool = True


class TrackPointIn(BaseModel):
    idx: int
    x: float = Field(ge=-0.1, le=1.1)
    y: float = Field(ge=-0.1, le=1.1)


class TrackIn(BaseModel):
    points: list[TrackPointIn] = Field(min_length=1, max_length=24)
    start: float = Field(ge=0)
    end: float = Field(ge=0)


class ClaudeKeyIn(BaseModel):
    api_key: str = Field(min_length=20, max_length=300, pattern=r"^sk-ant-[A-Za-z0-9_\-]+$")


class LineupImportIn(BaseModel):
    league: str
    season: int
    match_id: str = Field(pattern=r"^\d{1,10}$")
    swapped: bool = False


class SummaryIn(BaseModel):
    facts: dict[str, Any]


class PdfIn(BaseModel):
    blocks: list[dict[str, Any]]
    title: str = Field(default="Report", max_length=200)
    footer: str = Field(default="", max_length=300)
    file_name: str = Field(default="report.pdf", max_length=120)
    max_pages: int | None = Field(default=None, ge=1, le=20)


class TeamMapIn(BaseModel):
    team_map: dict[Literal["0", "1"], Literal["home", "away"]]
    # Goal the home team attacks in this video, when the analyst confirmed it.
    home_attacks: Literal["left", "right"] | None = None


class ExportIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    mode: Literal["sequence", "clips"]
    folder: str = ""
    output: OutputIn = OutputIn()
    items: list[ExportItemIn] = Field(min_length=1, max_length=500)
    # PNG layers drawn by the interface, base64 encoded, keyed by file name.
    files: dict[str, str] = {}
    # Or a batch sent one by one to /export-layers.
    layers: str = ""


class AppFiles(StaticFiles):
    """The page must never come from a cache, or an update stays invisible: the Mac window
    keeps old copies without asking. Assets have the content hash in their name."""

    async def get_response(self, path: str, scope: Any) -> Any:
        response = await super().get_response(path, scope)
        if not path.startswith("assets/"):
            response.headers["Cache-Control"] = "no-cache"
        return response


def default_export_folder(settings: Settings, project_name: str) -> Path:
    movies = Path.home() / "Movies"
    base = movies / "TramaMatch" if movies.is_dir() else settings.home / "export"
    return base / (re.sub(r'[\\/:*?"<>|]+', " ", project_name).strip() or "Gara")


def export_folder_problem(folder: Path, default: Path) -> str:
    """Why an export cannot be written to this folder, in Italian for the analyst; empty when it can.
    A folder that is not there yet is created by the export only if it is the one Trama Match proposes or a
    new folder inside one that exists: a longer path that does not exist is nearly always a typing mistake."""
    if not folder.is_absolute():
        return "La cartella di destinazione deve essere un percorso completo"
    try:
        if folder.exists():
            if not folder.is_dir():
                return f"«{folder}» è un file, non una cartella: scegli una cartella."
            if not os.access(folder, os.W_OK | os.X_OK):
                return f"Non si può scrivere nella cartella «{folder}»: scegline un'altra."
            return ""
        parent = folder.parent
        while not parent.exists() and parent != parent.parent:
            parent = parent.parent
        if folder != default and parent != folder.parent:
            return f"La cartella «{folder}» non esiste: scegline una che c'è già (pulsante «Scegli…») o creala prima."
        if not parent.is_dir() or not os.access(parent, os.W_OK | os.X_OK):
            return f"Non si può creare la cartella «{folder}»: qui non si può scrivere. Scegline un'altra."
    except OSError:
        return f"La cartella «{folder}» non si può usare: scegline un'altra."
    return ""


# Names the engine answers to. A web page open in the browser could otherwise reach it through DNS rebinding
# (a name of its own that resolves to 127.0.0.1) and read files and videos or delete matches.
# "testserver" is the name the test client uses.
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "testserver"}


def allowed_hosts(settings: Settings) -> set[str]:
    hosts = set(LOCAL_HOSTS)
    if settings.host and settings.host not in ("0.0.0.0", "::"):
        hosts.add(settings.host.lower())
    extra = env("ALLOWED_HOSTS", "") or ""
    hosts.update(h.strip().lower() for h in extra.split(",") if h.strip())
    return hosts


def _host_name(header: str) -> str:
    """The name in a Host header, without the port ("[::1]:8765" → "::1")."""
    header = header.strip().lower()
    if header.startswith("["):
        return header[1:].split("]", 1)[0]
    return header.rsplit(":", 1)[0] if header.count(":") == 1 else header


log = logging.getLogger("trama_match.api")

# After FotMob did not answer for a match, how long before it is asked again.
FOTMOB_RETRY_S = 600


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    store = ProjectStore(settings.projects_dir)
    jobs = JobRunner(store, settings.home)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        jobs.resume()
        yield
        jobs.shutdown()

    app = FastAPI(title="Trama Match engine", version=__version__, lifespan=lifespan)
    app.state.store = store
    app.state.jobs = jobs
    hosts = allowed_hosts(settings)

    @app.middleware("http")
    async def only_local_names(request: Request, call_next):
        if _host_name(request.headers.get("host", "")) not in hosts:
            return JSONResponse({"detail": "Indirizzo non consentito: apri Trama Match da http://127.0.0.1"}, status_code=400)
        return await call_next(request)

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

    @app.get("/api/projects/{project_id}/work")
    def project_work(project_id: str) -> dict[str, Any]:
        """What has been done on the match so far (the same summary as in the list of matches)."""
        return store.project_work(project_id)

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
        for key in ("part", "position"):
            if key in changes and changes[key] is None:
                raise HTTPException(422, f"Valore mancante: {key}")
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

    # -- sequences (editor) ------------------------------------------------
    @app.get("/api/projects/{project_id}/sequences")
    def list_sequences(project_id: str) -> list[dict[str, Any]]:
        return store.list_sequences(project_id)

    @app.post("/api/projects/{project_id}/sequences", status_code=201)
    def create_sequence(project_id: str, body: SequenceIn) -> dict[str, Any]:
        return store.create_sequence(project_id, body.name.strip(), body.doc)

    @app.put("/api/projects/{project_id}/sequences/{sequence_id}")
    def update_sequence(project_id: str, sequence_id: str, body: SequencePatch) -> dict[str, Any]:
        return store.update_sequence(project_id, sequence_id, body.name, body.doc)

    @app.delete("/api/projects/{project_id}/sequences/{sequence_id}", status_code=204)
    def delete_sequence(project_id: str, sequence_id: str) -> None:
        store.delete_sequence(project_id, sequence_id)

    # -- point tracking (editor) -------------------------------------------
    @app.post("/api/projects/{project_id}/videos/{video_id}/track-points")
    def track_video_points(project_id: str, video_id: str, body: TrackIn) -> dict[str, Any]:
        from ..vision import pointtrack

        video = store.get_video(project_id, video_id)
        if body.end - body.start < 0.05:
            raise HTTPException(422, "L'intervallo da tracciare è troppo corto")
        path = Path(video["path"]) if not video["missing"] else Path(video["proxy_path"] or "")
        if not path.is_file():
            raise HTTPException(404, "Il file video non si trova più nel percorso salvato")
        analysis = store.analysis_path(project_id, video_id)
        try:
            return pointtrack.track_points(
                path, [p.model_dump() for p in body.points], body.start, body.end,
                video["width"], video["height"], analysis if analysis.is_file() else None,
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get("/api/projects/{project_id}/videos/{video_id}/player-boxes")
    def player_boxes(project_id: str, video_id: str, start: float = Query(ge=0), end: float = Query(ge=0)) -> dict[str, Any]:
        """Where people are in a stretch of video, for keeping them in front of the graphics."""
        from ..vision import playermask, pointtrack

        store.get_video(project_id, video_id)
        analysis = store.analysis_path(project_id, video_id)
        if not analysis.is_file():
            return {"available": False, "samples": []}
        samples = pointtrack.load_samples(analysis)
        lo = bisect.bisect_left([s["t"] for s in samples], start - 1)
        out = []
        for sample in samples[lo:]:
            if sample["t"] > end + 1:
                break
            boxes = playermask.sample_boxes(sample)
            out.append({"t": sample["t"], "cut": bool(sample.get("cut")), "boxes": [[track, *box] for track, box in boxes.items()]})
        return {"available": True, "samples": out}

    @app.get("/api/projects/{project_id}/videos/{video_id}/front-mask")
    def front_mask(project_id: str, video_id: str, t: float = Query(ge=0)) -> Response:
        """PNG of the video's frame at t: opaque where a graphic on the pitch must not show, as in the export.
        The stopped picture in the editor uses it; while playing the preview has its own quicker rules."""
        import cv2
        import numpy as np

        from ..vision import frontmask, ground, playermask, playershape, pointtrack
        from ..vision.frames import read_frames

        video = store.get_video(project_id, video_id)
        if video["width"] <= 0 or video["height"] <= 0:
            raise HTTPException(422, "Dimensioni del video sconosciute: rimuovilo e aggiungilo di nuovo")
        path = Path(video["path"])
        if not path.is_file() and video["proxy_status"] == "done":
            path = Path(video["proxy_path"] or "")
        if not path.is_file():
            raise HTTPException(404, "Video non trovato")
        scale = min(1280 / video["width"], 720 / video["height"])
        width, height = round(video["width"] * scale) // 2 * 2, round(video["height"] * scale) // 2 * 2
        frame = next((np.ascontiguousarray(f) for _, f in read_frames(path, 25.0, width, height, start=t, duration=0.08)), None)
        if frame is None:
            raise HTTPException(404, "Fotogramma non disponibile")
        analysis = store.analysis_path(project_id, video_id)
        samples = pointtrack.load_samples(analysis) if analysis.is_file() else []
        boxes = playermask.boxes_at(samples, [s["t"] for s in samples], t) if samples else []
        # The same outline of the pitch and the same removal of its lines as while exporting. The calibration is on the 16:9 frame.
        pitch = None
        if samples and abs(width / height - 16 / 9) < 0.01:
            pitch = ground.matrix_at(ground.stretch(path, analysis, t, t, video["width"], video["height"]), t)
        mask = frontmask.front_mask(frame, boxes, (0, 0, width, height), None, pitch, playershape.load(settings.home))
        image = np.dstack([np.full((height, width, 3), 255, np.uint8), (mask * 255).astype(np.uint8)])
        ok, png = cv2.imencode(".png", image)
        if not ok:
            raise HTTPException(500, "Maschera non disponibile")
        return Response(png.tobytes(), media_type="image/png", headers={"Cache-Control": "max-age=3600"})

    @app.get("/api/projects/{project_id}/videos/{video_id}/ground")
    def ground_plane(project_id: str, video_id: str, start: float = Query(ge=0), end: float = Query(ge=0)) -> dict[str, Any]:
        """The pitch as the camera sees it in a stretch of video, for graphics lying on it."""
        from ..vision import ground, playermask

        video = store.get_video(project_id, video_id)
        analysis = store.analysis_path(project_id, video_id)
        path = Path(video["path"]) if not video["missing"] else Path(video["proxy_path"] or "")
        if not analysis.is_file() or not path.is_file():
            return {"available": False, "samples": []}
        return {
            "available": True,
            "samples": ground.stretch(path, analysis, start, end, video["width"], video["height"]),
            # So that preview and export look for the white lines in the same places.
            "lines": [[round(float(x), 2), round(float(y), 2)] for x, y in playermask.PITCH_LINES],
        }

    # -- exports -----------------------------------------------------------
    def _prune(root: Path, age: float = 86400) -> None:
        """Removes the work folders older than a day (a crash or ⌘Q during an export leaves them behind)."""
        if not root.is_dir():
            return
        now = time.time()
        for old in root.iterdir():
            try:
                stale = now - old.stat().st_mtime > age
            except OSError:
                continue
            if stale:
                if old.is_dir():
                    shutil.rmtree(old, ignore_errors=True)
                else:
                    old.unlink(missing_ok=True)

    @app.post("/api/projects/{project_id}/export-layers", status_code=201)
    def create_layer_batch(project_id: str) -> dict[str, str]:
        """Graphics arrive one PNG at a time: a tracked clip is hundreds of them."""
        store.get_project(project_id, with_videos=False)
        root = store.cache_dir(project_id) / "export-layers"
        _prune(root)  # what an export abandoned halfway left behind
        batch = secrets.token_hex(8)
        (root / batch).mkdir(parents=True)
        return {"batch": batch}

    @app.put("/api/projects/{project_id}/export-layers/{batch}/{name}", status_code=204)
    async def put_layer(project_id: str, batch: str, name: str, request: Request) -> None:
        if not re.fullmatch(r"[0-9a-f]{16}", batch) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}\.png", name):
            raise HTTPException(422, "Nome di file non valido")
        folder = store.cache_dir(project_id) / "export-layers" / batch
        if not folder.is_dir():
            raise HTTPException(404, "Grafiche non trovate")
        (folder / name).write_bytes(await request.body())

    @app.get("/api/projects/{project_id}/export-folder")
    def export_folder(project_id: str) -> dict[str, str]:
        project = store.get_project(project_id, with_videos=False)
        return {"folder": str(default_export_folder(settings, project["name"]))}

    @app.get("/api/projects/{project_id}/export-folder/check")
    def check_export_folder(project_id: str, folder: str = Query(max_length=2000)) -> dict[str, str]:
        """Asked before the graphics are prepared: a folder that cannot be written is said at once, in Italian."""
        project = store.get_project(project_id, with_videos=False)
        default = default_export_folder(settings, project["name"])
        target = Path(folder).expanduser() if folder.strip() else default
        problem = export_folder_problem(target, default)
        if problem:
            raise HTTPException(422, problem)
        return {"folder": str(target)}

    @app.get("/api/projects/{project_id}/exports")
    def list_exports(project_id: str) -> list[dict[str, Any]]:
        # The step in progress («Clip 3 di 8») is only known to the runner, and only while the export runs.
        # Only a running export is at a step: one that is over shows none, whatever the runner still holds.
        return [{**job, "step": jobs.export_step(project_id, job["id"]) if job["status"] == "running" else ""}
                for job in store.list_exports(project_id)]

    @app.post("/api/projects/{project_id}/exports/{export_id}/cancel")
    def cancel_export(project_id: str, export_id: str) -> dict[str, Any]:
        """«Annulla»: stops the export queued or running. Nothing of it stays in the destination folder."""
        job = store.get_export(project_id, export_id)
        if job["status"] not in ("pending", "running"):
            raise HTTPException(409, "Questo export è già finito.")
        # Not known to the runner (left behind by a crash) or still waiting for its turn: marked here, at once.
        if not jobs.cancel_export(project_id, export_id) or job["status"] == "pending":
            store.set_export_state(project_id, export_id, status="cancelled", error="")
        return {**store.get_export(project_id, export_id), "step": ""}

    @app.post("/api/projects/{project_id}/exports", status_code=202)
    def create_export(project_id: str, body: ExportIn) -> dict[str, Any]:
        project = store.get_project(project_id)
        video_ids = {v["id"] for v in [*project["videos"], *project["clips"]]}
        layers = store.cache_dir(project_id) / "export-layers" / body.layers if body.layers else None
        if body.layers and not (re.fullmatch(r"[0-9a-f]{16}", body.layers) and layers and layers.is_dir()):
            raise HTTPException(422, "Grafiche non trovate: riprova l'export")
        for item in body.items:
            if item.kind == "card":
                if item.duration <= 0:
                    raise HTTPException(422, "Un cartello ha durata zero")
            elif item.video_id not in video_ids:
                raise HTTPException(422, "Un video della sequenza non fa più parte della gara")
            if item.kind == "clip" and item.src_out <= item.src_in:
                raise HTTPException(422, "Una clip ha la fine prima dell'inizio")
            if item.kind == "freeze" and item.duration <= 0:
                raise HTTPException(422, "Un fermo immagine ha durata zero")
            for overlay in [*item.overlays, *item.under]:
                if overlay.file not in body.files and not (layers and (layers / overlay.file).is_file()):
                    raise HTTPException(422, f"Grafica mancante: {overlay.file}")
        default_folder = default_export_folder(settings, project["name"])
        folder = Path(body.folder).expanduser() if body.folder else default_folder
        problem = export_folder_problem(folder, default_folder)
        if problem:
            raise HTTPException(422, problem)
        # Everything checked before the job exists: a refused export must not stay in the list as "pending".
        decoded: dict[str, bytes] = {}
        for name, data in body.files.items():
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}\.png", name):
                raise HTTPException(422, f"Nome di file non valido: {name}")
            try:
                decoded[name] = base64.b64decode(data, validate=True)
            except (binascii.Error, ValueError) as exc:
                raise HTTPException(422, "Grafica non leggibile") from exc
        exports_root = store.cache_dir(project_id) / "export"
        _prune(exports_root)
        plan = body.model_dump(exclude={"files", "folder", "layers"})
        job = store.create_export(project_id, body.name, body.mode, str(folder), plan)
        workdir = exports_root / job["id"]
        try:
            workdir.parent.mkdir(parents=True, exist_ok=True)
            if layers:
                layers.rename(workdir)
            workdir.mkdir(parents=True, exist_ok=True)
            for name, data in decoded.items():
                (workdir / name).write_bytes(data)
        except OSError as exc:
            shutil.rmtree(workdir, ignore_errors=True)
            store.delete_export(project_id, job["id"])
            raise HTTPException(500, f"Grafiche non salvate: {exc}") from exc
        jobs.enqueue_export(project_id, job["id"])
        return {**job, "step": ""}

    @app.delete("/api/projects/{project_id}/exports/{export_id}", status_code=204)
    def delete_export(project_id: str, export_id: str) -> None:
        """Removes the entry from the list; exported files are kept."""
        store.delete_export(project_id, export_id)

    @app.get("/api/projects/{project_id}/exports/{export_id}/file/{index}")
    def export_file(project_id: str, export_id: str, index: int) -> FileResponse:
        job = store.get_export(project_id, export_id)
        if index < 0 or index >= len(job["outputs"]) or not Path(job["outputs"][index]).is_file():
            raise HTTPException(404, "File non trovato")
        path = Path(job["outputs"][index])
        return FileResponse(path, media_type="video/mp4", filename=path.name)

    @app.post("/api/projects/{project_id}/exports/{export_id}/reveal", status_code=204)
    def reveal_export(project_id: str, export_id: str) -> None:
        """Show the exported file in Finder (macOS only)."""
        job = store.get_export(project_id, export_id)
        target = job["outputs"][0] if job["outputs"] else job["folder"]
        if sys.platform != "darwin":
            raise HTTPException(501, f"Apri la cartella: {os.path.dirname(target)}")
        subprocess.Popen(["open", "-R", target])

    # -- AI pre-analysis ---------------------------------------------------
    @app.get("/api/ai/status")
    def ai_status() -> dict[str, Any]:
        from ..vision import models as vision_models

        return vision_models.describe(settings.home)

    @app.post("/api/projects/{project_id}/videos/{video_id}/analysis", status_code=202)
    def start_analysis(project_id: str, video_id: str) -> dict[str, Any] | None:
        from ..vision import models as vision_models

        if not vision_models.describe(settings.home)["installed"]:
            raise HTTPException(409, "Modelli AI non installati: esegui scripts/install-ai.sh dalla cartella di Trama Match")
        current = store.get_analysis(project_id, video_id)
        if current and current["status"] in ("pending", "running"):
            return current
        jobs.enqueue_analysis(project_id, video_id)
        return store.get_analysis(project_id, video_id)

    @app.get("/api/projects/{project_id}/videos/{video_id}/analysis")
    def get_analysis(project_id: str, video_id: str) -> dict[str, Any] | None:
        return store.get_analysis(project_id, video_id)

    @app.patch("/api/projects/{project_id}/videos/{video_id}/analysis")
    def set_team_map(project_id: str, video_id: str, body: TeamMapIn) -> dict[str, Any] | None:
        if store.get_analysis(project_id, video_id) is None:
            raise HTTPException(404, "Analisi non trovata")
        team_map: dict[str, str] = dict(body.team_map)
        if body.home_attacks:
            team_map["home_attacks"] = body.home_attacks
        store.set_team_map(project_id, video_id, team_map)
        return store.get_analysis(project_id, video_id)

    @app.get("/api/projects/{project_id}/videos/{video_id}/analysis/data")
    def analysis_data(project_id: str, video_id: str) -> FileResponse:
        path = store.analysis_path(project_id, video_id)
        if not path.is_file():
            raise HTTPException(404, "Analisi non disponibile")
        # Already gzip-compressed JSON: the browser decompresses it.
        return FileResponse(path, media_type="application/json", headers={"Content-Encoding": "gzip"})

    @app.post("/api/projects/{project_id}/videos/{video_id}/analysis/relink", status_code=202)
    def relink_analysis(project_id: str, video_id: str) -> dict[str, Any] | None:
        """Joins the broken tracks of an analysis made before (vision/relink.py), in the background and only once."""
        current = store.get_analysis(project_id, video_id)
        if current is None or not current["has_data"]:
            raise HTTPException(404, "Analisi non disponibile")
        if current["status"] in ("pending", "running"):
            raise HTTPException(409, "La pre-analisi è ancora in corso")
        from ..vision import relink

        if ((current["stats"] or {}).get("relinked") or {}).get("version") != relink.VERSION:
            jobs.enqueue_relink(project_id, video_id)
        return current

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

    # The rules of the AI's phase proposals: named profiles in one file per installation (Dati/fasi.json),
    # so each club has its own; a match can pick a profile and its own overrides (project.rules_*).
    phase_profiles.register(app, settings.home)

    # Optional link to the Trama suite (sign-in, game model, summary of the match): no network call unless linked.
    trama_link.register(app, settings.home)

    # The weights of the order of importance of imported tags (and the model learned from the analyst's choices):
    # one file per installation, only what differs from the defaults.
    ranking_path = settings.home / "classifica.json"

    @app.get("/api/settings/ranking")
    def get_ranking_settings() -> dict[str, Any]:
        """The installation's own weights for the ranking (empty = the defaults, which the interface knows)."""
        try:
            data = json.loads(ranking_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    @app.put("/api/settings/ranking")
    def put_ranking_settings(body: dict[str, Any]) -> dict[str, Any]:
        if len(body) > 60 or not all(isinstance(v, (int, float, bool)) for v in body.values()):
            raise HTTPException(422, "Pesi non validi: servono solo numeri e interruttori")
        ranking_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = ranking_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(ranking_path)
        return body

    # -- outside tracking and event data ---------------------------------------
    @app.get("/api/external/providers")
    def external_providers() -> dict[str, Any]:
        from ..external.load import PROVIDERS
        from ..external.samples import SAMPLES

        return {
            "providers": [{"id": k, "label": v["label"], "files": [{"role": r, "label": label, "optional": r in v["optional"]}
                                                                  for r, label in v["files"].items()]} for k, v in PROVIDERS.items()],
            "samples": [{"id": k, "label": v["label"], "description": v["description"], "credit": v["credit"]}
                        for k, v in SAMPLES.items()],
        }

    @app.post("/api/projects/{project_id}/external/import", status_code=202)
    def external_import(project_id: str, body: ExternalImportIn) -> dict[str, Any]:
        """Queues the import (external/imports.py) and returns its job at once; the interface polls it."""
        from ..external import convert, imports
        from ..external.load import PROVIDERS, ExternalError, check_files

        project = store.get_project(project_id)
        files = {k: str(Path(v).expanduser()) for k, v in body.files.items() if v}
        try:
            check_files(body.provider, {k: Path(v) for k, v in files.items()})
            # The most common slip, told before reading for a minute: the kickoff is not marked yet.
            convert.period_starts(project["videos"], {1})
        except (ExternalError, convert.SyncError) as exc:
            raise HTTPException(422, str(exc)) from exc
        request = {"provider": body.provider, "files": files, "tracking": body.tracking, "events": body.events, "roster": body.roster}
        job = imports.create(store, project_id, "files", request, PROVIDERS[body.provider]["label"])
        jobs.enqueue_import(project_id, job["id"])
        return job

    @app.get("/api/projects/{project_id}/external/jobs")
    def external_jobs(project_id: str) -> list[dict[str, Any]]:
        from ..external import imports

        store.get_project(project_id, with_videos=False)
        return imports.list_jobs(store, project_id)

    @app.get("/api/projects/{project_id}/external/jobs/{job_id}")
    def external_job(project_id: str, job_id: str) -> dict[str, Any]:
        from ..external import imports

        return imports.get(store, project_id, job_id)

    @app.post("/api/projects/{project_id}/external/jobs/{job_id}/cancel")
    def external_job_cancel(project_id: str, job_id: str) -> dict[str, Any]:
        from ..external import imports

        job = imports.get(store, project_id, job_id)
        if job["status"] in ("pending", "running"):
            if not jobs.cancel_import(project_id, job_id) or job["status"] == "pending":
                # Not in the runner (or not started yet): nothing to wait for.
                imports.set_state(store, project_id, job_id, status="cancelled", error="Importazione annullata.")
        return imports.get(store, project_id, job_id)

    @app.post("/api/projects/{project_id}/external/jobs/{job_id}/retry", status_code=202)
    def external_job_retry(project_id: str, job_id: str) -> dict[str, Any]:
        """The same import again (after an error or a stop), as a new job."""
        from ..external import imports

        old = imports.get(store, project_id, job_id)
        if old["status"] in ("pending", "running"):
            return old
        job = imports.create(store, project_id, old["kind"], old["request"], old["label"])
        jobs.enqueue_import(project_id, job["id"])
        return job

    @app.post("/api/external/samples/{sample}", status_code=201)
    def external_sample(sample: str) -> dict[str, Any]:
        """Creates the sample's project at once and fills it with an import job: {project, job}."""
        from ..external import imports
        from ..external.samples import SAMPLES, new_sample_project

        if sample not in SAMPLES:
            raise HTTPException(404, "Partita di esempio non disponibile")
        project = new_sample_project(store, sample)
        job = imports.create(store, project["id"], "sample", {"sample": sample}, SAMPLES[sample]["label"])
        jobs.enqueue_import(project["id"], job["id"])
        return {"project": project, "job": job}

    # -- Sportscode / Hudl timelines (the analyst's own tags) --------------------
    @app.post("/api/projects/{project_id}/sportscode/parse")
    def sportscode_parse(project_id: str, body: SportscodeParseIn) -> dict[str, Any]:
        from ..external import sportscode

        store.get_project(project_id, with_videos=False)
        try:
            if body.path:
                return sportscode.parse_file(Path(body.path))
            if body.text:
                return sportscode.parse(body.text) | {"file": ""}
        except sportscode.SportscodeError as exc:
            raise HTTPException(422, str(exc)) from exc
        raise HTTPException(422, "Scegli il file XML di Sportscode")

    # How the club's Sportscode codes map onto the code window: one file per installation, so the next match maps by itself.
    sportscode_path = settings.home / "sportscode.json"

    @app.get("/api/settings/sportscode")
    def get_sportscode_map() -> dict[str, Any]:
        try:
            data = json.loads(sportscode_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    @app.put("/api/settings/sportscode")
    def put_sportscode_map(body: dict[str, Any]) -> dict[str, Any]:
        def flat(v: Any) -> bool:
            return isinstance(v, dict) and len(v) <= 4 and all(
                isinstance(k, str) and isinstance(x, (str, bool)) and (not isinstance(x, str) or len(x) <= 100) for k, x in v.items())

        def table(v: Any) -> bool:
            return isinstance(v, dict) and len(v) <= 5000 and all(isinstance(k, str) and len(k) <= 200 and flat(x) for k, x in v.items())

        # codes: code → target; labels / sides: the same shape for the files whose phases are labels; options: flat.
        valid = all(table(body.get(k, {})) for k in ("codes", "labels", "sides")) and flat(body.get("options", {}))
        if not valid or set(body) - {"codes", "labels", "sides", "options"}:
            raise HTTPException(422, "Abbinamenti non validi")
        sportscode_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = sportscode_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(sportscode_path)
        return body

    # -- opponent report (phase 5) ------------------------------------------
    reports = ReportStore(settings.home)
    opendata_cache = settings.home / "cache" / "opendata"

    def _season(season: int | None) -> int:
        if season is not None:
            return season
        from datetime import date

        today = date.today()
        return opendata.season_start((today.year, today.month))

    @app.get("/api/opendata/leagues")
    def opendata_leagues() -> dict[str, Any]:
        return {"leagues": [{"id": l.id, "name": l.name} for l in opendata.LEAGUES.values()], "season": _season(None)}

    @app.get("/api/opendata/{league}/teams")
    def opendata_teams(league: str, season: int | None = None) -> dict[str, Any]:
        if league not in opendata.LEAGUES:
            raise HTTPException(404, "Campionato non disponibile")
        try:
            return {"teams": opendata_form.teams(league, _season(season), opendata_cache)}
        except opendata.SourceError as exc:
            raise HTTPException(502, f"Dati aperti non raggiungibili (serve Internet la prima volta): {exc}") from exc

    @app.get("/api/opendata/{league}/form")
    def opendata_recent(league: str, team: str, season: int | None = None, n: int = Query(5, ge=1, le=10),
                        before: str | None = None) -> dict[str, Any]:
        if league not in opendata.LEAGUES:
            raise HTTPException(404, "Campionato non disponibile")
        try:
            return opendata_form.recent(league, _season(season), team, opendata_cache, n, before)
        except opendata.SourceError as exc:
            raise HTTPException(502, f"Dati aperti non raggiungibili (serve Internet la prima volta): {exc}") from exc

    def _project_season(project: dict[str, Any], season: int | None) -> int:
        if season is not None:
            return season
        if project.get("match_date"):
            y, m = (int(x) for x in project["match_date"][:7].split("-"))
            return opendata.season_start((y, m))
        return _season(None)

    @app.get("/api/projects/{project_id}/lineups/search")
    def lineups_search(project_id: str, league: str, season: int | None = None) -> dict[str, Any]:
        if league not in opendata.LEAGUES:
            raise HTTPException(404, "Campionato non disponibile")
        project = store.get_project(project_id)
        start = _project_season(project, season)
        try:
            found = opendata_lineups.candidates(league, start, project["home_name"], project["away_name"],
                                                project.get("match_date") or None, opendata_cache)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"Formazioni non raggiungibili (serve Internet): {exc}") from exc
        return {"league": league, "season": start, "matches": found, "source": "understat.com"}

    @app.post("/api/projects/{project_id}/lineups/import")
    def lineups_import(project_id: str, body: LineupImportIn) -> list[dict[str, Any]]:
        store.get_project(project_id)
        try:
            lu = opendata_lineups.import_lineup(body.match_id, body.swapped, opendata_cache)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"Formazioni non raggiungibili (serve Internet): {exc}") from exc
        players: list[dict[str, Any]] = []
        for side in ("home", "away"):
            roster = [{"number": None, "name": p["name"], "role": p["role"], "starter": p["starter"]} for p in lu[side]]
            players = store.replace_players(project_id, side, roster)
        store.update_project(project_id, {"fotmob_event": ""})   # new rosters: places to be read again
        return players

    # -- ESPN: line-ups, substitutions, minutes, logos ------------------------
    logos_dir = settings.home / "cache" / "loghi"

    @app.get("/api/espn/leagues")
    def espn_leagues() -> list[dict[str, str]]:
        return [{"id": k, "name": v[1]} for k, v in espn.LEAGUES.items()]

    @app.get("/api/espn/team-squad")
    def espn_team_squad(league: str, team: str, before: str | None = None) -> dict[str, Any]:
        """Squad bio and season figures, coach, colour and next match of a team (team report, section 1-2)."""
        from ..opendata import squad as opendata_squad

        if league not in espn.LEAGUES:
            raise HTTPException(404, "Competizione non disponibile")
        try:
            return opendata_squad.team_squad(league, team, before, opendata_cache, logos_dir)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile o squadra non trovata: {exc}") from exc

    @app.get("/api/espn/team-form")
    def espn_team_form(league: str, team: str, before: str | None = None) -> dict[str, Any]:
        """The team's last 5 matches with box scores, formations, squad minutes and logo (for the report)."""
        if league not in espn.LEAGUES:
            raise HTTPException(404, "Competizione non disponibile")
        try:
            form = espn.team_form(league, team, before, opendata_cache, logos_dir)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile o squadra non trovata: {exc}") from exc
        form["sources"] = ["ESPN"]
        form.setdefault("warnings", [])
        # xG, xG against and PPDA from Understat, for the leagues it covers.
        if league in opendata.LEAGUES and form.get("matches"):
            from ..opendata import understat
            from ..opendata.names import best_match

            try:
                y, m = (int(x) for x in form["matches"][0]["date"][:7].split("-"))
                xg, _ = understat.league_data(league, opendata.season_start((y, m)), opendata_cache)
                name = best_match(form["team"], list(xg))
                if name:
                    by_date = {r["date"]: r for r in xg[name]}
                    for match in form["matches"]:
                        row = by_date.get(match["date"])
                        if row:
                            match.update(xg=row["xg"], xga=row["xga"], ppda=row["ppda"])
                    form["sources"].append("Understat")
            except (opendata.SourceError, ValueError, KeyError):
                form["warnings"].append("xG e PPDA non disponibili: Understat non raggiungibile.")
        return form

    @app.post("/api/espn/guess")
    def espn_guess(body: VideoGuessIn) -> dict[str, Any]:
        """The match a video file is about (teams, date, competition, colours), read from its name."""
        path = Path(body.path).expanduser()
        try:
            info = media.probe(path)
        except media.MediaError as exc:
            raise HTTPException(422, str(exc)) from exc
        try:
            guess = espn.guess_from_name(path.name, opendata_cache)
        except (opendata.SourceError, ValueError) as exc:
            guess = {"date": None, "matches": [], "error": f"ESPN non raggiungibile: {exc}"}
        return guess | {"duration": info.duration, "file_name": path.name}

    @app.get("/api/projects/{project_id}/espn/search")
    def espn_search(project_id: str, league: str) -> dict[str, Any]:
        if league not in espn.LEAGUES:
            raise HTTPException(404, "Competizione non disponibile")
        project = store.get_project(project_id, with_videos=False)
        try:
            found = espn.candidates(league, project["home_name"], project["away_name"], project.get("match_date") or None, opendata_cache)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile (serve Internet): {exc}") from exc
        return {"league": league, "matches": found, "source": "espn.com"}

    @app.post("/api/projects/{project_id}/espn/import")
    def espn_import(project_id: str, body: EspnImportIn) -> dict[str, Any]:
        """Both rosters (numbers, roles, starters, bench, minutes) and the team logos; the match is remembered."""
        store.get_project(project_id, with_videos=False)
        try:
            lu = espn.lineup(espn.summary(body.league, body.event_id, opendata_cache))
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile (serve Internet): {exc}") from exc
        if body.swapped:
            lu = {"home": lu["away"], "away": lu["home"]}
        players: list[dict[str, Any]] = []
        for side in ("home", "away"):
            players = store.replace_players(project_id, side, lu[side]["players"])
        changes = {"espn_league": body.league, "espn_event": body.event_id,
                   "home_formation": lu["home"]["formation"], "away_formation": lu["away"]["formation"],
                   # New rosters: the places on the pitch are read again from FotMob's saved copy.
                   "fotmob_event": "",
                   "formation_sources": json.dumps({side: {"espn": lu[side]["formation"]} for side in ("home", "away")})}
        for side in ("home", "away"):
            try:
                changes[f"{side}_logo"] = espn.logo(lu[side]["team_id"], lu[side]["logo"], logos_dir)
            except opendata.SourceError:
                pass   # no logo: the colour dot stays
        project = store.update_project(project_id, changes)
        return {"project": project, "players": players,
                "formations": {side: lu[side]["formation"] for side in ("home", "away")}}

    @app.post("/api/projects/{project_id}/espn/formations")
    def espn_formations(project_id: str) -> dict[str, Any]:
        """Formations and positions for rosters imported before they were kept: nothing else in the roster changes."""
        project = store.get_project(project_id, with_videos=False)
        if not project.get("espn_event"):
            raise HTTPException(409, "Questa gara non è collegata a una partita ESPN")
        try:
            doc = espn.summary(project["espn_league"], project["espn_event"], opendata_cache)
            lu = espn.lineup(doc)
            home = espn.home_team(doc)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile (serve Internet): {exc}") from exc
        if similarity(project["home_name"], home["name"]) < similarity(project["away_name"], home["name"]):
            lu = {"home": lu["away"], "away": lu["home"]}
        for side in ("home", "away"):
            store.fill_positions(project_id, side, {p["name"]: p["pos"] for p in lu[side]["players"] if p["pos"]})
        changes = {f"{side}_formation": lu[side]["formation"] for side in ("home", "away")}
        changes["formation_sources"] = json.dumps({side: {"espn": lu[side]["formation"]} for side in ("home", "away")})
        updated = store.update_project(project_id, changes)
        return {"project": updated, "players": store.list_players(project_id)}

    # Matches whose FotMob search failed (no network, service blocked): monotonic time before which it is not tried again.
    fotmob_retry_after: dict[str, float] = {}
    app.state.fotmob_retry_after = fotmob_retry_after

    def _fotmob_doc(project: dict[str, Any]) -> tuple[dict[str, Any], bool]:
        """The saved FotMob match, and whether FotMob lists the teams the other way round from the project."""
        doc = fotmob.details(project["fotmob_event"], opendata_cache)
        lu = fotmob.lineup(doc)
        straight = min(similarity(project["home_name"], lu["home"]["team"]), similarity(project["away_name"], lu["away"]["team"]))
        crossed = min(similarity(project["home_name"], lu["away"]["team"]), similarity(project["away_name"], lu["home"]["team"]))
        return doc, crossed > straight

    @app.post("/api/projects/{project_id}/fotmob/lineup")
    def fotmob_lineup(project_id: str) -> dict[str, Any]:
        """Formations and starters' places from FotMob, once per match: what is found stays in the project."""
        project = store.get_project(project_id, with_videos=False)
        day = project.get("match_date") or ""
        if project.get("fotmob_event") or not day:
            return {"project": store.get_project(project_id), "players": store.list_players(project_id)}
        if time.monotonic() < fotmob_retry_after.get(project_id, 0.0):
            # It did not answer a moment ago: the page asks at every opening of Analisi, FotMob is asked again later.
            return {"project": store.get_project(project_id), "players": store.list_players(project_id), "unavailable": True}
        try:
            match = fotmob.find_match(project["home_name"], project["away_name"], day, opendata_cache)
            if not match:
                # Not on FotMob: do not ask again at every opening.
                return {"project": store.update_project(project_id, {"fotmob_event": "none"}), "players": store.list_players(project_id)}
            project = {**project, "fotmob_event": match["id"]}
            doc, swapped = _fotmob_doc(project)
            lu = fotmob.lineup(doc)
        except (opendata.SourceError, ValueError, KeyError, TypeError) as exc:
            # An optional second source (the match stays on ESPN and the roles): not an error for the page, which
            # would show it in the console at every opening. One line in the log, and no new attempt for a while.
            fotmob_retry_after[project_id] = time.monotonic() + FOTMOB_RETRY_S
            log.warning("FotMob non raggiungibile per la gara %s (riprovo tra %d minuti): %s", project_id, FOTMOB_RETRY_S // 60, exc)
            return {"project": store.get_project(project_id), "players": store.list_players(project_id), "unavailable": True}
        fotmob_retry_after.pop(project_id, None)
        if swapped:
            lu = {"home": lu["away"], "away": lu["home"]}
        players = store.list_players(project_id)
        try:
            sources = json.loads(project.get("formation_sources") or "{}")
        except ValueError:
            sources = {}
        changes: dict[str, Any] = {"fotmob_event": match["id"]}
        for side in ("home", "away"):
            roster = [p for p in players if p["team"] == side]
            places = fotmob.places(roster, lu[side]["starters"])
            store.set_places(project_id, places)
            known = sources.get(side) or ({"espn": project[f"{side}_formation"]} if project.get(f"{side}_formation") else {})
            formation = lu[side]["formation"]
            if formation:
                sources[side] = {**known, "fotmob": formation}
                # FotMob's formation goes with its places; without all eleven the one already there stays.
                if len(places) == sum(1 for p in roster if p["starter"]) or not project.get(f"{side}_formation"):
                    changes[f"{side}_formation"] = formation
            elif known:
                sources[side] = known
        changes["formation_sources"] = json.dumps(sources)
        return {"project": store.update_project(project_id, changes), "players": store.list_players(project_id)}

    @app.get("/api/projects/{project_id}/fotmob/events")
    def fotmob_events(project_id: str) -> dict[str, Any]:
        """Substitutions from FotMob's saved copy, for a match not linked to ESPN."""
        project = store.get_project(project_id, with_videos=False)
        if not project.get("fotmob_event") or project["fotmob_event"] == "none":
            return {"events": []}
        try:
            doc, swapped = _fotmob_doc(project)
        except (opendata.SourceError, ValueError, KeyError, TypeError) as exc:
            raise HTTPException(502, f"FotMob non raggiungibile: {exc}") from exc
        events = fotmob.substitutions(doc)
        if swapped:
            for e in events:
                e["side"] = "away" if e["side"] == "home" else "home"
        return {"events": events}

    @app.get("/api/projects/{project_id}/espn/match-events")
    def espn_match_events(project_id: str) -> dict[str, Any]:
        """The linked ESPN match's goals, cards, substitutions, shots, corners and offsides, by the project's sides."""
        from ..opendata.names import similarity

        project = store.get_project(project_id, with_videos=False)
        if not project.get("espn_event"):
            return {"events": [], "linked": False}
        try:
            doc = espn.summary(project["espn_league"], project["espn_event"], opendata_cache)
            home = espn.home_team(doc)
            events = espn.match_events(doc, home)
        except (opendata.SourceError, ValueError, KeyError, TypeError, AttributeError) as exc:
            raise HTTPException(502, f"Cronaca ESPN non disponibile: {exc}") from exc
        swapped = similarity(project["home_name"], home["name"]) < similarity(project["away_name"], home["name"])
        if swapped:
            for e in events:
                e["side"] = {"home": "away", "away": "home"}.get(e["side"], "")
        return {"events": events, "linked": True}

    @app.get("/api/logos/{name}")
    def team_logo(name: str) -> FileResponse:
        if not re.fullmatch(r"espn-\d+\.png", name) or not (logos_dir / name).is_file():
            raise HTTPException(404, "Logo non trovato")
        return FileResponse(logos_dir / name, media_type="image/png", headers={"Cache-Control": "max-age=604800"})

    @app.get("/api/settings/claude")
    def claude_status() -> dict[str, Any]:
        return claude.key_status(settings.home)

    @app.put("/api/settings/claude")
    def claude_set_key(body: ClaudeKeyIn) -> dict[str, Any]:
        claude.set_key(settings.home, body.api_key)
        return claude.key_status(settings.home)

    @app.delete("/api/settings/claude")
    def claude_remove_key() -> dict[str, Any]:
        claude.set_key(settings.home, None)
        return claude.key_status(settings.home)

    @app.get("/api/reports")
    def list_reports() -> list[dict[str, Any]]:
        return reports.list()

    @app.post("/api/reports", status_code=201)
    def create_report(body: dict[str, Any]) -> dict[str, Any]:
        return reports.save(None, body)

    def _report(report_id: str) -> dict[str, Any]:
        try:
            return reports.get(report_id)
        except KeyError as exc:
            raise HTTPException(404, "Report non trovato") from exc

    @app.get("/api/reports/{report_id}")
    def get_report(report_id: str) -> dict[str, Any]:
        return _report(report_id)

    @app.put("/api/reports/{report_id}")
    def put_report(report_id: str, body: dict[str, Any]) -> dict[str, Any]:
        _report(report_id)
        return reports.save(report_id, body)

    @app.delete("/api/reports/{report_id}", status_code=204)
    def delete_report(report_id: str) -> None:
        try:
            reports.delete(report_id)
        except KeyError as exc:
            raise HTTPException(404, "Report non trovato") from exc

    @app.post("/api/reports/{report_id}/summary")
    def report_summary(report_id: str, body: SummaryIn) -> dict[str, Any]:
        _report(report_id)
        try:
            return claude.summarize(settings.home, body.facts)
        except claude.ClaudeError as exc:
            raise HTTPException(502, str(exc)) from exc

    @app.post("/api/reports/{report_id}/pdf")
    def report_pdf_export(report_id: str, body: PdfIn) -> FileResponse:
        _report(report_id)
        try:
            result = report_pdf.build_pdf(body.blocks, reports.pdf_path(report_id), body.title, body.footer, max_pages=body.max_pages)
        except report_pdf.PdfError as exc:
            raise HTTPException(422, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 - anything else from ReportLab: still a clear answer, not a 500
            detail = str(exc).strip() or type(exc).__name__
            raise HTTPException(422, f"PDF non creato: {detail}") from exc
        name = re.sub(r"[^\w.\- ]+", "_", body.file_name) or "report.pdf"
        headers = {}
        if result.warning:
            # Headers are ASCII: the Italian text goes URL-encoded (decodeURIComponent in the interface).
            headers["X-Trama-Warning"] = quote(result.warning, safe="")
            headers["Access-Control-Expose-Headers"] = "X-Trama-Warning"
        return FileResponse(result.path, media_type="application/pdf", filename=name, headers=headers)

    @app.post("/api/reports/{report_id}/preview")
    def report_preview(report_id: str, body: PdfIn) -> dict[str, Any]:
        """Builds the PDF behind the preview: page count and where the blocks with a "ref" were drawn."""
        _report(report_id)
        if not report_pdf.can_render():
            raise HTTPException(501, "Anteprima a pagine non disponibile: manca la libreria pypdfium2")
        try:
            result = report_pdf.build_pdf(body.blocks, reports.preview_path(report_id), body.title, body.footer)
        except report_pdf.PdfError as exc:
            raise HTTPException(422, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 - as the export
            raise HTTPException(422, f"PDF non creato: {str(exc).strip() or type(exc).__name__}") from exc
        return {"pages": result.pages, "marks": result.marks, "version": secrets.token_hex(4)}

    @app.get("/api/reports/{report_id}/preview/{page}")
    def report_preview_page(report_id: str, page: int, width: int = Query(default=1240, ge=200, le=2400)) -> Response:
        """A page of the preview PDF as a PNG."""
        _report(report_id)
        try:
            png = report_pdf.render_page(reports.preview_path(report_id), page, width)
        except (KeyError, FileNotFoundError) as exc:
            raise HTTPException(404, "Pagina non trovata") from exc
        except report_pdf.PdfPreviewUnavailable as exc:
            raise HTTPException(501, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 - a PDF being replaced, a broken file
            raise HTTPException(422, f"Pagina non disegnata: {str(exc).strip() or type(exc).__name__}") from exc
        return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})

    # -- local files -------------------------------------------------------
    @app.get("/api/fs")
    def browse(path: str | None = Query(default=None), kind: Literal["video", "data"] = "video") -> dict[str, Any]:
        try:
            return fs.list_dir(path, kind, settings.home)
        except FileNotFoundError as exc:
            raise HTTPException(404, f"Cartella non trovata: {exc}") from exc
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc

    if settings.static_dir:
        app.mount("/", AppFiles(directory=settings.static_dir, html=True), name="app")

    return app
