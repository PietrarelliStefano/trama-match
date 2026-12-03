"""The night queue (F7, night_queue.py): pre-analyses of several matches, in the analyst's order."""

from __future__ import annotations

import time
from typing import Any

from fastapi import FastAPI, HTTPException

from ...store import EXTERNAL_PART, PART_LABELS, NotFound
from ..context import Context
from ..models import QueueAddIn, QueueOrderIn


def register(app: FastAPI, ctx: Context) -> None:
    store = ctx.store
    jobs = ctx.jobs

    def _models_installed() -> bool:
        from ...vision import models as vision_models

        return bool(vision_models.describe(ctx.settings.home)["installed"])

    def _others() -> list[dict[str, Any]]:
        """What runs before the queue: proxies, exports and imports the analyst is waiting for now."""
        names: dict[str, str] = {}

        def name(project_id: str) -> str:
            if project_id not in names:
                try:
                    names[project_id] = store.get_project(project_id, with_videos=False)["name"]
                except NotFound:
                    names[project_id] = ""
            return names[project_id]

        with jobs._lock:   # noqa: SLF001 - the runner's own bookkeeping, read under its lock
            proxies = list(jobs._queued)
            exports = list(jobs._exports)
            imports = list(jobs._imports)
        out = [{"kind": "proxy", "label": "Preparazione del video", "project_id": p, "project_name": name(p)} for p, _ in proxies]
        out += [{"kind": "export", "label": "Export", "project_id": p, "project_name": name(p)} for p, _ in exports]
        out += [{"kind": "import", "label": "Importazione dei dati", "project_id": p, "project_name": name(p)} for p, _ in imports]
        return [o for o in out if o["project_name"]]

    @app.get("/api/queue")
    def get_queue() -> dict[str, Any]:
        jobs._prune_queue()   # noqa: SLF001 - matches deleted, videos taken away
        snap = jobs.queue.snapshot()
        items = []
        for n, item in enumerate(snap["items"], 1):
            try:
                project = store.get_project(item["project_id"], with_videos=False)
                video = store.get_video(item["project_id"], item["video_id"])
                state = store.get_analysis(item["project_id"], item["video_id"]) or {}
            except NotFound:
                continue
            running = snap["running"] == item["id"]
            started = jobs.queue.started_at(item["id"]) if running else None
            items.append({
                "id": item["id"], "position": n, "project_id": item["project_id"], "project_name": project["name"],
                "video_id": item["video_id"], "video_name": video["file_name"], "part": PART_LABELS.get(video["part"], video["part"]),
                "duration": video["duration"], "added_at": item["added_at"],
                "status": "running" if running else "waiting",
                "progress": float(state.get("progress") or 0) if running else 0.0,
                "elapsed_s": round(time.monotonic() - started, 1) if started is not None else None,
            })
        return {"items": items, "paused": snap["paused"], "pause_reason": snap["pause_reason"],
                "awake": jobs.caffeinate.active, "summary": snap["summary"], "others": _others()}

    @app.get("/api/queue/candidates")
    def queue_candidates() -> list[dict[str, Any]]:
        """Matches with videos whose pre-analysis is not done nor queued: what «Aggiungi gare…» offers."""
        out = []
        for summary in store.list_projects():
            try:
                project = store.get_project(summary["id"])
            except NotFound:
                continue
            todo = [v for v in project["videos"] if v["part"] != EXTERNAL_PART and _to_analyse(project["id"], v["id"])]
            if todo:
                out.append({"project_id": project["id"], "name": project["name"], "match_date": project["match_date"],
                            "competition": project["competition"], "videos": len(todo),
                            "duration": round(sum(v["duration"] for v in todo), 1),
                            "missing": sum(1 for v in todo if v["missing"] and not v["ready"])})
        return out

    def _to_analyse(project_id: str, video_id: str) -> bool:
        state = store.get_analysis(project_id, video_id)
        return state is None or state["status"] not in ("done", "pending", "running")

    @app.post("/api/queue/items", status_code=201)
    def add_to_queue(body: QueueAddIn) -> dict[str, Any]:
        if not _models_installed():
            raise HTTPException(409, "Modelli AI non installati: esegui scripts/install-ai.sh dalla cartella di Trama Match")
        added = 0
        for project_id in body.project_ids:
            project = store.get_project(project_id)
            for video in project["videos"]:
                if video["part"] != EXTERNAL_PART and _to_analyse(project_id, video["id"]):
                    added += int(jobs.enqueue_analysis(project_id, video["id"]))
        return {"added": added, **get_queue()}

    @app.delete("/api/queue/items/{item_id}", status_code=204)
    def remove_from_queue(item_id: str) -> None:
        if not jobs.remove_from_queue(item_id):
            raise HTTPException(404, "Questo lavoro non è più in coda")

    @app.put("/api/queue/order")
    def reorder_queue(body: QueueOrderIn) -> dict[str, Any]:
        jobs.reorder_queue(body.ids)
        return get_queue()

    @app.post("/api/queue/pause")
    def pause_queue() -> dict[str, Any]:
        jobs.pause_queue()
        return get_queue()

    @app.post("/api/queue/start")
    def start_queue() -> dict[str, Any]:
        jobs.start_queue()
        return get_queue()

    @app.post("/api/queue/summary/seen", status_code=204)
    def summary_seen() -> None:
        jobs.queue.mark_seen()

    @app.delete("/api/queue/summary", status_code=204)
    def clear_summary() -> None:
        jobs.queue.clear_summary()
