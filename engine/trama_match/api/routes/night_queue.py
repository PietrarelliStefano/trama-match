"""The night queue of several matches (F7, night_queue.py): list, add, order, start and stop."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, HTTPException

from ...night_queue import QueueError
from ..context import Context
from ..models import QueueBatchIn, QueueItemIn, QueueOrderIn


def register(app: FastAPI, ctx: Context) -> None:
    def queue():
        if ctx.jobs.queue is None:
            raise HTTPException(503, "Coda non disponibile")
        return ctx.jobs.queue

    def refused(exc: QueueError) -> HTTPException:
        return HTTPException(409, str(exc))

    @app.get("/api/queue")
    def queue_state() -> dict[str, Any]:
        return queue().state()

    @app.post("/api/queue/items", status_code=201)
    def queue_add(body: QueueItemIn) -> dict[str, Any]:
        try:
            queue().add(body.project_id, body.kind, body.target)
        except QueueError as exc:
            raise refused(exc) from exc
        return queue().state()

    @app.get("/api/queue/candidates")
    def queue_candidates() -> list[dict[str, Any]]:
        """The matches with pre-analyses still to do, for «Più gare…»."""
        return queue().candidates()

    @app.post("/api/queue/batch", status_code=201)
    def queue_batch(body: QueueBatchIn) -> dict[str, Any]:
        if not ctx.jobs.models_installed():
            raise HTTPException(409, "Modelli AI non installati: esegui scripts/install-ai.sh dalla cartella di Trama Match")
        queue().add_analyses(body.project_ids)
        return queue().state()

    @app.delete("/api/queue/items/{item_id}")
    def queue_remove(item_id: str) -> dict[str, Any]:
        try:
            queue().remove(item_id)
        except QueueError as exc:
            raise refused(exc) from exc
        return queue().state()

    @app.put("/api/queue/order")
    def queue_order(body: QueueOrderIn) -> dict[str, Any]:
        try:
            queue().reorder(body.ids)
        except QueueError as exc:
            raise refused(exc) from exc
        return queue().state()

    @app.post("/api/queue/start")
    def queue_start() -> dict[str, Any]:
        try:
            return queue().start()
        except QueueError as exc:
            raise refused(exc) from exc

    @app.post("/api/queue/stop")
    def queue_stop() -> dict[str, Any]:
        return queue().stop()

    @app.post("/api/queue/clear")
    def queue_clear() -> dict[str, Any]:
        """Takes the finished jobs out of the list (the matches keep their results)."""
        queue().clear_finished()
        return queue().state()

    @app.post("/api/queue/seen")
    def queue_seen() -> dict[str, Any]:
        """The morning summary has been read: Gare stops showing it."""
        queue().mark_seen()
        return queue().state()
