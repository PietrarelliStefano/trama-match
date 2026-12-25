"""Matches (gare): the match itself, its rosters and the local file browser."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse

from ... import fs, poster, transfer
from ..context import Context
from ..models import MatchExportIn, PathIn, ProjectIn, ProjectPatch, RosterIn
from .exports import export_folder_problem


def default_transfer_folder() -> Path:
    """Where «Esporta la gara…» writes by default: the Desktop (the home without one)."""
    desktop = Path.home() / "Desktop"
    return desktop if desktop.is_dir() else Path.home()


def register(app: FastAPI, ctx: Context) -> None:
    settings = ctx.settings
    store = ctx.store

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

    @app.get("/api/projects/{project_id}/poster")
    def project_poster(project_id: str) -> FileResponse:
        """The picture on the match's card (poster.py); the list gives `poster` to put in the address."""
        path = poster.poster_path(store, project_id)
        if not path.is_file():
            raise HTTPException(404, "Nessuna anteprima per questa gara")
        return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-cache"})

    @app.patch("/api/projects/{project_id}")
    def update_project(project_id: str, body: ProjectPatch) -> dict[str, Any]:
        changes = body.model_dump(exclude_unset=True)
        if changes.keys() & {"match_date", "home_name", "away_name"}:
            before = store.get_project(project_id, with_videos=False)
            if before.get("fotmob_event") == "none" and any(changes.get(k, before.get(k)) != before.get(k)
                                                            for k in ("match_date", "home_name", "away_name")):
                changes["fotmob_event"] = ""   # not found with the old date or names: worth asking again
        return store.update_project(project_id, changes)

    @app.delete("/api/projects/{project_id}", status_code=204)
    def delete_project(project_id: str) -> None:
        store.delete_project(project_id)

    # -- export and import of a whole match (F8, transfer.py) ------------------
    @app.get("/api/match-files/folder")
    def transfer_folder() -> dict[str, str]:
        return {"folder": str(default_transfer_folder())}

    @app.post("/api/projects/{project_id}/export")
    def export_project(project_id: str, body: MatchExportIn) -> dict[str, Any]:
        """«Esporta la gara…»: one .zip with the match, its pre-analyses, reports and logos (never the videos)."""
        default = default_transfer_folder()
        folder = Path(body.folder).expanduser() if body.folder.strip() else default
        problem = export_folder_problem(folder, default)
        if problem:
            raise HTTPException(422, problem)
        try:
            path = transfer.export_project(store, ctx.reports, ctx.logos_dir, project_id, folder)
        except transfer.TransferError as exc:
            raise HTTPException(422, str(exc)) from exc
        return {"path": str(path), "name": path.name, "size": path.stat().st_size}

    @app.post("/api/projects/import", status_code=201)
    def import_project(body: PathIn) -> dict[str, Any]:
        """«Importa una gara…»: always a new match, with a new id."""
        try:
            result = transfer.import_project(store, ctx.reports, ctx.logos_dir, Path(body.path).expanduser())
        except transfer.TransferError as exc:
            raise HTTPException(422, str(exc)) from exc
        ctx.jobs.enqueue_poster(result["project"]["id"])
        return result

    @app.post("/api/match-files/reveal", status_code=204)
    def reveal_match_file(body: PathIn) -> None:
        """Show an exported match file in the Finder (macOS only)."""
        path = Path(body.path)
        if path.suffix.lower() != ".zip" or not path.is_file():
            raise HTTPException(404, "File non trovato")
        if sys.platform != "darwin":
            raise HTTPException(501, f"Apri la cartella: {path.parent}")
        subprocess.Popen(["open", "-R", str(path)])

    # -- rosters -----------------------------------------------------------
    @app.get("/api/projects/{project_id}/players")
    def list_players(project_id: str) -> list[dict[str, Any]]:
        return store.list_players(project_id)

    @app.put("/api/projects/{project_id}/players/{team}")
    def replace_players(project_id: str, team: Literal["home", "away"], body: RosterIn) -> list[dict[str, Any]]:
        return store.replace_players(project_id, team, [p.model_dump() for p in body.players])

    # -- local files -------------------------------------------------------
    @app.get("/api/fs")
    def browse(path: str | None = Query(default=None), kind: Literal["video", "data", "archive"] = "video") -> dict[str, Any]:
        try:
            return fs.list_dir(path, kind, settings.home)
        except FileNotFoundError as exc:
            raise HTTPException(404, f"Cartella non trovata: {exc}") from exc
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
