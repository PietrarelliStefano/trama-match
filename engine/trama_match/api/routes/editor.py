"""Editor: montages (sequences), point tracking, player boxes and masks, the pitch in 3D."""

from __future__ import annotations

import bisect
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import Response

from ..context import Context
from ..models import SequenceIn, SequencePatch, TrackIn


def register(app: FastAPI, ctx: Context) -> None:
    settings = ctx.settings
    store = ctx.store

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
        from ...vision import pointtrack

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

    @app.get("/api/projects/{project_id}/videos/{video_id}/ball-path")
    def ball_path(project_id: str, video_id: str, start: float = Query(ge=0), end: float = Query(ge=0)) -> dict[str, Any]:
        """Where the ball is across the picture, for a vertical window that follows it (F6)."""
        from ...vision import pointtrack

        store.get_video(project_id, video_id)
        if end - start < 0.05:
            raise HTTPException(422, "L'intervallo è troppo corto")
        analysis = store.analysis_path(project_id, video_id)
        if not analysis.is_file():
            return {"available": False, "keys": [], "cuts": []}
        return {"available": True, **pointtrack.ball_path(analysis, start, end)}

    @app.get("/api/projects/{project_id}/videos/{video_id}/player-boxes")
    def player_boxes(project_id: str, video_id: str, start: float = Query(ge=0), end: float = Query(ge=0)) -> dict[str, Any]:
        """Where people are in a stretch of video, for keeping them in front of the graphics."""
        from ...vision import playermask, pointtrack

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

        from ...vision import frontmask, ground, playermask, playershape, pointtrack
        from ...vision.frames import read_frames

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
        from ...vision import ground, playermask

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
