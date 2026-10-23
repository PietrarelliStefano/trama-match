"""Video export: cuts, slow motion, freeze frames, dissolves and graphics, with ffmpeg.

The interface sends a render plan. Graphics arrive already drawn as
transparent PNG layers (the same drawing code as the preview), each with
the time window in which it is visible, so what is exported is exactly
what was seen in the editor.

Every item is first rendered to a uniform segment (same size, frame rate
and codecs, graphics burnt in); segments are then joined, by stream copy
when all transitions are cuts, otherwise in one filter graph.
"""

from __future__ import annotations

import contextlib
import functools
import re
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Literal

from .media import MediaError

Progress = Callable[[float], None]


@dataclass(frozen=True)
class Output:
    width: int = 1920
    height: int = 1080
    fps: int = 25
    codec: Literal["h264", "hevc"] = "h264"
    quality: Literal["alta", "media"] = "alta"
    audio: bool = True


@dataclass(frozen=True)
class Overlay:
    start: float
    end: float
    path: Path


@dataclass
class Item:
    kind: Literal["clip", "freeze"]
    source: Path
    has_audio: bool
    name: str = ""
    src_in: float = 0.0
    src_out: float = 0.0
    speed: float = 1.0
    at: float = 0.0
    duration: float = 0.0
    transition: Literal["cut", "dissolve"] = "cut"
    transition_duration: float = 0.0
    overlays: list[Overlay] = field(default_factory=list)

    @property
    def length(self) -> float:
        """Duration in the exported video."""
        if self.kind == "freeze":
            return self.duration
        return max(0.04, (self.src_out - self.src_in) / self.speed)


# -- encoders ------------------------------------------------------------------


@functools.cache
def _encoders() -> str:
    try:
        return subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def video_codec_args(out: Output) -> list[str]:
    """Hardware encoders on the Mac (VideoToolbox), x264/x265 elsewhere."""
    available = _encoders()
    bitrate = {"alta": "16M", "media": "8M"}[out.quality]
    crf = {"alta": "18", "media": "23"}[out.quality]
    if out.codec == "hevc":
        if "hevc_videotoolbox" in available:
            return ["-c:v", "hevc_videotoolbox", "-b:v", bitrate, "-tag:v", "hvc1"]
        if "libx265" in available:
            return ["-c:v", "libx265", "-preset", "fast", "-crf", str(int(crf) + 4), "-tag:v", "hvc1"]
    if "h264_videotoolbox" in available:
        return ["-c:v", "h264_videotoolbox", "-b:v", bitrate]
    return ["-c:v", "libx264", "-preset", "veryfast", "-crf", crf]


AUDIO_ARGS = ["-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2"]


def _atempo(speed: float) -> str:
    """atempo accepts 0.5–2 per stage; chain stages for other speeds."""
    parts = []
    s = speed
    while s < 0.5:
        parts.append("atempo=0.5")
        s /= 0.5
    while s > 2.0:
        parts.append("atempo=2.0")
        s /= 2.0
    parts.append(f"atempo={s:.6f}")
    return ",".join(parts)


def _frame_filter(out: Output) -> str:
    w, h = out.width, out.height
    return (f"scale={w}:{h}:force_original_aspect_ratio=decrease,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps={out.fps},format=yuv420p")


# -- running ffmpeg ------------------------------------------------------------

_OUT_TIME = re.compile(r"^out_time_us=(\d+)")


