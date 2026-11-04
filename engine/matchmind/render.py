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
import zlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterator, Literal

from . import media
from .media import MediaError

Progress = Callable[[float], None]


@dataclass(frozen=True)
class Output:
    width: int = 1920
    height: int = 1080
    fps: int = 25
    codec: Literal["h264", "hevc"] = "h264"
    quality: Literal["alta", "media", "leggera"] = "alta"
    audio: bool = True


@dataclass(frozen=True)
class Overlay:
    start: float
    end: float
    path: Path


@dataclass
class Item:
    kind: Literal["clip", "freeze", "card"]
    source: Path | None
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
    # Graphics that lie on the pitch: players stay in front of them, using the analysis if there is one.
    under: list[Overlay] = field(default_factory=list)
    analysis: Path | None = None
    # Magnifiers: {"square": bool, "frames": [[frame, spot x, spot y, lens x, lens y, radius, zoom]]}.
    lenses: list[dict] = field(default_factory=list)

    @property
    def length(self) -> float:
        """Duration in the exported video."""
        if self.kind != "clip":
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
    bitrate = {"alta": "16M", "media": "8M", "leggera": "3M"}[out.quality]
    crf = {"alta": "18", "media": "23", "leggera": "28"}[out.quality]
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


CARD_COLOR = "0x15171c"


