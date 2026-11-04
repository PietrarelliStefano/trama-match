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
    def __init__(self, store: ProjectStore, home: Path | None = None):
        self.store = store
        self.home = home
        self._models = None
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
        for project_id, video_id in self.store.interrupted_analyses():
            self.enqueue_analysis(project_id, video_id)
        # Exports are not resumed: their graphics were prepared by the interface.
        for project_id, export_id in self.store.interrupted_exports():
            self.store.set_export_state(project_id, export_id, status="error",
                                        error="Interrotto alla chiusura di MatchMind: avvialo di nuovo.")

    def enqueue_analysis(self, project_id: str, video_id: str) -> None:
        self.store.start_analysis(project_id, video_id)
        self._pool.submit(self._run_analysis, project_id, video_id)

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
            project = self.store.get_project(project_id)
            videos = {v["id"]: v for v in [*project["videos"], *project["clips"]]}
            items = [self._item(project_id, raw, videos, workdir, self.store.analysis_path(project_id, raw["video_id"]) if raw.get("under") else None)
                     for raw in plan["items"]]
            out = render.Output(**plan["output"])
            self.store.set_export_state(project_id, export_id, status="running", progress=0)
            last = 0.0

            def progress(value: float) -> None:
                nonlocal last
                now = time.monotonic()
                if now - last > 0.5:
                    last = now
                    self.store.set_export_state(project_id, export_id, status="running", progress=value)

            for item in items:
                item.models_home = self.home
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
    def _item(project_id: str, raw: dict, videos: dict, workdir: Path, analysis: Path | None = None) -> render.Item:
        if raw["kind"] == "card":
            return render.Item(
                kind="card", source=None, has_audio=False, name=raw.get("name", ""), duration=raw["duration"],
                transition=raw.get("transition", "cut"), transition_duration=raw.get("transition_duration", 0),
                overlays=[render.Overlay(o["start"], o["end"], workdir / o["file"]) for o in raw.get("overlays", [])],
            )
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
            under=[render.Overlay(o["start"], o["end"], workdir / o["file"]) for o in raw.get("under", [])],
            lenses=[lens for lens in raw.get("lenses", []) if lens.get("frames")],
            analysis=analysis,
        )

    def _run_analysis(self, project_id: str, video_id: str) -> None:
        # Imported here: the vision stack is heavy and optional.
        from .vision import models as vision_models
        from .vision import pipeline

        try:
            video = self.store.get_video(project_id, video_id)
            if not video["missing"]:
                source = Path(video["path"])
            elif video["proxy_status"] == "done":
                source = Path(video["proxy_path"])
            else:
                raise media.MediaError(f"Video non trovato: {video['path']}")
            if self._models is None:
                if self.home is None or not vision_models.describe(self.home)["installed"]:
                    raise media.MediaError("Modelli AI non installati: esegui scripts/install-ai.sh")
                self._models = vision_models.load(self.home)
            self.store.set_analysis_state(project_id, video_id, status="running", progress=0)
            last = 0.0

            def progress(value: float) -> None:
                nonlocal last
                now = time.monotonic()
                if now - last > 1.0:
                    last = now
                    self.store.set_analysis_state(project_id, video_id, status="running", progress=value)

            result = pipeline.analyze(source, self._models, fps=5.0, duration=video["duration"] or None, progress=progress)
            pipeline.save(result, self.store.analysis_path(project_id, video_id))
            project = self.store.get_project(project_id, with_videos=False)
            team_map = guess_team_map(result["teams"]["colors_bgr"], project["home_color"], project["away_color"])
            self.store.set_analysis_state(project_id, video_id, status="done", progress=1,
                                          stats=pipeline.summary(result), team_map=team_map)
        except NotFound:
            pass
        except Exception as exc:  # noqa: BLE001 - report any failure to the UI
            log.exception("analysis failed for %s/%s", project_id, video_id)
            try:
                self.store.set_analysis_state(project_id, video_id, status="error", error=str(exc))
            except NotFound:
                pass


def _hex_to_bgr(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    r, g, b = (int(value[i:i + 2], 16) for i in (0, 2, 4))
    return b, g, r


def guess_team_map(colors_bgr: list[list[int]] | None, home_hex: str, away_hex: str) -> dict[str, str]:
    """Which shirt colour cluster is the home team: the pairing closest to the colours set for the match."""
    if not colors_bgr:
        return {"0": "home", "1": "away"}
    import cv2
    import numpy as np

    def lab(bgr):
        return cv2.cvtColor(np.uint8([[bgr]]), cv2.COLOR_BGR2LAB)[0, 0].astype(float)

    c0, c1 = lab(colors_bgr[0]), lab(colors_bgr[1])
    h, a = lab(_hex_to_bgr(home_hex)), lab(_hex_to_bgr(away_hex))
    straight = np.linalg.norm(c0 - h) + np.linalg.norm(c1 - a)
    swapped = np.linalg.norm(c0 - a) + np.linalg.norm(c1 - h)
    return {"0": "home", "1": "away"} if straight <= swapped else {"0": "away", "1": "home"}
