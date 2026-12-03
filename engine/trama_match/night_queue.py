"""The night queue (F7): «analizza queste tre partite stanotte».

An ordered list of jobs of several matches (pre-analysis, proxy, export) kept in `$TRAMA_MATCH_HOME/coda.json`,
outside any match. The jobs themselves are the ones the `JobRunner` already runs, one at a time in its single
line: the queue only says which comes next, and their state stays in each `project.db` as always. While the
queue works the Mac does not go to sleep (`caffeinate`). At the end the items keep what happened (done, failed
with the reason, skipped, how long), which is the morning summary.

Cases: the app closed halfway → at the next launch the interrupted item goes back to waiting at its place and
the queue starts again from it; a missing video → skipped and said; the disk almost full → the queue stops
(everything after would fail too); AI models missing → the analysis stays in the queue, the rest goes on.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

from .store import NotFound

if TYPE_CHECKING:
    from .jobs import JobRunner

log = logging.getLogger(__name__)

FILE = "coda.json"
KINDS = ("analysis", "proxy", "export")
# Below this much free space on the data disk no job starts: an analysis or an export writes hundreds of MB.
MIN_FREE_BYTES = 2 * 1024**3
MODELS_MISSING = "Modelli AI non installati: la pre-analisi resta in coda (esegui scripts/install-ai.sh)."


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _seconds(start: str | None, end: str | None) -> float | None:
    if not start or not end:
        return None
    try:
        return max(0.0, (datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds())
    except ValueError:
        return None


class QueueError(Exception):
    """A request the queue refuses; the message is for the analyst."""


class Keepawake:
    """`caffeinate -i` while the queue works, on the Mac; nothing elsewhere."""

    def __init__(self) -> None:
        self._proc: subprocess.Popen | None = None

    def start(self) -> None:
        if self._proc is not None or sys.platform != "darwin" or not shutil.which("caffeinate"):
            return
        try:
            # -i: no idle sleep; -w: ends by itself if Trama Match dies without stopping it.
            self._proc = subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())],
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            log.exception("caffeinate not started")

    def stop(self) -> None:
        proc, self._proc = self._proc, None
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()

    @property
    def active(self) -> bool:
        return self._proc is not None


class NightQueue:
    """The queue file and the decision of what runs next; the jobs run in the `JobRunner`'s line."""

    def __init__(self, home: Path, jobs: "JobRunner", awake: Keepawake | None = None,
                 free_bytes: Callable[[Path], int] | None = None):
        self.path = Path(home) / FILE
        self.home = Path(home)
        self.jobs = jobs
        self.awake = awake or Keepawake()
        self._free = free_bytes or (lambda p: shutil.disk_usage(p).free)
        self._lock = threading.RLock()
        # Items left waiting in this run because they cannot run now (models missing): not picked again.
        self._deferred: set[str] = set()

    # -- the file ---------------------------------------------------------
    def _read(self) -> dict[str, Any]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        items = [i for i in data.get("items", []) if isinstance(i, dict) and i.get("kind") in KINDS]
        run = data.get("run") if isinstance(data.get("run"), dict) else {}
        return {"version": 1, "items": items,
                "run": {"state": "idle", "started_at": None, "finished_at": None, "seen": True, "stopped": "", **run}}

    def _write(self, data: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def _update(self, item_id: str, **changes: Any) -> dict[str, Any] | None:
        with self._lock:
            data = self._read()
            for item in data["items"]:
                if item["id"] == item_id:
                    item.update(changes)
                    self._write(data)
                    return dict(item)
        return None

    # -- what the interface asks -------------------------------------------
    def state(self) -> dict[str, Any]:
        """The items with what the interface shows (match, video or export name, progress) and the summary."""
        with self._lock:
            data = self._read()
        names: dict[str, dict[str, Any] | None] = {}
        out = []
        for item in data["items"]:
            pid = item["project_id"]
            if pid not in names:
                try:
                    names[pid] = self.jobs.store.get_project(pid)
                except (NotFound, Exception):  # noqa: BLE001 - a broken match only loses its name
                    names[pid] = None
            out.append({**item, **self._describe(item, names[pid]),
                        "seconds": _seconds(item.get("started_at"), item.get("finished_at"))})
        return {"items": out, "run": data["run"], "summary": self._summary(data),
                "keepawake": self.awake.active}

    def _describe(self, item: dict[str, Any], project: dict[str, Any] | None) -> dict[str, Any]:
        if project is None:
            return {"project_name": "Gara eliminata", "label": "", "progress": None}
        label, progress = "", None
        try:
            if item["kind"] in ("analysis", "proxy"):
                video = next((v for v in project["videos"] + project["clips"] if v["id"] == item["target"]), None)
                label = video["file_name"] if video else "Video tolto dalla gara"
                if video and item["status"] == "running":
                    if item["kind"] == "proxy":
                        progress = video["proxy_progress"]
                    else:
                        analysis = self.jobs.store.get_analysis(project["id"], video["id"])
                        progress = analysis["progress"] if analysis else None
            else:
                job = self.jobs.store.get_export(project["id"], item["target"])
                label = job["name"]
                if item["status"] == "running":
                    progress = job["progress"]
        except NotFound:
            label = "Export tolto" if item["kind"] == "export" else "Video tolto dalla gara"
        return {"project_name": project["name"], "label": label, "progress": progress}

    @staticmethod
    def _summary(data: dict[str, Any]) -> dict[str, Any]:
        """The last run: what ended since it started, and what is still waiting."""
        run = data["run"]
        since = run.get("started_at")
        ended = [i for i in data["items"] if since and i.get("finished_at") and i["finished_at"] >= since]
        count = {s: sum(1 for i in ended if i["status"] == s) for s in ("done", "error", "skipped")}
        return {**count, "waiting": sum(1 for i in data["items"] if i["status"] == "waiting"),
                "started_at": since, "finished_at": run.get("finished_at"),
                "seconds": _seconds(since, run.get("finished_at")), "stopped": run.get("stopped", "")}

    def add(self, project_id: str, kind: str, target: str) -> dict[str, Any]:
        if kind not in KINDS:
            raise QueueError(f"Lavoro non valido: {kind}")
        store = self.jobs.store
        project = store.get_project(project_id)   # NotFound → 404
        if kind == "export":
            job = store.get_export(project_id, target)
            if job["status"] != "queued":
                raise QueueError("Questo export non è in attesa della coda.")
        else:
            video = next((v for v in project["videos"] + project["clips"] if v["id"] == target), None)
            if video is None:
                raise NotFound(target)
            if kind == "proxy" and video["playable"]:
                raise QueueError("Questo video si riproduce già: non serve la copia di lavoro.")
        with self._lock:
            data = self._read()
            for item in data["items"]:
                if (item["project_id"], item["kind"], item["target"]) == (project_id, kind, target) \
                        and item["status"] in ("waiting", "running"):
                    return dict(item)   # already queued: added once
            item = {"id": uuid.uuid4().hex[:12], "project_id": project_id, "kind": kind, "target": target,
                    "status": "waiting", "added_at": _now(), "started_at": None, "finished_at": None,
                    "error": "", "note": ""}
            data["items"].append(item)
            self._write(data)
        return item

    # -- several matches at once (F7b) ------------------------------------
    def candidates(self) -> list[dict[str, Any]]:
        """The matches with pre-analyses still to do: videos (no external clips) whose pre-analysis is not done
        and not already waiting or running in the queue. Most recent matches first, as in Gare."""
        store = self.jobs.store
        with self._lock:
            queued = {(i["project_id"], i["target"]) for i in self._read()["items"]
                      if i["kind"] == "analysis" and i["status"] in ("waiting", "running")}
        out = []
        for summary in store.list_projects():
            try:
                project = store.get_project(summary["id"])
            except NotFound:
                continue
            todo = [v for v in project["videos"] if self._to_do(project["id"], v, queued)]
            if todo:
                out.append({"project_id": project["id"], "name": project["name"], "videos": len(todo),
                            "seconds": round(sum(v["duration"] or 0 for v in todo), 1),
                            "missing": sum(1 for v in todo if v["missing"] and v["proxy_status"] != "done")})
        return out

    def _to_do(self, project_id: str, video: dict[str, Any], queued: set[tuple[str, str]]) -> bool:
        if (project_id, video["id"]) in queued:
            return False
        analysis = self.jobs.store.get_analysis(project_id, video["id"])
        return analysis is None or analysis["status"] not in ("done", "pending", "running")

    def add_analyses(self, project_ids: list[str]) -> int:
        """Every pre-analysis still to do of these matches, at the end in the given order (videos in match
        order). Already queued or done ones stay out. Returns how many were added."""
        store, added = self.jobs.store, 0
        for project_id in dict.fromkeys(project_ids):
            project = store.get_project(project_id)   # NotFound → 404
            with self._lock:
                queued = {(i["project_id"], i["target"]) for i in self._read()["items"]
                          if i["kind"] == "analysis" and i["status"] in ("waiting", "running")}
            for video in project["videos"]:
                if self._to_do(project_id, video, queued):
                    self.add(project_id, "analysis", video["id"])
                    added += 1
        return added

    def remove(self, item_id: str) -> None:
        with self._lock:
            data = self._read()
            item = next((i for i in data["items"] if i["id"] == item_id), None)
            if item is None:
                raise NotFound(item_id)
            if item["status"] == "running":
                raise QueueError("Il lavoro è in corso: si ferma dalla sua pagina.")
            data["items"].remove(item)
            self._write(data)
        if item["kind"] == "export" and item["status"] == "waiting":
            # The export was prepared only for the queue: out of the queue it will never run.
            try:
                if self.jobs.store.get_export(item["project_id"], item["target"])["status"] == "queued":
                    self.jobs.store.set_export_state(item["project_id"], item["target"], status="cancelled", error="")
            except NotFound:
                pass

    def reorder(self, ids: list[str]) -> None:
        """The waiting items in the given order (the others keep their place, first)."""
        with self._lock:
            data = self._read()
            waiting = {i["id"]: i for i in data["items"] if i["status"] == "waiting"}
            if set(ids) != set(waiting):
                raise QueueError("L'ordine non corrisponde ai lavori in attesa: ricarica la coda.")
            others = [i for i in data["items"] if i["status"] != "waiting"]
            data["items"] = others + [waiting[i] for i in ids]
            self._write(data)

    def clear_finished(self) -> None:
        with self._lock:
            data = self._read()
            data["items"] = [i for i in data["items"] if i["status"] in ("waiting", "running")]
            self._write(data)

    def mark_seen(self) -> None:
        with self._lock:
            data = self._read()
            data["run"]["seen"] = True
            self._write(data)

    def forget_export(self, project_id: str, export_id: str) -> None:
        """An export cancelled from its page while waiting: out of the queue."""
        with self._lock:
            data = self._read()
            data["items"] = [i for i in data["items"]
                             if not (i["kind"] == "export" and i["project_id"] == project_id
                                     and i["target"] == export_id and i["status"] == "waiting")]
            self._write(data)

    # -- running ----------------------------------------------------------
    def start(self) -> dict[str, Any]:
        with self._lock:
            data = self._read()
            if data["run"]["state"] == "running":
                return self.state()
            if not any(i["status"] == "waiting" for i in data["items"]):
                raise QueueError("La coda è vuota: aggiungi almeno un lavoro.")
            data["run"] = {"state": "running", "started_at": _now(), "finished_at": None, "seen": False, "stopped": ""}
            self._write(data)
            self._deferred.clear()
        self.awake.start()
        self._next()
        return self.state()

    def stop(self) -> dict[str, Any]:
        """No new job starts; the one in progress goes on to its end."""
        with self._lock:
            data = self._read()
            if data["run"]["state"] == "running":
                running = any(i["status"] == "running" for i in data["items"])
                data["run"]["state"] = "stopping" if running else "idle"
                data["run"]["stopped"] = "Fermata dall'analista."
                if not running:
                    data["run"]["finished_at"] = _now()
                self._write(data)
                if not running:
                    self.awake.stop()
        return self.state()

    def resume(self) -> set[tuple[str, str, str]]:
        """At startup: the item interrupted by a closing goes back to waiting at its place, and a queue that was
        working starts again from it. Returns the jobs that belong to the queue (kind, match, target), which
        the runner must not restart on its own."""
        with self._lock:
            data = self._read()
            owned = set()
            for item in data["items"]:
                if item["status"] == "running":
                    item.update(status="waiting", started_at=None,
                                note="Ripresa dopo la chiusura di Trama Match.")
                if item["status"] == "waiting":
                    owned.add((item["kind"], item["project_id"], item["target"]))
            restart = data["run"]["state"] == "running"
            if data["run"]["state"] == "stopping":
                data["run"].update(state="idle", finished_at=_now())
            self._write(data)
        store = self.jobs.store
        waiting = "Interrotta alla chiusura di Trama Match: è ancora nella coda."
        for kind, project_id, target in owned:
            # What the closing left "running" in the match waits for the queue again.
            try:
                if kind == "export":
                    # Its graphics are still in the work folder.
                    if store.get_export(project_id, target)["status"] in ("pending", "running"):
                        store.set_export_state(project_id, target, status="queued", progress=0)
                elif restart:
                    continue   # the queue starts it again itself
                elif kind == "analysis":
                    state = store.get_analysis(project_id, target)
                    if state and state["status"] in ("pending", "running"):
                        store.set_analysis_state(project_id, target, status="error", error=waiting)
                elif store.get_video(project_id, target)["proxy_status"] in ("pending", "running"):
                    store.set_proxy_state(project_id, target, status="error", error=waiting)
            except NotFound:
                pass
        if restart:
            self.awake.start()
            self._next()
        return owned

    def _next(self) -> None:
        """Starts the first waiting item, or ends the run when there is none left (or it was stopped)."""
        if self.jobs.stopping:
            return
        with self._lock:
            data = self._read()
            run = data["run"]
            if any(i["status"] == "running" for i in data["items"]):
                return
            pick = None
            if run["state"] == "running":
                if self._free(self.home) < MIN_FREE_BYTES:
                    run["stopped"] = "Spazio su disco quasi esaurito: la coda si è fermata. Libera spazio e riavviala."
                else:
                    pick = next((i for i in data["items"]
                                 if i["status"] == "waiting" and i["id"] not in self._deferred), None)
            if pick is None:
                if run["state"] != "idle":
                    run.update(state="idle", finished_at=_now())
                    self._write(data)
                self.awake.stop()
                return
            pick.update(status="running", started_at=_now(), finished_at=None, error="", note="")
            self._write(data)
        self.jobs.submit_queued(self._run, pick["id"])

    def _run(self, item_id: str) -> None:
        with self._lock:
            item = next((i for i in self._read()["items"] if i["id"] == item_id), None)
        if item is None:
            self._next()
            return
        try:
            status, message = self._execute(item)
        except Exception as exc:  # noqa: BLE001 - one failure never stops the others
            log.exception("queue item %s failed", item_id)
            status, message = "error", str(exc)
        if self.jobs.stopping:
            return   # closing: left "running", taken up again at the next launch
        if status == "deferred":
            self._deferred.add(item_id)
            self._update(item_id, status="waiting", started_at=None, note=message)
        else:
            self._update(item_id, status=status, finished_at=_now(), error=message if status != "done" else "",
                         note=message if status == "done" else "")
        self._next()

    def _execute(self, item: dict[str, Any]) -> tuple[str, str]:
        """Runs one job in this thread (already the runner's line). Returns (status, message)."""
        store, jobs = self.jobs.store, self.jobs
        project_id, target = item["project_id"], item["target"]
        try:
            project = store.get_project(project_id)
        except NotFound:
            return "skipped", "La gara è stata eliminata."
        if item["kind"] == "export":
            try:
                job = store.get_export(project_id, target)
            except NotFound:
                return "skipped", "L'export è stato tolto dall'elenco."
            if job["status"] != "queued":
                return "skipped", "L'export non è più in attesa (annullato o già fatto)."
            store.set_export_state(project_id, target, status="pending", progress=0)
            jobs.run_export_now(project_id, target)
            job = store.get_export(project_id, target)
            if job["status"] == "done":
                return "done", ""
            return ("skipped", "Annullato.") if job["status"] == "cancelled" else ("error", job["error"] or "Export non riuscito.")
        video = next((v for v in project["videos"] + project["clips"] if v["id"] == target), None)
        if video is None:
            return "skipped", "Il video è stato tolto dalla gara."
        if item["kind"] == "proxy":
            if video["playable"] or (video["proxy_status"] == "done" and Path(video["proxy_path"]).is_file()):
                return "done", "Già pronto."
            if video["missing"]:
                return "skipped", f"Video non trovato: {video['path']}"
            jobs.run_proxy_now(project_id, target)
            video = store.get_video(project_id, target)
            return ("done", "") if video["proxy_status"] == "done" else ("error", video["proxy_error"] or "Copia di lavoro non riuscita.")
        # Pre-analysis.
        if video["missing"] and video["proxy_status"] != "done":
            return "skipped", f"Video non trovato: {video['path']}"
        if not jobs.models_installed():
            return "deferred", MODELS_MISSING
        if not jobs.run_analysis_now(project_id, target):
            return "skipped", "La pre-analisi di questo video era già in corso."
        analysis = store.get_analysis(project_id, target) or {}
        if analysis.get("status") == "done":
            return "done", ""
        return "error", analysis.get("error") or "Pre-analisi non riuscita."

