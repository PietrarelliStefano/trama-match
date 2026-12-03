"""Analysis: the analyst's tags and the AI pre-analysis."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

from ..context import Context
from ..models import EventBatch, TeamMapIn


def register(app: FastAPI, ctx: Context) -> None:
    settings = ctx.settings
    store = ctx.store
    jobs = ctx.jobs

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

    # -- AI pre-analysis ---------------------------------------------------
    @app.get("/api/ai/status")
    def ai_status() -> dict[str, Any]:
        from ...vision import models as vision_models

        return vision_models.describe(settings.home)

    @app.post("/api/projects/{project_id}/videos/{video_id}/analysis", status_code=202)
    def start_analysis(project_id: str, video_id: str) -> dict[str, Any] | None:
        from ...vision import models as vision_models

        if not vision_models.describe(settings.home)["installed"]:
            raise HTTPException(409, "Modelli AI non installati: esegui scripts/install-ai.sh dalla cartella di Trama Match")
        current = store.get_analysis(project_id, video_id)
        if not (current and current["status"] in ("pending", "running")):
            jobs.enqueue_analysis(project_id, video_id)   # at the end of the night queue (F7)
        state = store.get_analysis(project_id, video_id)
        # Where it is in the queue (1 = running or next): the interface says «In coda: 3ª».
        return {**state, "queue_position": jobs.queue_position(project_id, video_id)} if state else None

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
        from ...vision import relink

        if ((current["stats"] or {}).get("relinked") or {}).get("version") != relink.VERSION:
            jobs.enqueue_relink(project_id, video_id)
        return current
