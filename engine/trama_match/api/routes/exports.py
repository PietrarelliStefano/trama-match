"""Exports of montages and clips."""

from __future__ import annotations

import base64
import binascii
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse

from ...config import Settings
from ..context import Context
from ...reports import MAX_MOMENTS, MOMENT_ID
from ..models import ExportIn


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


def register(app: FastAPI, ctx: Context) -> None:
    settings = ctx.settings
    store = ctx.store
    jobs = ctx.jobs

    # -- exports -----------------------------------------------------------
    def _prune(root: Path, age: float = 86400, keep: frozenset[str] = frozenset()) -> None:
        """Removes the work folders older than a day (a crash or ⌘Q during an export leaves them behind),
        except those in `keep` (exports waiting for the night queue)."""
        if not root.is_dir():
            return
        now = time.time()
        for old in root.iterdir():
            if old.name in keep:
                continue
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

    @app.get("/api/exports")
    def all_exports(recent_s: float = Query(3600, ge=0, le=7 * 86400)) -> list[dict[str, Any]]:
        """Exports of every match not over yet, plus those over in the last `recent_s` seconds (A1: the job centre
        shows an export left running on another match)."""
        return [{**job, "step": jobs.export_step(job["project_id"], job["id"]) if job["status"] == "running" else ""}
                for job in store.recent_exports(recent_s)]

    @app.post("/api/projects/{project_id}/exports/{export_id}/cancel")
    def cancel_export(project_id: str, export_id: str) -> dict[str, Any]:
        """«Annulla»: stops the export queued or running. Nothing of it stays in the destination folder."""
        job = store.get_export(project_id, export_id)
        if job["status"] == "queued":
            # Still waiting for the night queue: out of it, and its graphics go.
            store.set_export_state(project_id, export_id, status="cancelled", error="")
            if jobs.queue is not None:
                jobs.queue.forget_export(project_id, export_id)
            shutil.rmtree(store.cache_dir(project_id) / "export" / export_id, ignore_errors=True)
            return {**store.get_export(project_id, export_id), "step": ""}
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
            for overlay in [*item.overlays, *item.under, *item.post]:
                if overlay.file not in body.files and not (layers and (layers / overlay.file).is_file()):
                    raise HTTPException(422, f"Grafica mancante: {overlay.file}")
        if body.report is not None:
            # Checked now, so that a refused moment is said in the window and not after the render.
            try:
                report = ctx.reports.get(body.report.report_id)
            except KeyError as exc:
                raise HTTPException(422, "Report non trovato") from exc
            if (body.report.moment is None) == (body.report.clip is None):
                raise HTTPException(422, "Dì se l'immagine è un momento chiave o una clip")
            if body.report.clip is not None:
                if body.mode != "still":
                    raise HTTPException(422, "L'immagine di una clip è un fermo")
            else:
                mid = body.report.moment.get("id")
                if not isinstance(mid, str) or not MOMENT_ID.fullmatch(mid) or body.report.moment.get("still") != f"moment-{mid}-fermo.jpg":
                    raise HTTPException(422, "Momento non valido")
                if len(report["moments"]) >= MAX_MOMENTS:
                    raise HTTPException(422, f"Il report ha già {MAX_MOMENTS} momenti chiave: togline uno prima")
        default_folder = default_export_folder(settings, project["name"])
        folder = Path(body.folder).expanduser() if body.folder else default_folder
        # A moment for a report is written to the report, not to a folder.
        problem = export_folder_problem(folder, default_folder) if body.report is None else ""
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
        _prune(exports_root, keep=frozenset(j["id"] for j in store.list_exports(project_id) if j["status"] == "queued"))
        plan = body.model_dump(exclude={"files", "folder", "layers", "queue"})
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
        if body.queue and jobs.queue is not None:
            # Waits for the night queue: its graphics stay in the work folder meanwhile.
            store.set_export_state(project_id, job["id"], status="queued", progress=0)
            jobs.queue.add(project_id, "export", job["id"])
            return {**store.get_export(project_id, job["id"]), "step": ""}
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
        return FileResponse(path, media_type="image/png" if path.suffix == ".png" else "video/mp4", filename=path.name)

    @app.post("/api/projects/{project_id}/exports/{export_id}/reveal", status_code=204)
    def reveal_export(project_id: str, export_id: str) -> None:
        """Show the exported file in Finder (macOS only)."""
        job = store.get_export(project_id, export_id)
        target = job["outputs"][0] if job["outputs"] else job["folder"]
        if sys.platform != "darwin":
            raise HTTPException(501, f"Apri la cartella: {os.path.dirname(target)}")
        subprocess.Popen(["open", "-R", target])
