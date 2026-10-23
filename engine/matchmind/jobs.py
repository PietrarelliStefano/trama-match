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

from . import media, render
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
        # Exports are not resumed: their graphics were prepared by the interface.
        for project_id, export_id in self.store.interrupted_exports():
            self.store.set_export_state(project_id, export_id, status="error",
                                        error="Interrotto alla chiusura di MatchMind: avvialo di nuovo.")

    def enqueue_export(self, project_id: str, export_id: str) -> None:
        self._pool.submit(self._run_export, project_id, export_id)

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

    def _run_export(self, project_id: str, export_id: str) -> None:
        workdir = self.store.cache_dir(project_id) / "export" / export_id
        try:
            job = self.store.get_export(project_id, export_id, with_plan=True)
            plan = job["plan"]
            videos = {v["id"]: v for v in self.store.get_project(project_id)["videos"]}
            items = [self._item(project_id, raw, videos, workdir) for raw in plan["items"]]
            out = render.Output(**plan["output"])
            self.store.set_export_state(project_id, export_id, status="running", progress=0)
            last = 0.0

            def progress(value: float) -> None:
                nonlocal last
                now = time.monotonic()
                if now - last > 0.5:
                    last = now
                    self.store.set_export_state(project_id, export_id, status="running", progress=value)

            outputs = render.run_export(plan["name"], plan["mode"], items, out, Path(job["folder"]), workdir, progress)
            self.store.set_export_state(project_id, export_id, status="done", progress=1,
                                        outputs=[str(p) for p in outputs])
        except NotFound:
            pass
        except Exception as exc:  # noqa: BLE001 - report any failure to the UI
            log.exception("export failed for %s/%s", project_id, export_id)
            try:
                self.store.set_export_state(project_id, export_id, status="error", error=str(exc))
            except NotFound:
                pass

    @staticmethod
    def _item(project_id: str, raw: dict, videos: dict, workdir: Path) -> render.Item:
        video = videos.get(raw["video_id"])
        if video is None:
            raise media.MediaError("Un video della sequenza non fa più parte della gara.")
        if not video["missing"]:
            source = Path(video["path"])
        elif video["proxy_status"] == "done" and Path(video["proxy_path"]).is_file():
            source = Path(video["proxy_path"])
        else:
            raise media.MediaError(f"Video non trovato: {video['path']}")
        return render.Item(
            kind=raw["kind"],
            source=source,
            has_audio=bool(video["audio_codec"]),
            name=raw.get("name", ""),
            src_in=raw.get("src_in", 0.0),
            src_out=raw.get("src_out", 0.0),
            speed=raw.get("speed", 1.0),
            at=raw.get("at", 0.0),
            duration=raw.get("duration", 0.0),
            transition=raw.get("transition", "cut"),
            transition_duration=raw.get("transition_duration", 0.0),
            overlays=[render.Overlay(o["start"], o["end"], workdir / o["file"]) for o in raw.get("overlays", [])],
        )