def _run(cmd: list[str], duration: float, progress: Progress | None) -> None:
    proc = subprocess.Popen([*cmd[:1], "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", *cmd[1:]],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert proc.stdout is not None
    for line in proc.stdout:
        match = _OUT_TIME.match(line.strip())
        if match and progress and duration > 0:
            progress(min(1.0, int(match.group(1)) / 1e6 / duration))
    stderr = proc.stderr.read() if proc.stderr else ""
    if proc.wait() != 0:
        lines = [l for l in stderr.strip().splitlines() if l.strip()]
        raise MediaError(f"Export non riuscito: {lines[-1] if lines else 'errore di ffmpeg'}")
    if progress:
        progress(1.0)


def render_segment(item: Item, out: Output, dest: Path, workdir: Path, progress: Progress | None = None) -> Path:
    """One item → one uniform segment, graphics included."""
    length = item.length
    inputs: list[str] = []
    if item.kind == "clip":
        inputs += ["-ss", f"{item.src_in:.3f}", "-t", f"{item.src_out - item.src_in:.3f}", "-i", str(item.source)]
        video = f"[0:v]setpts=(PTS-STARTPTS)/{item.speed:.6f},{_frame_filter(out)}[base]"
    else:
        still = workdir / f"{dest.stem}_still.png"
        _run(["ffmpeg", "-ss", f"{item.at:.3f}", "-i", str(item.source), "-frames:v", "1", str(still)], 0, None)
        inputs += ["-loop", "1", "-t", f"{length:.3f}", "-i", str(still)]
        video = f"[0:v]{_frame_filter(out)}[base]"

    filters = [video]
    label = "base"
    for index, overlay in enumerate(item.overlays, start=1):
        inputs += ["-loop", "1", "-t", f"{length:.3f}", "-i", str(overlay.path)]
        nxt = f"g{index}"
        filters.append(
            f"[{label}][{index}:v]overlay=0:0:enable='between(t,{overlay.start:.3f},{overlay.end:.3f})'"
            f":eof_action=pass[{nxt}]"
        )
        label = nxt

    audio_index = 1 + len(item.overlays)
    if out.audio and item.kind == "clip" and item.has_audio:
        filters.append(f"[0:a]asetpts=PTS-STARTPTS,{_atempo(item.speed)},aresample=48000,aformat=channel_layouts=stereo[aud]")
        audio_map = ["-map", "[aud]"]
    else:
        # Every segment carries an audio track, so segments can always be joined.
        inputs += ["-f", "lavfi", "-t", f"{length:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
        audio_map = ["-map", f"{audio_index}:a"]

    cmd = ["ffmpeg", *inputs, "-filter_complex", ";".join(filters), "-map", f"[{label}]", *audio_map,
           "-t", f"{length:.3f}", *video_codec_args(out), "-g", str(out.fps * 2), *AUDIO_ARGS,
           "-movflags", "+faststart", str(dest)]
    _run(cmd, length, progress)
    return dest


def join_segments(segments: list[Path], items: list[Item], out: Output, dest: Path, workdir: Path,
                  progress: Progress | None = None) -> Path:
    if len(segments) == 1:
        shutil.copyfile(segments[0], dest)
        return dest
    dissolves = any(it.transition == "dissolve" and it.transition_duration > 0 for it in items[1:])
    if not dissolves:
        listing = workdir / "concat.txt"
        listing.write_text("".join(f"file '{p.as_posix()}'\n" for p in segments), encoding="utf-8")
        _run(["ffmpeg", "-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy",
              "-movflags", "+faststart", str(dest)], 0, progress)
        return dest

    inputs: list[str] = []
    for p in segments:
        inputs += ["-i", str(p)]
    # Same time base on every input: xfade refuses mixed ones (e.g. after a concat).
    filters: list[str] = [
        f"[{k}:v]settb=AVTB,setpts=PTS-STARTPTS[iv{k}];[{k}:a]asetpts=PTS-STARTPTS[ia{k}]" for k in range(len(segments))
    ]
    v, a = "iv0", "ia0"
    total = items[0].length
    for k in range(1, len(segments)):
        item = items[k]
        d = min(item.transition_duration, items[k - 1].length - 0.04, item.length - 0.04)
        nv, na = f"v{k}", f"a{k}"
        if item.transition == "dissolve" and d > 0:
            filters.append(f"[{v}][iv{k}]xfade=transition=fade:duration={d:.3f}:offset={total - d:.3f}[{nv}]")
            filters.append(f"[{a}][ia{k}]acrossfade=d={d:.3f}[{na}]")
            total += item.length - d
        else:
            filters.append(f"[{v}][{a}][iv{k}][ia{k}]concat=n=2:v=1:a=1[{nv}][{na}]")
            total += item.length
        v, a = nv, na
    cmd = ["ffmpeg", *inputs, "-filter_complex", ";".join(filters), "-map", f"[{v}]", "-map", f"[{a}]",
           *video_codec_args(out), *AUDIO_ARGS, "-movflags", "+faststart", str(dest)]
    _run(cmd, total, progress)
    return dest


def sequence_length(items: list[Item]) -> float:
    total = 0.0
    for k, item in enumerate(items):
        total += item.length
        if k > 0 and item.transition == "dissolve" and item.transition_duration > 0:
            total -= min(item.transition_duration, items[k - 1].length - 0.04, item.length - 0.04)
    return total


def unique_path(folder: Path, stem: str, suffix: str = ".mp4") -> Path:
    candidate = folder / f"{stem}{suffix}"
    n = 2
    while candidate.exists():
        candidate = folder / f"{stem} ({n}){suffix}"
        n += 1
    return candidate


def safe_name(name: str, fallback: str = "clip") -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\n\r\t]+', " ", name).strip().strip(".")
    return re.sub(r"\s+", " ", cleaned)[:90] or fallback


@contextlib.contextmanager
def _discard_on_error(path: Path):
    """Never leave a half-written video in the user's folder."""
    try:
        yield
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def run_export(name: str, mode: Literal["sequence", "clips"], items: list[Item], out: Output,
               folder: Path, workdir: Path, progress: Progress | None = None) -> list[Path]:
    """Render a sequence (one file) or each item (one file per clip)."""
    if not items:
        raise MediaError("Niente da esportare: la sequenza è vuota.")
    folder.mkdir(parents=True, exist_ok=True)
    workdir.mkdir(parents=True, exist_ok=True)
    weights = [it.length for it in items]
    join_weight = sequence_length(items) if mode == "sequence" and len(items) > 1 else 0.0
    total = sum(weights) + join_weight
    done = 0.0

    def stage(weight: float) -> Progress:
        def report(fraction: float) -> None:
            if progress:
                progress(min(0.999, (done + fraction * weight) / total))
        return report

    outputs: list[Path] = []
    segments: list[Path] = []
    for index, item in enumerate(items):
        if mode == "clips":
            dest = unique_path(folder, f"{index + 1:02d} {safe_name(item.name)}")
        else:
            dest = workdir / f"seg_{index:03d}.mp4"
        with _discard_on_error(dest):
            render_segment(item, out, dest, workdir, stage(weights[index]))
        done += weights[index]
        (outputs if mode == "clips" else segments).append(dest)

    if mode == "sequence":
        dest = unique_path(folder, safe_name(name, "sequenza"))
        with _discard_on_error(dest):
            join_segments(segments, items, out, dest, workdir, stage(join_weight or 1))
        outputs.append(dest)
    shutil.rmtree(workdir, ignore_errors=True)
    if progress:
        progress(1.0)
    return outputs
