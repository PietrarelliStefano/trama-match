"""Video inspection (ffprobe) and proxy generation (ffmpeg)."""

from __future__ import annotations

import functools
import json
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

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
    return ProbeResult(
        duration=round(duration, 3),
        fps=_parse_rate(video.get("avg_frame_rate") or video.get("r_frame_rate") or "0/1"),
        width=int(video.get("width") or 0),
        height=int(video.get("height") or 0),
        video_codec=video.get("codec_name", ""),
        audio_codec=audio.get("codec_name", "") if audio else "",
        container=fmt.get("format_name", ""),
        size_bytes=int(fmt.get("size") or path.stat().st_size),
        extension=path.suffix.lower(),
    )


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
    cmd = ["ffmpeg", "-hide_banner", "-y", "-nostdin", "-i", str(src),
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
    proc = subprocess.Popen(proxy_command(src, tmp, info), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True)
    assert proc.stdout is not None
    for line in proc.stdout:
        match = _OUT_TIME.match(line.strip())
        if match and on_progress and info.duration > 0:
            on_progress(min(1.0, int(match.group(1)) / 1e6 / info.duration))
    stderr = proc.stderr.read() if proc.stderr else ""
    if proc.wait() != 0:
        tmp.unlink(missing_ok=True)
        tail = stderr.strip().splitlines()[-1:] or ["errore sconosciuto"]
        raise MediaError(f"Conversione non riuscita: {tail[0]}")
    tmp.replace(dst)
    if on_progress:
        on_progress(1.0)
