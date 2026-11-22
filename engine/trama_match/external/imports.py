"""Imports as background jobs: a provider's files, or a sample match, into a project.

The job runs in the JobRunner (one job at a time) and its state lives in the
project database (`import_job`), which the interface polls: status, step,
progress, error in Italian and the summary of what was imported.

Nothing is written until the reading and conversion are over (the analysis
documents go to temporary files first), so a job stopped by the analyst leaves
the project as it was. A job interrupted by closing Trama Match starts again at
the next launch: its inputs are on disk (or downloaded again) and running it a
second time rewrites what it wrote (same tag ids, files replaced).
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from ..store import NotFound, ProjectStore

# Share of the bar given to each step, in order.
STEPS: dict[str, list[tuple[str, float]]] = {
    "files": [("read", 0.55), ("write", 0.35), ("save", 0.10)],
    "sample": [("download", 0.20), ("read", 0.30), ("video", 0.10), ("write", 0.30), ("save", 0.10)],
}
STOPPABLE = {"download", "read", "video", "write"}   # "save" is a few quick writes, always finished


class ImportCancelled(Exception):
    """Stopped by the analyst."""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _out(row: Any) -> dict[str, Any]:
    out = dict(row)
    out["request"] = json.loads(out["request"] or "{}")
    out["summary"] = json.loads(out["summary"]) if out["summary"] else None
    return out


def create(store: ProjectStore, project_id: str, kind: str, request: dict[str, Any], label: str) -> dict[str, Any]:
    job_id = uuid.uuid4().hex[:12]
    with store._closing(project_id) as conn, conn:
        conn.execute("INSERT INTO import_job(id, kind, label, request, created_at) VALUES(?, ?, ?, ?, ?)",
                     (job_id, kind, label, json.dumps(request, ensure_ascii=False), _now()))
    return get(store, project_id, job_id)


def get(store: ProjectStore, project_id: str, job_id: str) -> dict[str, Any]:
    with store._closing(project_id) as conn:
        row = conn.execute("SELECT * FROM import_job WHERE id=?", (job_id,)).fetchone()
    if row is None:
        raise NotFound(job_id)
    return _out(row)


def list_jobs(store: ProjectStore, project_id: str, limit: int = 5) -> list[dict[str, Any]]:
    with store._closing(project_id) as conn:
        rows = conn.execute("SELECT * FROM import_job ORDER BY created_at DESC, rowid DESC LIMIT ?", (limit,)).fetchall()
    return [_out(r) for r in rows]


def set_state(store: ProjectStore, project_id: str, job_id: str, *, status: str, step: str | None = None,
              progress: float | None = None, error: str = "", summary: dict[str, Any] | None = None) -> None:
    finished = _now() if status in ("done", "error", "cancelled") else None
    with store._closing(project_id) as conn, conn:
        conn.execute(
            "UPDATE import_job SET status=?, step=COALESCE(?, step), progress=COALESCE(?, progress), error=?, "
            "summary=COALESCE(?, summary), finished_at=COALESCE(?, finished_at) WHERE id=?",
            (status, step, progress, error, json.dumps(summary, ensure_ascii=False) if summary is not None else None,
             finished, job_id),
        )


def interrupted(store: ProjectStore) -> list[tuple[str, str]]:
    """Jobs left pending or running when Trama Match closed, oldest first."""
    found = []
    for project in store.list_projects():
        try:
            with store._closing(project["id"]) as conn:
                rows = conn.execute("SELECT id FROM import_job WHERE status IN ('pending', 'running') ORDER BY created_at").fetchall()
        except Exception:  # noqa: BLE001 - an unreadable project is skipped, as in the list
            continue
        found.extend((project["id"], r["id"]) for r in rows)
    return found


def _reporter(store: ProjectStore, project_id: str, job: dict[str, Any], check: Callable[[], None]) -> Callable[[str, float], None]:
    """(step, share of the step) → the job's overall progress in the database, at most twice a second."""
    import time

    steps = STEPS[job["kind"]]
    before: dict[str, float] = {}
    total = 0.0
    for name, weight in steps:
        before[name] = total
        total += weight
    weights = dict(steps)
    last = {"t": 0.0, "step": ""}

    def report(step: str, value: float) -> None:
        if step in STOPPABLE:
            check()
        overall = (before.get(step, 0.0) + weights.get(step, 0.0) * max(0.0, min(1.0, value))) / total
        now = time.monotonic()
        if step != last["step"] or now - last["t"] > 0.5:
            last["t"], last["step"] = now, step
            set_state(store, project_id, job["id"], status="running", step=step, progress=round(overall, 4))

    return report


def run(store: ProjectStore, home: Path | None, project_id: str, job_id: str, check: Callable[[], None]) -> dict[str, Any]:
    """Runs the job (in the JobRunner's thread) and returns its summary; `check` raises to stop it."""
    from .importer import import_match
    from .samples import fill_sample_project

    job = get(store, project_id, job_id)
    req = job["request"]
    first = STEPS[job["kind"]][0][0]
    set_state(store, project_id, job_id, status="running", step=first, progress=0)
    report = _reporter(store, project_id, job, check)
    if job["kind"] == "sample":
        if home is None:
            raise RuntimeError("Cartella dei dati di Trama Match non impostata")
        return fill_sample_project(store, home, project_id, req["sample"], report=report, seed=job_id)
    files = {k: Path(v).expanduser() for k, v in (req.get("files") or {}).items() if v}
    return import_match(store, project_id, req["provider"], files, tracking=req.get("tracking", True),
                        events=req.get("events", "proposed"), roster=req.get("roster", True), report=report, seed=job_id)
