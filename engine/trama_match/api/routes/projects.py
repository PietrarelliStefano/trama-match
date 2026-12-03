"""Matches (gare): the match itself, its rosters and the local file browser."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse

from ... import archive, fs, poster
from ..context import Context
from ..models import ArchiveExportIn, ArchiveImportIn, ProjectIn, ProjectPatch, RosterIn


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
        return store.update_project(project_id, body.model_dump(exclude_unset=True))

    @app.delete("/api/projects/{project_id}", status_code=204)
    def delete_project(project_id: str) -> None:
        store.delete_project(project_id)

    # -- archive (F8) --------------------------------------------------------
    @app.post("/api/projects/import-archive", status_code=201)
    def import_archive(body: ArchiveImportIn) -> dict[str, Any]:
        """A new match from a zip written by «Esporta gara»; the videos are linked again from Gara."""
        try:
            result = archive.import_project(store, ctx.reports, Path(body.path))
        except archive.ArchiveError as exc:
            raise HTTPException(422, str(exc)) from exc
        project_id = result["project"]["id"]
        for video in result["project"]["videos"] + result["project"]["clips"]:
            if video["proxy_status"] == "pending":
                ctx.jobs.enqueue_proxy(project_id, video["id"])
        ctx.jobs.enqueue_poster(project_id)
        return result

    @app.post("/api/projects/{project_id}/archive")
    def export_archive(project_id: str, body: ArchiveExportIn) -> dict[str, Any]:
        """The match as a zip in the chosen folder: database, pre-analyses, montages and reports, never the videos."""
        try:
            return archive.export_project(store, ctx.reports, project_id, Path(body.folder))
        except archive.ArchiveError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(422, f"Esportazione non riuscita: {exc.strerror or exc}") from exc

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
