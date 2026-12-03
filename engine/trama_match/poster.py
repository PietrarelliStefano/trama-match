"""The picture at the top of a match's card in the list of matches (F9, `docs/PROGETTAZIONE.md` §3.0).

One frame of the match's first video, at its kickoff (10% of the way in without one), in `cache/poster.jpg`.
`cache/poster.json` says what it was made from, so it is made again only when the first video, its file or the
instant change. The video itself is only read.
"""

from __future__ import annotations

import json
import logging
import subprocess
from pathlib import Path
from typing import Any

from . import media
from .store import EXTERNAL_PART, POSTER_FILE, NotFound, ProjectStore

log = logging.getLogger(__name__)

WIDTH = 640
FALLBACK_SHARE = 0.10   # where in the video without a kickoff
QUALITY = 5             # ffmpeg's -q:v for JPEG (2 best … 31 worst): about 40 KB at 640 px
TIMEOUT_S = 60


def poster_path(store: ProjectStore, project_id: str) -> Path:
    return store.cache_dir(project_id) / POSTER_FILE


def _record_path(store: ProjectStore, project_id: str) -> Path:
    return store.cache_dir(project_id) / "poster.json"


def wanted(project: dict[str, Any]) -> dict[str, Any] | None:
    """Which frame the card should show: the first video of the match (outside clips do not count), at its
    kickoff, or at 10% when the kickoff is not set or past the end. None without videos."""
    videos = [v for v in project.get("videos", []) if v["part"] != EXTERNAL_PART]
    if not videos:
        return None
    first = videos[0]   # already in the order of the match page (position, created_at)
    duration = float(first.get("duration") or 0)
    kickoff = first.get("kickoff_offset")
    if kickoff is not None and 0 <= kickoff < duration:
        at = float(kickoff)
    else:
        at = duration * FALLBACK_SHARE
    return {"video_id": first["id"], "path": first["path"], "at": round(at, 3)}


def _recorded(store: ProjectStore, project_id: str) -> dict[str, Any] | None:
    try:
        data = json.loads(_record_path(store, project_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _source(video: dict[str, Any]) -> Path | None:
    """The original when it is there (ffmpeg reads it even when the browser could not play it), else the proxy."""
    original = Path(video["path"])
    if original.is_file():
        return original
    proxy = video.get("proxy_path") or ""
    if video.get("proxy_status") == "done" and proxy and Path(proxy).is_file():
        return Path(proxy)
    return None


def command(src: Path, dst: Path, at: float) -> list[str]:
    return ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-nostdin",
            "-ss", f"{max(0.0, at):.3f}", "-i", str(src), "-map", "0:v:0", "-frames:v", "1",
            "-vf", f"scale=trunc(iw*sar/2)*2:ih,setsar=1,scale={WIDTH}:-2",
            "-q:v", str(QUALITY), "-f", "image2", "-c:v", "mjpeg", str(dst)]


def _grab(src: Path, dst: Path, at: float) -> bool:
    tmp = dst.with_name(dst.stem + ".part.jpg")
    try:
        proc = subprocess.Popen(command(src, tmp, at), stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        with media.tracked(proc):
            try:
                code = proc.wait(timeout=TIMEOUT_S)
            except subprocess.TimeoutExpired:
                code = -1
        media.check_cancelled()
        if code != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
            return False
        tmp.replace(dst)
        return True
    finally:
        tmp.unlink(missing_ok=True)


def refresh(store: ProjectStore, project_id: str) -> str:
    """Makes the picture again if what it should show changed. Returns what happened: "made", "same",
    "removed" (no videos), "kept" (the video file is not reachable: the last picture stays) or "failed"."""
    project = store.get_project(project_id)
    want = wanted(project)
    picture, record = poster_path(store, project_id), _record_path(store, project_id)
    if want is None:
        existed = picture.exists() or record.exists()
        picture.unlink(missing_ok=True)
        record.unlink(missing_ok=True)
        return "removed" if existed else "same"
    if picture.is_file() and _recorded(store, project_id) == want:
        return "same"
    video = next(v for v in project["videos"] if v["id"] == want["video_id"])
    src = _source(video)
    if src is None:
        return "kept"
    picture.parent.mkdir(parents=True, exist_ok=True)
    if not _grab(src, picture, want["at"]):
        log.warning("poster not made for %s from %s at %.1f s", project_id, src, want["at"])
        return "failed"
    record.write_text(json.dumps(want, ensure_ascii=False), encoding="utf-8")
    return "made"


def refresh_quietly(store: ProjectStore, project_id: str) -> None:
    """For the job runner: a missing picture never bothers the analyst, only the log."""
    try:
        refresh(store, project_id)
    except NotFound:
        pass   # match deleted meanwhile
    except media.Cancelled:
        raise
    except Exception:  # noqa: BLE001 - it is only a picture
        log.exception("poster failed for %s", project_id)
