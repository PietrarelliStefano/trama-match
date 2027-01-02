"""Background work (proxy generation now; analysis and export later).

Jobs run one at a time: on a 16 GB laptop the heavy steps must not compete
for memory. State lives in the project database, so the UI polls the
project rather than a separate job API.
"""

from __future__ import annotations

import logging
import shutil
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor, wait
from pathlib import Path
from typing import Any

from . import media, poster, render
from .store import NotFound, ProjectStore

log = logging.getLogger(__name__)

# How long closing Trama Match waits for the job in progress to stop.
SHUTDOWN_WAIT_S = 5.0


class JobRunner:
    def __init__(self, store: ProjectStore, home: Path | None = None):
        self.store = store
        self.home = home
        self._models = None
        self._models_detector = "yolo"   # which detector `_models` holds (option `detector`)
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="trama-match-job")
        self._queued: set[tuple[str, str]] = set()
        self._analyses: set[tuple[str, str]] = set()
        # Imports of outside data queued or running → their own token, cancelled when the analyst stops one.
        self._imports: dict[tuple[str, str], media.CancelToken] = {}
        # The same for exports, with the step each one is at («Clip 3 di 8»): only while it is queued or running.
        self._exports: dict[tuple[str, str], media.CancelToken] = {}
        self._export_steps: dict[tuple[str, str], str] = {}
        self._lock = threading.Lock()
        # Cancelled on shutdown: progress callbacks raise, running ffmpeg processes are terminated.
        self._token = media.CancelToken()
        self._futures: set[Future] = set()
        # The pictures on the match cards (poster.py) have a line of their own, one at a time: a frame costs
        # under a second and little memory, and in the main line it would wait for an hour-long analysis.
        self._poster_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="trama-match-poster")
        self._posters: set[str] = set()   # matches whose picture is queued and not started yet
        # The night queue of several matches (F7), kept next to the matches: it decides what this line runs next.
        from .night_queue import NightQueue

        self.queue = NightQueue(home, self) if home is not None else None

    def _submit(self, fn, *args) -> None:
        if self._token.cancelled:
            return

        def run() -> None:
            with media.cancel_scope(self._token):
                fn(*args)

        future = self._pool.submit(run)
        with self._lock:
            self._futures.add(future)
        future.add_done_callback(self._forget)

    def _forget(self, future: Future) -> None:
        with self._lock:
            self._futures.discard(future)

    def _check(self) -> None:
        """Called from the progress callbacks: stops the job when Trama Match is closing."""
        self._token.check()

    @property
    def stopping(self) -> bool:
        return self._token.cancelled

    def enqueue_proxy(self, project_id: str, video_id: str) -> None:
        key = (project_id, video_id)
        with self._lock:
            if key in self._queued:
                return
            self._queued.add(key)
        self.store.set_proxy_state(project_id, video_id, status="pending", progress=0)
        self._submit(self._run_proxy, project_id, video_id)

    def enqueue_poster(self, project_id: str) -> None:
        """Checks the match's card picture and makes it again if needed; requests while one is waiting become one."""
        with self._lock:
            if self._token.cancelled or project_id in self._posters:
                return
            self._posters.add(project_id)
        try:
            self._poster_pool.submit(self._run_poster, project_id)
        except RuntimeError:   # shut down meanwhile
            with self._lock:
                self._posters.discard(project_id)

    def _run_poster(self, project_id: str) -> None:
        with self._lock:
            self._posters.discard(project_id)   # a change from now on queues it again
        with media.cancel_scope(self._token):
            try:
                poster.refresh_quietly(self.store, project_id)
            except media.Cancelled:
                pass

    def _all_posters(self) -> None:
        """At startup: every match, so those made before F9 get their picture (the others are already up to date)."""
        try:
            ids = [p["id"] for p in self.store.list_projects()]
        except Exception:  # noqa: BLE001 - it is only pictures
            log.exception("posters: list of matches not read")
            return
        for project_id in ids:
            self.enqueue_poster(project_id)

    def resume(self) -> None:
        if not self._token.cancelled:
            try:
                self._poster_pool.submit(self._all_posters)
            except RuntimeError:
                pass
        # The queue first: what it owns it starts again itself, in its order (and never twice).
        owned = self.queue.resume() if self.queue is not None else set()
        for project_id, video_id in self.store.pending_proxies():
            if ("proxy", project_id, video_id) not in owned:
                self.enqueue_proxy(project_id, video_id)
        for project_id, video_id in self.store.interrupted_analyses():
            if ("analysis", project_id, video_id) not in owned:
                self.enqueue_analysis(project_id, video_id)
        # Imports start again: their inputs are on disk and running one twice rewrites what it wrote.
        from .external import imports

        for project_id, job_id in imports.interrupted(self.store):
            self.enqueue_import(project_id, job_id)
        # Exports are not resumed: their graphics were prepared by the interface.
        for project_id, export_id in self.store.interrupted_exports():
            self.store.set_export_state(project_id, export_id, status="error",
                                        error="Interrotto alla chiusura di Trama Match: avvialo di nuovo.")

    def enqueue_analysis(self, project_id: str, video_id: str) -> bool:
        """Queues the analysis unless it is already queued or running (two quick clicks start it once)."""
        key = (project_id, video_id)
        with self._lock:
            if key in self._analyses:
                return False
            self._analyses.add(key)
        try:
            self.store.start_analysis(project_id, video_id)
        except BaseException:
            with self._lock:
                self._analyses.discard(key)
            raise
        self._submit(self._run_analysis, project_id, video_id)
        return True

    # -- the night queue's jobs (night_queue.py): run in this line, one at a time, by the queue's own step --
    def submit_queued(self, fn, *args) -> None:
        self._submit(fn, *args)

    def models_installed(self) -> bool:
        from .vision import models as vision_models

        return self.home is not None and bool(vision_models.describe(self.home)["installed"])

    def run_analysis_now(self, project_id: str, video_id: str) -> bool:
        """Runs a pre-analysis in the calling thread (already this line); False if one is queued or running."""
        key = (project_id, video_id)
        with self._lock:
            if key in self._analyses:
                return False
            self._analyses.add(key)
        try:
            self.store.start_analysis(project_id, video_id)
        except BaseException:
            with self._lock:
                self._analyses.discard(key)
            raise
        self._run_analysis(project_id, video_id)
        return True

    def run_proxy_now(self, project_id: str, video_id: str) -> None:
        with self._lock:
            self._queued.add((project_id, video_id))
        self.store.set_proxy_state(project_id, video_id, status="pending", progress=0)
        self._run_proxy(project_id, video_id)

    def run_export_now(self, project_id: str, export_id: str) -> None:
        with self._lock:
            self._exports.setdefault((project_id, export_id), media.CancelToken())
        self._run_export(project_id, export_id)

    def enqueue_relink(self, project_id: str, video_id: str) -> bool:
        """Queues joining the broken tracks of a saved analysis (vision/relink.py), unless an analysis of it is queued or running."""
        key = (project_id, video_id)
        with self._lock:
            if key in self._analyses:
                return False
            self._analyses.add(key)
        self._submit(self._run_relink, project_id, video_id)
        return True

    def enqueue_export(self, project_id: str, export_id: str) -> None:
        with self._lock:
            self._exports[(project_id, export_id)] = media.CancelToken()
        self._submit(self._run_export, project_id, export_id)

    def cancel_export(self, project_id: str, export_id: str) -> bool:
        """Stops an export queued or running (its ffmpeg is terminated); False when it is neither."""
        with self._lock:
            token = self._exports.get((project_id, export_id))
        if token is None:
            return False
        token.cancel()
        return True

    def export_step(self, project_id: str, export_id: str) -> str:
        """The step a running export is at, in Italian; empty when it is not running."""
        with self._lock:
            return self._export_steps.get((project_id, export_id), "")

    def enqueue_import(self, project_id: str, job_id: str) -> None:
        """Queues an import of outside data (external/imports.py) unless it is already queued or running."""
        key = (project_id, job_id)
        with self._lock:
            if key in self._imports:
                return
            self._imports[key] = media.CancelToken()
        self._submit(self._run_import, project_id, job_id)

    def cancel_import(self, project_id: str, job_id: str) -> bool:
        """Stops an import queued or running; False when it is neither."""
        with self._lock:
            token = self._imports.get((project_id, job_id))
        if token is None:
            return False
        token.cancel()
        return True

    def shutdown(self, timeout: float = SHUTDOWN_WAIT_S) -> None:
        """Stops the job in progress (its ffmpeg is terminated) and drops the queued ones; their state stays in
        the database, so proxies, analyses and imports start again at the next launch."""
        self._token.cancel()
        with self._lock:
            import_tokens = [*self._imports.values(), *self._exports.values()]
        for token in import_tokens:
            token.cancel()
        self._pool.shutdown(wait=False, cancel_futures=True)
        self._poster_pool.shutdown(wait=False, cancel_futures=True)
        with self._lock:
            running = list(self._futures)
        if running:
            wait(running, timeout=timeout)

    def _run_import(self, project_id: str, job_id: str) -> None:
        from .external import imports
        from .external.convert import SyncError
        from .external.load import ExternalError
        from .opendata import SourceError

        key = (project_id, job_id)
        token = self._imports[key]

        def check() -> None:
            self._check()
            if token.cancelled:
                raise imports.ImportCancelled()

        try:
            if token.cancelled or imports.get(self.store, project_id, job_id)["status"] == "cancelled":
                imports.set_state(self.store, project_id, job_id, status="cancelled", error="Importazione annullata.")
                return
            # Its own token: stopping the import also terminates its ffmpeg (the placeholder video of a sample).
            with media.cancel_scope(token):
                summary = imports.run(self.store, self.home, project_id, job_id, check)
            imports.set_state(self.store, project_id, job_id, status="done", progress=1, summary=summary)
        except NotFound:
            pass  # project deleted while queued
        except Exception as exc:  # noqa: BLE001 - report any failure to the UI
            if self.stopping:
                return  # closing: left "running", resumed at the next launch
            try:
                if token.cancelled:
                    imports.set_state(self.store, project_id, job_id, status="cancelled", error="Importazione annullata.")
                    return
                if isinstance(exc, (ExternalError, SyncError, SourceError, media.MediaError)):
                    message = str(exc)
                else:
                    log.exception("import failed for %s/%s", project_id, job_id)
                    message = f"Importazione non riuscita: {exc}"
                imports.set_state(self.store, project_id, job_id, status="error", error=message)
            except NotFound:
                pass
        finally:
            with self._lock:
                self._imports.pop(key, None)
            self.enqueue_poster(project_id)   # a sample match gets its placeholder video here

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
                self._check()
                now = time.monotonic()
                if now - last > 0.5 or value >= 1:
                    last = now
                    self.store.set_proxy_state(project_id, video_id, status="running", progress=value)

            media.make_proxy(src, dst, info, progress)
            self.store.set_proxy_state(project_id, video_id, status="done", progress=1, path=str(dst))
        except NotFound:
            pass  # project or video deleted while queued
        except Exception as exc:  # noqa: BLE001 - report any failure to the UI
            if self.stopping:
                return  # closing: left "running", resumed at the next launch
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
        key = (project_id, export_id)
        with self._lock:
            token = self._exports.setdefault(key, media.CancelToken())

        def finish(**state: Any) -> None:
            # One step under the lock: whoever reads the job as over finds no step and nothing left to cancel.
            with self._lock:
                self._exports.pop(key, None)
                self._export_steps.pop(key, None)
                self.store.set_export_state(project_id, export_id, **state)

        def cancelled() -> None:
            finish(status="cancelled", error="")

        try:
            if token.cancelled:
                cancelled()
                return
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
                self._check()
                token.check()
                now = time.monotonic()
                if now - last > 0.5:
                    last = now
                    self.store.set_export_state(project_id, export_id, status="running", progress=value)

            def step(text: str) -> None:
                token.check()
                with self._lock:
                    self._export_steps[key] = text

            for item in items:
                item.models_home = self.home
            # Its own token: «Annulla» terminates the ffmpeg of this export only.
            # A freeze for a key moment of a report (F10b): written apart, then it goes to the report, not in a folder.
            target = plan.get("report")
            folder = workdir.with_name(f"{workdir.name}-momento") if target else Path(job["folder"])
            try:
                with media.cancel_scope(token):
                    outputs = render.run_export(plan["name"], plan["mode"], items, out, folder, workdir, progress, step)
                if target:
                    self._to_report(target, outputs[0])
                    outputs = []
            finally:
                if target:
                    shutil.rmtree(folder, ignore_errors=True)
            finish(status="done", progress=1, outputs=[str(p) for p in outputs])
        except NotFound:
            pass
        except Exception as exc:  # noqa: BLE001 - report any failure to the UI
            if self.stopping:
                return  # closing: marked as interrupted at the next launch
            try:
                if token.cancelled:
                    cancelled()
                    return
                log.exception("export failed for %s/%s", project_id, export_id)
                finish(status="error", error=str(exc))
            except NotFound:
                pass
        finally:
            with self._lock:
                self._exports.pop(key, None)
                self._export_steps.pop(key, None)
            # The graphics and segments of a failed export are hundreds of MB: never kept.
            shutil.rmtree(workdir, ignore_errors=True)

    def _to_report(self, target: dict, png: Path) -> None:
        """The freeze as the picture of a key moment (JPEG, 1600×900 at most) and the moment in the report."""
        import cv2

        from .reports import ReportFileError, ReportStore

        if self.home is None:
            raise media.MediaError("Report non disponibili")
        reports = ReportStore(self.home)
        report_id, moment = target["report_id"], target.get("moment")
        image = cv2.imread(str(png))
        if image is None:
            raise media.MediaError("Fermo non letto")
        h, w = image.shape[:2]
        scale = min(1.0, 1600 / w, 900 / h)
        if scale < 1:
            image = cv2.resize(image, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
        ok, jpeg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 88])
        if not ok:
            raise media.MediaError("Fermo non convertito in JPEG")
        if target.get("clip"):
            # R2: the picture of a clip of a montage, in place of the one it had.
            try:
                reports.set_clip_image(report_id, target["clip"], jpeg.tobytes())
            except KeyError as exc:
                raise media.MediaError("Il report non c'è più") from exc
            except ReportFileError as exc:
                raise media.MediaError(str(exc)) from exc
            return
        try:
            reports.put_file(report_id, moment["still"], jpeg.tobytes())
            reports.add_moment(report_id, moment)
        except KeyError as exc:
            raise media.MediaError("Il report non c'è più") from exc
        except ReportFileError as exc:
            for kind in ("fermo", "campo"):
                reports.drop_file(report_id, f"moment-{moment['id']}-{kind}.jpg")
            raise media.MediaError(str(exc)) from exc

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
            crop=[float(c) for c in raw.get("crop", [])],
            post=[render.Overlay(o["start"], o["end"], workdir / o["file"]) for o in raw.get("post", [])],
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
            # Read at every analysis: `Dati/visione.json` can be changed without restarting (vision/options.py).
            from .vision import options as vision_options

            opts = vision_options.load(self.home)
            if self._models is None or self._models_detector != opts["detector"]:
                if self.home is None or not vision_models.describe(self.home)["installed"]:
                    raise media.MediaError("Modelli AI non installati: esegui scripts/install-ai.sh")
                try:
                    self._models = vision_models.load(self.home, opts["detector"])
                except FileNotFoundError as exc:
                    raise media.MediaError(str(exc)) from exc
                self._models_detector = opts["detector"]
            self.store.set_analysis_state(project_id, video_id, status="running", progress=0)
            last = 0.0

            def progress(value: float) -> None:
                nonlocal last
                self._check()
                now = time.monotonic()
                if now - last > 1.0:
                    last = now
                    self.store.set_analysis_state(project_id, video_id, status="running", progress=value)

            result = pipeline.analyze(source, self._models, fps=5.0, duration=video["duration"] or None, progress=progress,
                                      options=opts)
            pipeline.save(result, self.store.analysis_path(project_id, video_id))
            project = self.store.get_project(project_id, with_videos=False)
            team_map = guess_team_map((result.get("teams") or {}).get("colors_bgr"), project["home_color"], project["away_color"])
            self.store.set_analysis_state(project_id, video_id, status="done", progress=1,
                                          stats=pipeline.summary(result, diagnose=True), team_map=team_map)
        except NotFound:
            pass
        except Exception as exc:  # noqa: BLE001 - report any failure to the UI
            if self.stopping:
                return  # closing: left "running", resumed at the next launch
            log.exception("analysis failed for %s/%s", project_id, video_id)
            try:
                self.store.set_analysis_state(project_id, video_id, status="error", error=str(exc))
            except NotFound:
                pass
        finally:
            with self._lock:
                self._analyses.discard((project_id, video_id))

    def _run_relink(self, project_id: str, video_id: str) -> None:
        # The analysis stays "done" meanwhile (a few seconds): marked "running", a closing would redo it whole.
        from .vision import pipeline

        try:
            stats = pipeline.relink_saved(self.store.analysis_path(project_id, video_id))
            current = self.store.get_analysis(project_id, video_id)
            if stats is not None and current and current["status"] == "done":
                # New finished_at: the interface loads the joined tracks.
                self.store.set_analysis_state(project_id, video_id, status="done", stats=stats)
        except (NotFound, FileNotFoundError):
            pass
        except Exception:  # noqa: BLE001 - the analysis is left as it was
            log.exception("relinking tracks failed for %s/%s", project_id, video_id)
        finally:
            with self._lock:
                self._analyses.discard((project_id, video_id))