def _blank_png(width: int, height: int) -> bytes:
    """A fully transparent PNG, written by hand to avoid image libraries."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(kind + data).to_bytes(4, "big")
    row = b"\x00" + b"\x00\x00\x00\x00" * width
    ihdr = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([8, 6, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b"")


def _overlay_listing(item: Item, out: Output, dest: Path, workdir: Path) -> Path:
    """
    All layers of an item as one image sequence. A graphic that moves has a layer
    per frame: one ffmpeg input each would need gigabytes of memory for a few seconds.
    """
    blank = workdir / "_blank.png"
    if not blank.exists():
        blank.write_bytes(_blank_png(out.width, out.height))

    def entry(path: Path, seconds: float | None = None) -> str:
        quoted = path.as_posix().replace("'", "'\\''")
        return f"file '{quoted}'\n" + (f"duration {seconds:.4f}\n" if seconds is not None else "")

    lines = ["ffconcat version 1.0\n"]
    cursor = 0.0
    for overlay in sorted(item.overlays, key=lambda o: o.start):
        if overlay.start > cursor + 1e-4:
            lines.append(entry(blank, overlay.start - cursor))
        lines.append(entry(overlay.path, max(0.001, overlay.end - overlay.start)))
        cursor = overlay.end
    # The last entry of a listing has no length of its own: end on nothing.
    lines.append(entry(blank))
    listing = workdir / f"{dest.stem}_layers.txt"
    listing.write_text("".join(lines), encoding="utf-8")
    return listing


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


def _frames_of(item: Item, out: Output, workdir: Path, stem: str) -> Iterator[bytes]:
    """The picture of an item before graphics, frame by frame, as raw BGR."""
    size = out.width * out.height * 3
    count = max(1, round(item.length * out.fps))
    if item.kind == "clip":
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{item.src_in:.3f}",
               "-t", f"{item.src_out - item.src_in:.3f}", "-i", str(item.source),
               "-vf", f"setpts=(PTS-STARTPTS)/{item.speed:.6f},{_frame_filter(out)}",
               "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"]
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        assert proc.stdout is not None
        last = None
        try:
            for _ in range(count):
                buf = proc.stdout.read(size)
                if len(buf) == size:
                    last = buf
                if last is None:
                    raise MediaError("Export non riuscito: non riesco a leggere il video")
                yield last
        finally:
            proc.stdout.close()
            proc.kill()
            proc.wait()
        return
    raw = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{item.at:.3f}", "-i", str(item.source),
                          "-frames:v", "1", "-vf", _frame_filter(out), "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"],
                         capture_output=True).stdout
    if len(raw) < size:
        raise MediaError("Export non riuscito: non riesco a leggere il fermo immagine")
    for _ in range(count):
        yield raw[:size]


def _video_fit(item: Item, out: Output) -> tuple[float, float, float, float]:
    """Where the video lies in the output frame (it is centred with bars when not 16:9)."""
    info = media.probe(item.source)
    w, h = info.width, info.height
    k = min(out.width / w, out.height / h)
    fw, fh = w * k, h * k
    return (out.width - fw) / 2, (out.height - fh) / 2, fw, fh


def apply_lens(frame, row: list[float], square: bool) -> None:
    """Magnifies a spot of the frame into the lens, in place, working from the frame's own pixels."""
    import cv2
    import numpy as np

    h, w = frame.shape[:2]
    _, tx, ty, cx, cy, radius, zoom = row
    r = radius * w
    if r < 1:
        return
    px, py = cx * w, cy * h
    x0, y0 = int(np.floor(px - r)) - 1, int(np.floor(py - r)) - 1
    size = int(np.ceil(r * 2)) + 3
    # Destination (x0 + u, y0 + v) shows the source around (tx, ty): sub-pixel, so a moving lens does not shake.
    matrix = np.array([[zoom, 0, px - x0 - zoom * tx * w], [0, zoom, py - y0 - zoom * ty * h]], dtype=np.float64)
    patch = cv2.warpAffine(frame, matrix, (size, size), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
    # Antialiased at four times the size.
    big = np.zeros((size * 4, size * 4), np.uint8)
    centre = (int(round((px - x0) * 4)), int(round((py - y0) * 4)))
    if square:
        cv2.rectangle(big, (int(round((px - x0 - r) * 4)), int(round((py - y0 - r) * 4))),
                      (int(round((px - x0 + r) * 4)), int(round((py - y0 + r) * 4))), 255, -1)
    else:
        cv2.circle(big, centre, int(round(r * 4)), 255, -1)
    alpha = cv2.resize(big, (size, size), interpolation=cv2.INTER_AREA).astype(np.float32)[..., None] / 255.0
    X0, Y0, X1, Y1 = max(0, x0), max(0, y0), min(w, x0 + size), min(h, y0 + size)
    if X1 <= X0 or Y1 <= Y0:
        return
    a = alpha[Y0 - y0:Y1 - y0, X0 - x0:X1 - x0]
    part = frame[Y0:Y1, X0:X1].astype(np.float32)
    frame[Y0:Y1, X0:X1] = (part * (1 - a) + patch[Y0 - y0:Y1 - y0, X0 - x0:X1 - x0].astype(np.float32) * a).astype(np.uint8)


def _composite_under(item: Item, out: Output, dest: Path, workdir: Path, progress: Progress | None) -> Path:
    """The item's picture with the graphics that lie under the players and the magnifiers, as an intermediate video."""
    import cv2
    import numpy as np

    from .vision import ground, pitchkey, playermask, pointtrack

    samples: list[dict] = []
    if item.analysis is not None and item.analysis.is_file():
        samples = pointtrack.load_samples(item.analysis)
    times = [s["t"] for s in samples]
    fit = _video_fit(item, out)
    camera: list[dict] = []
    if samples:
        info = media.probe(item.source)
        first, last = (item.at, item.at) if item.kind == "freeze" else (item.src_in, item.src_out)
        camera = ground.stretch(item.source, item.analysis, first, last, info.width, info.height)
    path = workdir / f"{dest.stem}_under.mkv"
    encode = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "12"] if "libx264" in _encoders() else ["-c:v", "ffv1"]
    writer = subprocess.Popen(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
                               "-s", f"{out.width}x{out.height}", "-r", str(out.fps), "-i", "pipe:0", "-an", *encode, str(path)],
                              stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert writer.stdin is not None
    spans = sorted(item.under, key=lambda o: o.start)
    lens_rows = [(lens, {int(row[0]): row for row in lens["frames"]}) for lens in item.lenses]
    current: Path | None = None
    layer = rgb = alpha = None
    region = (0, 0, 0, 0)
    count = max(1, round(item.length * out.fps))
    try:
        for n, raw in enumerate(_frames_of(item, out, workdir, dest.stem)):
            t = n / out.fps
            span = next((o for o in spans if o.start <= t < o.end), None)
            glasses = [(lens["square"], rows[n]) for lens, rows in lens_rows if n in rows]
            if span is None and not glasses:
                writer.stdin.write(raw)
                continue
            frame = np.frombuffer(raw, np.uint8).reshape(out.height, out.width, 3).copy()
            if span is None:
                for is_square, row in glasses:
                    apply_lens(frame, row, is_square)
                writer.stdin.write(frame.tobytes())
                continue
            if span.path != current:
                current = span.path
                layer = cv2.imread(str(span.path), cv2.IMREAD_UNCHANGED)
                if layer is None or layer.ndim != 3 or layer.shape[2] != 4:
                    raise MediaError("Export non riuscito: grafica non leggibile")
                ys, xs = np.nonzero(layer[:, :, 3])
                region = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1) if len(xs) else (0, 0, 0, 0)
                rgb = layer[:, :, :3].astype(np.float32)
                alpha = layer[:, :, 3].astype(np.float32) / 255.0
            x0, y0, x1, y1 = region
            if x1 <= x0:
                for is_square, row in glasses:
                    apply_lens(frame, row, is_square)
                writer.stdin.write(frame.tobytes())
                continue
            source_t = item.at if item.kind == "freeze" else item.src_in + t * item.speed
            a = alpha[y0:y1, x0:x1]
            # The boxes of the analysis, when there is one, and in any case the chroma key of the pitch.
            boxes = playermask.boxes_at(samples, times, source_t) if samples else []
            pitch = ground.matrix_at(camera, source_t) if samples else None
            if samples:
                mask = playermask.player_mask(frame, boxes, fit, region, pitch)
                a = a * (1 - mask[y0:y1, x0:x1])
            fx, fy, fw, fh = (int(v) for v in fit)
            # The calibration is in frame coordinates: it only serves the key when the video fills the frame.
            whole = fx == 0 and fy == 0 and fw == out.width and fh == out.height
            keyed = pitchkey.in_front(frame[fy:fy + fh, fx:fx + fw], pitch if whole else None, boxes)
            if keyed is not None:
                full = np.zeros(frame.shape[:2], np.float32)
                full[fy:fy + fh, fx:fx + fw] = keyed
                a = a * (1 - full[y0:y1, x0:x1])
            part = frame[y0:y1, x0:x1].astype(np.float32)
            frame[y0:y1, x0:x1] = (part * (1 - a[..., None]) + rgb[y0:y1, x0:x1] * a[..., None]).astype(np.uint8)
            for is_square, row in glasses:
                apply_lens(frame, row, is_square)
            writer.stdin.write(frame.tobytes())
            if progress and n % 10 == 0:
                progress(n / count)
    finally:
        writer.stdin.close()
        writer.wait()
    if writer.returncode != 0:
        raise MediaError("Export non riuscito: grafiche sotto i giocatori")
    return path


