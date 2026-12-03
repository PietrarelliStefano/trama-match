"""The night queue (F7, `docs/PROGETTAZIONE.md` §3.0c): the pre-analyses of several matches, in an order the analyst
chooses, run one after the other while the Mac stays awake, with a summary for the morning.

The queue lives in `$TRAMA_MATCH_HOME/coda.json`, outside any match; the state of each pre-analysis stays in its
`project.db` as before (`pending` while it waits). This module keeps the list and the file; `jobs.JobRunner` takes the
first item when the previous one is over, so reordering counts until the last moment.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

FILE = "coda.json"
VERSION = 1


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Caffeinate:
    """Keeps the Mac from going to sleep while the queue works: `caffeinate -i -w <engine pid>` (it ends by itself if
    the engine dies). Elsewhere, or without the command, it does nothing."""

    def __init__(self, command: list[str] | None = None):
        if command is None and sys.platform == "darwin" and shutil.which("caffeinate"):
            command = ["caffeinate", "-i", "-w", str(os.getpid())]
        self.command = command
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()

    @property
    def active(self) -> bool:
        with self._lock:
            return self._proc is not None and self._proc.poll() is None

    def start(self) -> None:
        with self._lock:
            if not self.command or (self._proc is not None and self._proc.poll() is None):
                return
            try:
                self._proc = subprocess.Popen(self.command, stdin=subprocess.DEVNULL,
                                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except OSError:
                log.warning("caffeinate not started")
                self._proc = None

    def stop(self) -> None:
        with self._lock:
            proc, self._proc = self._proc, None
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


class NightQueue:
    """The ordered list of pre-analyses waiting, the pause, the run in progress and the last summary.

    Every method is thread safe and saves the file when something changes. `home=None` keeps it in memory (tests).
    """

    def __init__(self, home: Path | None):
        self.path = home / FILE if home is not None else None
        self.lock = threading.RLock()
        self.items: list[dict[str, Any]] = []
        self.paused = False
        self.pause_reason = ""
        self.running: str | None = None          # id of the item the job runner is working on
        self.run: dict[str, Any] | None = None   # the run in progress: when it started, what is done so far
        self.summary: dict[str, Any] | None = None
        self._started: dict[str, float] = {}     # item id -> monotonic start, for the durations
        self._load()

    # -- file -----------------------------------------------------------------------------------------------------

    def _load(self) -> None:
        if self.path is None or not self.path.exists():
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            items = [i for i in data.get("items", []) if isinstance(i, dict) and i.get("project_id") and i.get("video_id")]
            self.items = [{**i, "id": str(i.get("id") or uuid.uuid4().hex[:12])} for i in items]
            self.paused = bool(data.get("paused"))
            self.pause_reason = str(data.get("pause_reason") or "")
            self.run = data.get("run") if isinstance(data.get("run"), dict) else None
            self.summary = data.get("summary") if isinstance(data.get("summary"), dict) else None
        except (OSError, ValueError, AttributeError):
            log.warning("night queue: %s unreadable, starting from an empty queue", self.path)
            self.items, self.paused, self.pause_reason, self.run, self.summary = [], False, "", None, None

    def _save(self) -> None:
        if self.path is None:
            return
        data = {"version": VERSION, "items": self.items, "paused": self.paused, "pause_reason": self.pause_reason,
                "run": self.run, "summary": self.summary}
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            tmp.replace(self.path)
        except OSError:
            log.exception("night queue not saved")

    # -- the list -------------------------------------------------------------------------------------------------

    def find(self, project_id: str, video_id: str) -> dict[str, Any] | None:
        with self.lock:
            return next((i for i in self.items if i["project_id"] == project_id and i["video_id"] == video_id), None)

    def position(self, item_id: str) -> int:
        """1 = the next one to run (or the one running)."""
        with self.lock:
            return next((n for n, i in enumerate(self.items, 1) if i["id"] == item_id), 0)

    def add(self, project_id: str, video_id: str, previous: str | None) -> tuple[dict[str, Any], bool]:
        """At the end, unless already in. `previous` = the pre-analysis state to go back to if it is taken out
        ("done" when a finished one is redone, None when there was none). Returns the item and whether it is new."""
        with self.lock:
            found = self.find(project_id, video_id)
            if found is not None:
                return found, False
            item = {"id": uuid.uuid4().hex[:12], "project_id": project_id, "video_id": video_id,
                    "added_at": _now(), "previous": previous}
            self.items.append(item)
            self._save()
            return item, True

    def remove(self, item_id: str) -> dict[str, Any] | None:
        with self.lock:
            item = next((i for i in self.items if i["id"] == item_id), None)
            if item is not None:
                self.items.remove(item)
                self._started.pop(item_id, None)
                self._save()
            return item

    def drop(self, keep) -> list[dict[str, Any]]:
        """Takes out the items for which `keep(item)` is false (match deleted, video taken away)."""
        with self.lock:
            gone = [i for i in self.items if i["id"] != self.running and not keep(i)]
            if gone:
                self.items = [i for i in self.items if i not in gone]
                self._save()
            return gone

    def reorder(self, ids: list[str]) -> None:
        """The waiting items in this order; the one running stays first, ids not given keep their place at the end."""
        with self.lock:
            by_id = {i["id"]: i for i in self.items}
            head = [by_id[self.running]] if self.running in by_id else []
            wanted = [by_id[i] for i in dict.fromkeys(ids) if i in by_id and i != self.running]
            rest = [i for i in self.items if i not in head and i not in wanted]
            self.items = head + wanted + rest
            self._save()

    def set_paused(self, paused: bool, reason: str = "") -> None:
        with self.lock:
            self.paused = paused
            self.pause_reason = reason if paused else ""
            self._save()

    # -- the run --------------------------------------------------------------------------------------------------

    def next_item(self) -> dict[str, Any] | None:
        """The item to start now, marked as running; None when paused, empty or one is already running."""
        with self.lock:
            if self.running is not None or self.paused or not self.items:
                return None
            item = self.items[0]
            self.running = item["id"]
            self._started[item["id"]] = time.monotonic()
            if self.run is None:
                self.run = {"started_at": _now(), "items": []}
            self._save()
            return item

    def finished(self, item: dict[str, Any], status: str, reason: str = "", names: dict[str, str] | None = None) -> None:
        """The running item is over: "done", "failed" or "skipped" go in the run and out of the list. "waiting" keeps
        it first (the queue pauses: models missing), "interrupted" keeps it first for the next launch."""
        with self.lock:
            if self.running == item["id"]:
                self.running = None
            started = self._started.pop(item["id"], None)
            if status in ("waiting", "interrupted"):
                self._save()
                return
            if item in self.items:
                self.items.remove(item)
            if self.run is None:
                self.run = {"started_at": _now(), "items": []}
            self.run["items"].append({
                "project_id": item["project_id"], "video_id": item["video_id"], "status": status, "reason": reason,
                "duration_s": round(time.monotonic() - started, 1) if started is not None else None,
                "finished_at": _now(), **(names or {}),
            })
            self._save()

    def close_run(self) -> dict[str, Any] | None:
        """When the list is empty and nothing runs: the run becomes the summary for the morning."""
        with self.lock:
            if self.items or self.running is not None or self.run is None:
                return None
            if self.run["items"]:
                self.summary = {**self.run, "finished_at": _now(), "seen": False}
            self.run = None
            self._save()
            return self.summary

    def mark_seen(self) -> None:
        with self.lock:
            if self.summary is not None:
                self.summary["seen"] = True
                self._save()

    def clear_summary(self) -> None:
        with self.lock:
            self.summary = None
            self._save()

    def started_at(self, item_id: str) -> float | None:
        with self.lock:
            return self._started.get(item_id)

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {"items": [dict(i) for i in self.items], "paused": self.paused, "pause_reason": self.pause_reason,
                    "running": self.running, "summary": dict(self.summary) if self.summary else None}