def _hex_to_bgr(value: str) -> tuple[int, int, int] | None:
    value = (value or "").strip().lstrip("#")
    if len(value) == 3:
        value = "".join(c * 2 for c in value)
    try:
        r, g, b = (int(value[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return None
    if len(value) != 6:
        return None
    return b, g, r


DEFAULT_TEAM_MAP = {"0": "home", "1": "away"}


def guess_team_map(colors_bgr: list[list[int]] | None, home_hex: str, away_hex: str) -> dict[str, str]:
    """Which shirt colour cluster is the home team: the pairing closest to the colours set for the match.
    Without two clusters or two valid colours, the default pairing (the analyst can swap it)."""
    home, away = _hex_to_bgr(home_hex), _hex_to_bgr(away_hex)
    if not colors_bgr or len(colors_bgr) < 2 or home is None or away is None:
        return dict(DEFAULT_TEAM_MAP)
    import cv2
    import numpy as np

    def lab(bgr):
        values = [int(min(255, max(0, round(float(v))))) for v in list(bgr)[:3]]
        if len(values) != 3:
            raise ValueError("colour")
        return cv2.cvtColor(np.uint8([[values]]), cv2.COLOR_BGR2LAB)[0, 0].astype(float)

    try:
        c0, c1 = lab(colors_bgr[0]), lab(colors_bgr[1])
        h, a = lab(home), lab(away)
    except (TypeError, ValueError):
        return dict(DEFAULT_TEAM_MAP)
    straight = np.linalg.norm(c0 - h) + np.linalg.norm(c1 - a)
    swapped = np.linalg.norm(c0 - a) + np.linalg.norm(c1 - h)
    return dict(DEFAULT_TEAM_MAP) if straight <= swapped else {"0": "away", "1": "home"}
