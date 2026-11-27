"""Outside tracking and event data, sample matches and Sportscode timelines."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException

from ..context import Context
from ..models import ExternalImportIn, SportscodeParseIn


def register(app: FastAPI, ctx: Context) -> None:
    store = ctx.store
    jobs = ctx.jobs

    # -- outside tracking and event data ---------------------------------------
    @app.get("/api/external/providers")
    def external_providers() -> dict[str, Any]:
        from ...external.load import PROVIDERS
        from ...external.samples import SAMPLES

        return {
            "providers": [{"id": k, "label": v["label"], "files": [{"role": r, "label": label, "optional": r in v["optional"]}
                                                                  for r, label in v["files"].items()]} for k, v in PROVIDERS.items()],
            "samples": [{"id": k, "label": v["label"], "description": v["description"], "credit": v["credit"]}
                        for k, v in SAMPLES.items()],
        }

    @app.post("/api/projects/{project_id}/external/import", status_code=202)
    def external_import(project_id: str, body: ExternalImportIn) -> dict[str, Any]:
        """Queues the import (external/imports.py) and returns its job at once; the interface polls it."""
        from ...external import convert, imports
        from ...external.load import PROVIDERS, ExternalError, check_files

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
        from ...external import imports

        store.get_project(project_id, with_videos=False)
        return imports.list_jobs(store, project_id)

    @app.get("/api/projects/{project_id}/external/jobs/{job_id}")
    def external_job(project_id: str, job_id: str) -> dict[str, Any]:
        from ...external import imports

        return imports.get(store, project_id, job_id)

    @app.post("/api/projects/{project_id}/external/jobs/{job_id}/cancel")
    def external_job_cancel(project_id: str, job_id: str) -> dict[str, Any]:
        from ...external import imports

        job = imports.get(store, project_id, job_id)
        if job["status"] in ("pending", "running"):
            if not jobs.cancel_import(project_id, job_id) or job["status"] == "pending":
                # Not in the runner (or not started yet): nothing to wait for.
                imports.set_state(store, project_id, job_id, status="cancelled", error="Importazione annullata.")
        return imports.get(store, project_id, job_id)

    @app.post("/api/projects/{project_id}/external/jobs/{job_id}/retry", status_code=202)
    def external_job_retry(project_id: str, job_id: str) -> dict[str, Any]:
        """The same import again (after an error or a stop), as a new job."""
        from ...external import imports

        old = imports.get(store, project_id, job_id)
        if old["status"] in ("pending", "running"):
            return old
        job = imports.create(store, project_id, old["kind"], old["request"], old["label"])
        jobs.enqueue_import(project_id, job["id"])
        return job

    @app.post("/api/external/samples/{sample}", status_code=201)
    def external_sample(sample: str) -> dict[str, Any]:
        """Creates the sample's project at once and fills it with an import job: {project, job}."""
        from ...external import imports
        from ...external.samples import SAMPLES, new_sample_project

        if sample not in SAMPLES:
            raise HTTPException(404, "Partita di esempio non disponibile")
        project = new_sample_project(store, sample)
        job = imports.create(store, project["id"], "sample", {"sample": sample}, SAMPLES[sample]["label"])
        jobs.enqueue_import(project["id"], job["id"])
        return {"project": project, "job": job}

    # -- Sportscode / Hudl timelines (the analyst's own tags) --------------------
    @app.post("/api/projects/{project_id}/sportscode/parse")
    def sportscode_parse(project_id: str, body: SportscodeParseIn) -> dict[str, Any]:
        from ...external import sportscode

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
