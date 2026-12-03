"""Video inspection (ffprobe) and proxy generation (ffmpeg)."""

from __future__ import annotations

import contextlib
import functools
import json
import re
import shutil
import subprocess
import threading
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterator

VIDEO_EXTENSIONS = {
    ".mp4", ".m4v", ".mov", ".mkv", ".avi", ".mts", ".m2ts", ".ts", ".webm", ".wmv", ".mpg", ".mpeg",
}

# What Chromium/WebKit on macOS decode natively, so the original file can be
# streamed as-is with no waiting.
PLAYABLE_CONTAINERS = {"mov", "mp4", "m4a", "3gp", "3g2", "mj2", "webm"}
PLAYABLE_VIDEO_CODECS = {"h264", "hevc", "vp8", "vp9", "av1"}
PLAYABLE_AUDIO_CODECS = {"", "aac", "mp3", "opus", "vorbis", "alac", "flac"}


class MediaError(Exception):
    """A file that cannot be read as a video."""


class Cancelled(MediaError):
    """The work was stopped because Trama Match is closing."""

    def __init__(self, message: str = "Interrotto alla chiusura di Trama Match.") -> None:
        super().__init__(message)


# -- stopping the work in progress -----------------------------------------------


class CancelToken:
    """Shared by a job runner and the subprocesses its jobs start: cancelling it stops them all."""

    def __init__(self) -> None:
        self._event = threading.Event()
        self._lock = threading.Lock()
        self._procs: set[subprocess.Popen] = set()

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()

    def check(self) -> None:
        if self._event.is_set():
            raise Cancelled()

    def cancel(self) -> None:
        self._event.set()
        with self._lock:
            procs = list(self._procs)
        for proc in procs:
            with contextlib.suppress(OSError):
                proc.terminate()

    def _add(self, proc: subprocess.Popen) -> None:
        with self._lock:
            self._procs.add(proc)
        if self._event.is_set():
            with contextlib.suppress(OSError):
                proc.terminate()

    def _discard(self, proc: subprocess.Popen) -> None:
        with self._lock:
            self._procs.discard(proc)


_local = threading.local()


@contextlib.contextmanager
def cancel_scope(token: CancelToken | None) -> Iterator[None]:
    """Subprocesses started by this thread inside the block are stopped when the token is cancelled."""
    before = getattr(_local, "token", None)
    _local.token = token
    try:
        yield
    finally:
        _local.token = before


def current_token() -> CancelToken | None:
    return getattr(_local, "token", None)


def check_cancelled() -> None:
    token = current_token()
    if token is not None:
        token.check()


@contextlib.contextmanager
def tracked(proc: subprocess.Popen) -> Iterator[subprocess.Popen]:
    """Registers a running subprocess with the thread's cancel token (if any); kills it if left running."""
    token = current_token()
    if token is not None:
        token._add(proc)
    try:
        yield proc
    finally:
        if token is not None:
            token._discard(proc)
        if proc.poll() is None:
            with contextlib.suppress(OSError):
                proc.kill()
            proc.wait()


def run_streaming(cmd: list[str], on_line: Callable[[str], None] | None = None, tail: int = 20) -> tuple[int, list[str]]:
    """Runs a command reading its stdout line by line, while a thread drains stderr keeping only its last lines:
    reading stderr only at the end blocks ffmpeg as soon as it writes more than the pipe holds (64 KB)."""
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                            text=True, errors="replace")
    assert proc.stdout is not None and proc.stderr is not None
    last: deque[str] = deque(maxlen=tail)
    stderr = proc.stderr

    def drain() -> None:
        with contextlib.suppress(OSError, ValueError):
            for line in stderr:
                if line.strip():
                    last.append(line.rstrip())

    reader = threading.Thread(target=drain, name="ffmpeg-stderr", daemon=True)
    reader.start()
    try:
        with tracked(proc):
            for line in proc.stdout:
                if on_line is not None:
                    on_line(line)
            code = proc.wait()
    finally:
        reader.join(timeout=5)
        proc.stdout.close()
        stderr.close()
    check_cancelled()
    return code, list(last)


@dataclass(frozen=True)
class ProbeResult:
    duration: float
    fps: float
    width: int
    height: int
    video_codec: str
    audio_codec: str
    container: str
    size_bytes: int
    extension: str = ""

    @property
    def playable(self) -> bool:
        containers = set(self.container.split(","))
        if "matroska" in containers and self.extension != ".webm":
            # ffprobe reports MKV as "matroska,webm"; only real WebM plays in Safari.
            return False
        return (
            bool(containers & PLAYABLE_CONTAINERS)
            and self.video_codec in PLAYABLE_VIDEO_CODECS
            and self.audio_codec in PLAYABLE_AUDIO_CODECS
        )

    @property
    def can_remux(self) -> bool:
        """Codec is fine, only the container is not: rewrap without re-encoding."""
        return self.video_codec in {"h264", "hevc"}


SAME_DURATION_S = 1.0


def same_duration(a: float, b: float) -> bool:
    """Whether two files can be the same video: «Trova il file…» accepts a moved video only if it lasts as long."""
    return abs(float(a or 0) - float(b or 0)) <= SAME_DURATION_S


def clock(seconds: float) -> str:
    """Minutes and seconds as the analyst reads a match: 92:05 (the minutes go past 60)."""
    total = max(0, int(round(seconds or 0)))
    return f"{total // 60}:{total % 60:02d}"


