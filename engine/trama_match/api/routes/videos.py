"""The match's videos: adding, parts, proxy and streaming."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

from ... import media
from ...store import PARTS
from ..context import Context
from ..models import VideoIn, VideoPatch, VideoRelinkIn


def register(app: FastAPI, ctx: Context) -> None:
    store = ctx.store
    jobs = ctx.jobs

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
        jobs.enqueue_poster(project_id)
        return video

    @app.patch("/api/projects/{project_id}/videos/{video_id}")
    def update_video(project_id: str, video_id: str, body: VideoPatch) -> dict[str, Any]:
        changes = body.model_dump(exclude_unset=True)
        for key in ("part", "position"):
            if key in changes and changes[key] is None:
                raise HTTPException(422, f"Valore mancante: {key}")
        if "part" in changes and changes["part"] not in PARTS:
            raise HTTPException(422, f"Parte di gara non valida: {changes['part']}")
        video = store.update_video(project_id, video_id, changes)
        if changes.keys() & {"part", "position", "kickoff_offset"}:
            jobs.enqueue_poster(project_id)   # the first video or its kickoff may have changed
        return video

    @app.post("/api/projects/{project_id}/videos/{video_id}/relink")
    def relink_video(project_id: str, video_id: str, body: VideoRelinkIn) -> dict[str, Any]:
        """The same video at another path: a moved file, or a match imported from an archive (F8)."""
        store.get_video(project_id, video_id)
        path = Path(body.path).expanduser()
        try:
            info = media.probe(path)
        except media.MediaError as exc:
            raise HTTPException(422, str(exc)) from exc
        video = store.relink_video(project_id, video_id, path.resolve(), info)
        if not info.playable:
            jobs.enqueue_proxy(project_id, video_id)
            video = store.get_video(project_id, video_id)
        jobs.enqueue_poster(project_id)
        return video

    @app.delete("/api/projects/{project_id}/videos/{video_id}", status_code=204)
    def delete_video(project_id: str, video_id: str) -> None:
        store.delete_video(project_id, video_id)
        jobs.enqueue_poster(project_id)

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
