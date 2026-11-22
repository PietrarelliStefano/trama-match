"""Decoding video frames at a fixed rate with ffmpeg (any codec ffmpeg reads)."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Iterator

import numpy as np

from ..media import check_cancelled, tracked


def read_frames(path: Path, fps: float, width: int, height: int,
                start: float = 0.0, duration: float | None = None) -> Iterator[tuple[float, np.ndarray]]:
    """Yield (time in seconds, BGR frame) sampled `fps` times per second."""
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin"]
    if start > 0:
        cmd += ["-ss", f"{start:.3f}"]
    cmd += ["-i", str(path)]
    if duration is not None:
        cmd += ["-t", f"{duration:.3f}"]
    # Square pixels first (HDV, SD TV): `width`×`height` are the display size of `media.probe`.
    cmd += ["-vf", f"scale='round(iw*sar/2)*2':ih,setsar=1,fps={fps},scale={width}:{height}:flags=area", "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"]
    # stderr is not read: a pipe nobody empties blocks ffmpeg once a damaged video fills it with warnings.
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    assert proc.stdout is not None
    size = width * height * 3
    index = 0
    with tracked(proc):
        try:
            while True:
                buf = proc.stdout.read(size)
                if len(buf) < size:
                    break
                yield start + index / fps, np.frombuffer(buf, np.uint8).reshape(height, width, 3)
                index += 1
        finally:
            proc.stdout.close()
    # A decoder stopped because Trama Match is closing is not the end of the video.
    check_cancelled()