def require_tools() -> None:
    missing = [tool for tool in ("ffmpeg", "ffprobe") if shutil.which(tool) is None]
    if missing:
        raise MediaError(f"Strumenti mancanti: {', '.join(missing)}. Installa ffmpeg.")


def _parse_rate(rate: str) -> float:
    try:
        num, _, den = rate.partition("/")
        value = float(num) / float(den or 1)
    except (ValueError, ZeroDivisionError):
        return 0.0
    return round(value, 3)


def _rotation(video: dict) -> int:
    """Degrees the picture is turned when shown (ffmpeg turns it while decoding)."""
    for side in video.get("side_data_list") or []:
        if "rotation" in side:
            try:
                return int(round(float(side["rotation"]))) % 360
            except (TypeError, ValueError):
                pass
    try:
        return int((video.get("tags") or {}).get("rotate") or 0) % 360
    except ValueError:
        return 0


def _sar(video: dict) -> float:
    try:
        num, _, den = str(video.get("sample_aspect_ratio") or "1:1").partition(":")
        value = float(num) / float(den or 1)
    except (ValueError, ZeroDivisionError):
        return 1.0
    return value if value > 0 else 1.0


def display_size(video: dict) -> tuple[int, int]:
    """Width and height as the video is shown: non-square pixels (HDV 1440×1080, SD TV 720×576) widened,
    a rotated phone video turned. The same as ffmpeg's frames after `scale=iw*sar:ih` and autorotation."""
    width, height = int(video.get("width") or 0), int(video.get("height") or 0)
    sar = _sar(video)
    if abs(sar - 1) > 1e-3:
        width = int(round(width * sar / 2)) * 2
    if _rotation(video) in (90, 270):
        width, height = height, width
    return width, height


def probe(path: Path) -> ProbeResult:
    require_tools()
    if not path.is_file():
        raise MediaError(f"File non trovato: {path}")
    proc = subprocess.run(
        [
            "ffprobe", "-v", "error", "-print_format", "json",
            "-show_format", "-show_streams", str(path),
        ],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if proc.returncode != 0:
        raise MediaError(f"Il file non sembra un video leggibile: {path.name}")
    info = json.loads(proc.stdout or "{}")
    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"
                  and not s.get("disposition", {}).get("attached_pic")), None)
    if video is None:
        raise MediaError(f"Nessuna traccia video in {path.name}")
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt = info.get("format", {})
    duration = float(fmt.get("duration") or video.get("duration") or 0)
    width, height = display_size(video)
    return ProbeResult(
        duration=round(duration, 3),
        fps=_parse_rate(video.get("avg_frame_rate") or video.get("r_frame_rate") or "0/1"),
        width=width,
        height=height,
        video_codec=video.get("codec_name", ""),
        audio_codec=audio.get("codec_name", "") if audio else "",
        container=fmt.get("format_name", ""),
        size_bytes=int(fmt.get("size") or path.stat().st_size),
        extension=path.suffix.lower(),
    )


@functools.lru_cache(maxsize=64)
def _probe_cached(path: str, mtime_ns: int, size: int) -> ProbeResult:
    return probe(Path(path))


def probe_cached(path: Path) -> ProbeResult:
    """`probe`, remembered while the file stays the same (an export asks several times for each item)."""
    try:
        st = path.stat()
    except OSError:
        return probe(path)
    return _probe_cached(str(path), st.st_mtime_ns, st.st_size)


@functools.cache
def _hardware_h264_encoder() -> str | None:
    """VideoToolbox on Apple Silicon makes proxies several times faster."""
    try:
        out = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"],
                             capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return "h264_videotoolbox" if "h264_videotoolbox" in out else None


def proxy_command(src: Path, dst: Path, info: ProbeResult) -> list[str]:
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-nostdin", "-i", str(src),
           "-map", "0:v:0", "-map", "0:a:0?"]
    if info.can_remux:
        cmd += ["-c:v", "copy"]
        if info.video_codec == "hevc":
            cmd += ["-tag:v", "hvc1"]  # required by Safari/WebKit for HEVC in MP4
    else:
        encoder = _hardware_h264_encoder()
        if encoder:
            cmd += ["-c:v", encoder, "-b:v", "8M"]
        else:
            cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]
        cmd += ["-pix_fmt", "yuv420p"]
    cmd += ["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
            "-progress", "pipe:1", "-nostats", str(dst)]
    return cmd


_OUT_TIME = re.compile(r"^out_time_us=(\d+)")


def make_proxy(
    src: Path,
    dst: Path,
    info: ProbeResult,
    on_progress: Callable[[float], None] | None = None,
) -> None:
    """Write a browser-playable MP4 next to the project; reports progress 0..1."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".part.mp4")

    def line(text: str) -> None:
        match = _OUT_TIME.match(text.strip())
        if match and on_progress and info.duration > 0:
            on_progress(min(1.0, int(match.group(1)) / 1e6 / info.duration))

    try:
        code, tail = run_streaming(proxy_command(src, tmp, info), line)
        if code != 0:
            raise MediaError(f"Conversione non riuscita: {tail[-1] if tail else 'errore sconosciuto'}")
        tmp.replace(dst)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    if on_progress:
        on_progress(1.0)
