"""Background work (proxy generation now; analysis and export later).

Jobs run one at a time: on a 16 GB laptop the heavy steps must not compete
for memory. State lives in the project database, so the UI polls the
project rather than a separate job API.
"""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import media
from .store import NotFound, ProjectStore

log = logging.getLogger(__name__)


class JobRunner:
    def __init__(self, store: ProjectStore):
        self.store = store
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="matchmind-job")
        self._queued: set[tuple[str, str]] = set()
        self._lock = threading.Lock()

    def enqueue_proxy(self, project_id: str, video_id: str) -> None:
        key = (project_id, video_id)
        with self._lock:
            if key in self._queued:
                return
            self._queued.add(key)
        self.store.set_proxy_state(project_id, video_id, status="pending", progress=0)
        self._pool.submit(self._run_proxy, project_id, video_id)

    def resume(self) -> None:
        for project_id, video_id in self.store.pending_proxies():
            self.enqueue_proxy(project_id, video_id)

    def shutdown(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)

    def _run_proxy(self, project_id: str, video_id: str) -> None:
        try:
            video = self.store.get_video(project_id, video_id)
            src = Path(video["path"])
            dst = self.store.cache_dir(project_id) / "proxy" / f"{video_id}.mp4"
            info = media.probe(src)
            self.store.set_proxy_state(project_id, video_id, status="running", progress=0)
            last = 0.0

            def progress(value: float) -> None:
                nonlocal last
                now = time.monotonic()
                if now - last > 0.5 or value >= 1:
                    last = now
                    self.store.set_proxy_state(project_id, video_id, status="running", progress=value)

            media.make_proxy(src, dst, info, progress)
            self.store.set_proxy_state(project_id, video_id, status="done", progress=1, path=str(dst))
        except NotFound:
            pass  # project or video deleted while queued
        except Exception as exc:  # noqa: BLE001 - report any failure to the UI
            log.exception("proxy failed for %s/%s", project_id, video_id)
            try:
                self.store.set_proxy_state(project_id, video_id, status="error", error=str(exc))
            except NotFound:
                pass
        finally:
            with self._lock:
                self._queued.discard((project_id, video_id))