def render_segment(item: Item, out: Output, dest: Path, workdir: Path, progress: Progress | None = None) -> Path:
    """One item → one uniform segment, graphics included."""
    length = item.length
    inputs: list[str] = []
    if item.kind == "clip":
        inputs += ["-ss", f"{item.src_in:.3f}", "-t", f"{item.src_out - item.src_in:.3f}", "-i", str(item.source)]
        video = f"[0:v]setpts=(PTS-STARTPTS)/{item.speed:.6f},{_frame_filter(out)}[base]"
    elif item.kind == "card":
        inputs += ["-f", "lavfi", "-t", f"{length:.3f}", "-i", f"color=c={CARD_COLOR}:s={out.width}x{out.height}:r={out.fps}"]
        video = f"[0:v]{_frame_filter(out)}[base]"
    else:
        still = workdir / f"{dest.stem}_still.png"
        _run(["ffmpeg", "-ss", f"{item.at:.3f}", "-i", str(item.source), "-frames:v", "1", str(still)], 0, None)
        inputs += ["-loop", "1", "-t", f"{length:.3f}", "-i", str(still)]
        video = f"[0:v]{_frame_filter(out)}[base]"

    next_input = 1
    if item.under or item.lenses:
        half = (lambda f: progress(f * 0.5)) if progress else None
        prepared = _composite_under(item, out, dest, workdir, half)
        if progress:
            outer = progress
            progress = lambda f: outer(0.5 + f * 0.5)  # noqa: E731
        inputs += ["-i", str(prepared)]
        video = f"[{next_input}:v]fps={out.fps},setsar=1,format=yuv420p[base]"
        next_input += 1
    filters = [video]
    label = "base"
    if item.overlays:
        inputs += ["-f", "concat", "-safe", "0", "-i", str(_overlay_listing(item, out, dest, workdir))]
        filters.append(f"[base][{next_input}:v]overlay=0:0:eof_action=repeat[graphics]")
        label = "graphics"
        next_input += 1

    if out.audio and item.kind == "clip" and item.has_audio:
        filters.append(f"[0:a]asetpts=PTS-STARTPTS,{_atempo(item.speed)},aresample=48000,aformat=channel_layouts=stereo[aud]")
        audio_map = ["-map", "[aud]"]
    else:
        # Every segment carries an audio track, so segments can always be joined.
        inputs += ["-f", "lavfi", "-t", f"{length:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
        audio_map = ["-map", f"{next_input}:a"]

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
