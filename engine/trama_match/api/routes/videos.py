"""The match's videos: adding, parts, proxy and streaming."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

from ... import media
from ...store import PARTS
from ..context import Context
from ..models import PathIn, VideoIn, VideoPatch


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
    def relink_video(project_id: str, video_id: str, body: PathIn) -> dict[str, Any]:
        """«Trova il file…»: the same video in a new place. Accepted only if it lasts as long as the one of the match
        (within 1 s); then the other missing videos of the match with their file in the same folder follow by themselves."""
        video = store.get_video(project_id, video_id)
        path = Path(body.path).expanduser()
        try:
            info = media.probe(path)
        except media.MediaError as exc:
            raise HTTPException(422, str(exc)) from exc
        if not media.same_duration(video["duration"], info.duration):
            raise HTTPException(422, f"Questo video dura {media.clock(info.duration)}, quello della gara "
                                     f"{media.clock(video['duration'])}: è un altro file?")
        path = path.resolve()
        relinked = [_relink(project_id, video_id, path, info)]
        project = store.get_project(project_id)
        for other in project["videos"] + project["clips"]:
            if other["id"] == video_id or not other["missing"]:
                continue
            candidate = path.parent / Path(other["path"]).name
            if not candidate.is_file():
                continue
            try:
                found = media.probe(candidate)
            except media.MediaError:
                continue
            if media.same_duration(other["duration"], found.duration):
                relinked.append(_relink(project_id, other["id"], candidate.resolve(), found))
        jobs.enqueue_poster(project_id)
        return {"video": relinked[0], "relinked": relinked}

    def _relink(project_id: str, video_id: str, path: Path, info: media.ProbeResult) -> dict[str, Any]:
        video = store.relink_video(project_id, video_id, path, info)
        if video["proxy_status"] == "pending":
            jobs.enqueue_proxy(project_id, video_id)
            video = store.get_video(project_id, video_id)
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
