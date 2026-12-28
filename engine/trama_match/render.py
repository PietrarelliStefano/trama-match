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
import math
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
# Called with the step in progress, in Italian, as the Export page shows it («Clip 3 di 8», «Unisco»).
Step = Callable[[str], None]

# What a frame costs compared with encoding one, so that the bar moves at about the same pace through every
# step: a frame with a graphic under the players is masked here (the slow part); the other frames of such an
# item only pass through one more encoding; joining by copy only rewrites the file.
UNDER_COST = 8.0
PASS_COST = 1.0
XFADE_COST = 0.6
COPY_COST = 0.02


@dataclass(frozen=True)
class Output:
    width: int = 1920
    height: int = 1080
    fps: int = 25
    codec: Literal["h264", "hevc"] = "h264"
    quality: Literal["alta", "media", "leggera"] = "alta"
    audio: bool = True
    # Vertical and square formats (F6): size of the video once the window is cut from the composition (0 = no cut).
    crop_width: int = 0
    crop_height: int = 0

    @property
    def cut(self) -> bool:
        return self.crop_width > 0 and self.crop_height > 0

    @property
    def size(self) -> tuple[int, int]:
        """Size of the exported video."""
        return (self.crop_width, self.crop_height) if self.cut else (self.width, self.height)

    @property
    def window(self) -> int:
        """Width in pixels of the window cut from the composition, at full height (even, for the encoders)."""
        return _even(self.height * self.crop_width / self.crop_height) if self.cut else self.width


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
    # Where the optional player-shape model may be installed ($TRAMA_MATCH_HOME).
    models_home: Path | None = None
    # Magnifiers: {"square": bool, "frames": [[frame, spot x, spot y, lens x, lens y, radius, zoom]]}.
    lenses: list[dict] = field(default_factory=list)
    # Cut formats: centre of the window (0..1 across the composition) at each frame, or one value for the item.
    crop: list[float] = field(default_factory=list)
    # Layers at the size of the cut video, laid over it after the cut (the banner).
    post: list[Overlay] = field(default_factory=list)

    @property
    def length(self) -> float:
        """Duration in the exported video."""
        if self.kind != "clip":
            return self.duration
        return max(0.04, (self.src_out - self.src_in) / self.speed)

    def frames(self, fps: int) -> int:
        """Frames of the item in the exported video: every length is a whole number of frames,
        or the dissolves' offsets drift from the segments and the sound runs ahead of the picture."""
        return max(1, _whole_frames(self.length, fps))


def _even(value: float) -> int:
    """Nearest even number, halves away as in the interface (Math.round of the half)."""
    return int(math.floor(value / 2 + 0.5)) * 2


def _whole_frames(seconds: float, fps: int) -> int:
    """Seconds to frames, halves rounded up (Python's round() would make 12.5 → 12 but 13.5 → 14)."""
    return int(seconds * fps + 0.5 + 1e-9)


# What the preview leaves between two dissolves (app/src/editor/model.ts `layout`): never three items at once.
OVERLAP_MARGIN = 0.04


def overlap_frames(items: list[Item], fps: int) -> list[int]:
    """Frames each item overlaps the previous one (its dissolve), clamped as `layout` clamps `overlapIn`:
    at most the previous item's length minus its own dissolve minus 0.04 s, and the item's length minus 0.04 s."""
    out: list[int] = []
    for k, item in enumerate(items):
        if k == 0 or item.transition != "dissolve" or item.transition_duration <= 0:
            out.append(0)
            continue
        prev_len = items[k - 1].frames(fps) / fps
        free = prev_len - out[k - 1] / fps - OVERLAP_MARGIN
        own = item.frames(fps) / fps - OVERLAP_MARGIN
        limit = min(free, own)
        d = min(_whole_frames(item.transition_duration, fps), int(limit * fps + 1e-6))
        out.append(max(0, d))
    return out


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


def _overlay_listing(overlays: list[Overlay], size: tuple[int, int], dest: Path, workdir: Path, suffix: str = "layers") -> Path:
    """
    All layers of an item as one image sequence. A graphic that moves has a layer
    per frame: one ffmpeg input each would need gigabytes of memory for a few seconds.
    """
    blank = workdir / ("_blank.png" if size == (1920, 1080) else f"_blank_{size[0]}x{size[1]}.png")
    if not blank.exists():
        blank.write_bytes(_blank_png(*size))

    def entry(path: Path, seconds: float | None = None) -> str:
        return f"file {_quote(path)}\n" + (f"duration {seconds:.4f}\n" if seconds is not None else "")

    lines = ["ffconcat version 1.0\n"]
    cursor = 0.0
    for overlay in sorted(overlays, key=lambda o: o.start):
        if overlay.start > cursor + 1e-4:
            lines.append(entry(blank, overlay.start - cursor))
        lines.append(entry(overlay.path, max(0.001, overlay.end - overlay.start)))
        cursor = overlay.end
    # The last entry of a listing has no length of its own: end on nothing.
    lines.append(entry(blank))
    listing = workdir / f"{dest.stem}_{suffix}.txt"
    listing.write_text("".join(lines), encoding="utf-8")
    return listing


# Square pixels first: HDV (1440×1080) and SD TV (720×576) videos have wide pixels. ffmpeg has already
# turned a rotated video while decoding; `media.probe` gives the same display size.
SQUARE_PIXELS = "scale='round(iw*sar/2)*2':ih,setsar=1"


def _frame_filter(out: Output, size: tuple[int, int] | None = None) -> str:
    w, h = size or (out.width, out.height)
    return (f"{SQUARE_PIXELS},scale={w}:{h}:force_original_aspect_ratio=decrease,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps={out.fps},format=yuv420p")


def crop_positions(item: Item, out: Output) -> list[int]:
    """Left edge in pixels of the window at each frame of the item (one value if it never moves): even, inside the frame."""
    win = out.window
    def left(centre: float) -> int:
        return max(0, min(out.width - win, _even(centre * out.width - win / 2)))
    lefts = [left(c) for c in item.crop] or [left(0.5)]
    return lefts if any(x != lefts[0] for x in lefts) else lefts[:1]


def _crop_filter(item: Item, out: Output) -> str:
    """
    Cuts the window out of the composed frame, then scales it to the output size. A moving window is
    driven frame by frame by sendcmd (frame n starts at n / fps): a jump at a change of shot stays a jump.
    """
    lefts = crop_positions(item, out)
    parts = []
    if len(lefts) > 1:
        commands, last = [], None
        for n, x in enumerate(lefts):
            if x != last:
                commands.append(f"{math.floor(n / out.fps * 1e4) / 1e4:.4f} crop@win x {x}")
                last = x
        # Only digits and fixed words: nothing to escape inside the quotes.
        parts.append("sendcmd=c='" + ";".join(commands) + "'")
    parts.append(f"crop@win=w={out.window}:h={out.height}:x={lefts[0]}:y=0")
    parts.append(f"scale={out.crop_width}:{out.crop_height}:flags=lanczos,setsar=1,format=yuv420p")
    return ",".join(parts)


# -- running ffmpeg ------------------------------------------------------------

_OUT_TIME = re.compile(r"^out_time_us=(\d+)")


def _run(cmd: list[str], duration: float, progress: Progress | None) -> None:
    def line(text: str) -> None:
        match = _OUT_TIME.match(text.strip())
        if match and progress and duration > 0:
            progress(min(1.0, int(match.group(1)) / 1e6 / duration))

    code, tail = media.run_streaming(
        [*cmd[:1], "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", *cmd[1:]], line)
    if code != 0:
        raise MediaError(f"Export non riuscito: {tail[-1] if tail else 'errore di ffmpeg'}")
    if progress:
        progress(1.0)


def _probe(path: Path) -> media.ProbeResult:
    return media.probe_cached(path)


def _freeze_at(item: Item) -> float:
    """A freeze frame on the very last instant of the video has no frame to show: the last one instead."""
    info = _probe(item.source)
    if info.duration <= 0:
        return item.at
    step = 1 / (info.fps or 25)
    return max(0.0, min(item.at, info.duration - step))


def _frames_of(item: Item, out: Output, workdir: Path, stem: str) -> Iterator[bytes]:
    """The picture of an item before graphics, frame by frame, as raw BGR."""
    size = out.width * out.height * 3
    count = item.frames(out.fps)
    if item.kind == "clip":
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{item.src_in:.3f}",
               "-t", f"{item.src_out - item.src_in:.3f}", "-i", str(item.source),
               "-vf", f"setpts=(PTS-STARTPTS)/{item.speed:.6f},{_frame_filter(out)}",
               "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"]
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        assert proc.stdout is not None
        last = None
        with media.tracked(proc):
            try:
                for _ in range(count):
                    buf = proc.stdout.read(size)
                    if len(buf) == size:
                        last = buf
                    if last is None:
                        media.check_cancelled()
                        raise MediaError("Export non riuscito: non riesco a leggere il video")
                    yield last
            finally:
                proc.stdout.close()
        media.check_cancelled()
        return
    raw = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{_freeze_at(item):.3f}", "-i", str(item.source),
                          "-frames:v", "1", "-vf", _frame_filter(out), "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"],
                         capture_output=True).stdout
    if len(raw) < size:
        raise MediaError("Export non riuscito: non riesco a leggere il fermo immagine")
    for _ in range(count):
        yield raw[:size]


def _video_fit(item: Item, out: Output) -> tuple[float, float, float, float]:
    """Where the video lies in the output frame (it is centred with bars when not 16:9)."""
    info = _probe(item.source)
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

    from .vision import frontmask, ground, playermask, playershape, pointtrack

    samples: list[dict] = []
    if item.analysis is not None and item.analysis.is_file():
        samples = pointtrack.load_samples(item.analysis)
    times = [s["t"] for s in samples]
    fit = _video_fit(item, out)
    shape_model = playershape.load(item.models_home) if item.models_home else None
    camera: list[dict] = []
    freeze_at = _freeze_at(item) if item.kind == "freeze" else 0.0
    if samples:
        info = _probe(item.source)
        first, last = (freeze_at, freeze_at) if item.kind == "freeze" else (item.src_in, item.src_out)
        camera = ground.stretch(item.source, item.analysis, first, last, info.width, info.height)
    path = workdir / f"{dest.stem}_under.mkv"
    encode = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "12"] if "libx264" in _encoders() else ["-c:v", "ffv1"]
    writer = subprocess.Popen(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
                               "-s", f"{out.width}x{out.height}", "-r", str(out.fps), "-i", "pipe:0", "-an", *encode, str(path)],
                              stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert writer.stdin is not None
    guard = media.tracked(writer)
    guard.__enter__()
    spans = sorted(item.under, key=lambda o: o.start)
    lens_rows = [(lens, {int(row[0]): row for row in lens["frames"]}) for lens in item.lenses]
    current: Path | None = None
    layer = rgb = alpha = None
    region = (0, 0, 0, 0)
    # The colour rule's mask of the frame before, its boxes, frame number and video time: held only
    # from one frame to the next one, as the preview does (`playerMask.ts`, KEEP_GAP_S).
    previous = None
    before: dict = {}
    previous_n = -2
    previous_t = 0.0
    count = item.frames(out.fps)
    # The bar by what each frame costs: the masked ones are most of the time.
    whole = count * PASS_COST + under_frames(item, out.fps) * UNDER_COST
    spent = 0.0
    failed = True
    try:
        for n, raw in enumerate(_frames_of(item, out, workdir, dest.stem)):
            t = n / out.fps
            span = next((o for o in spans if o.start <= t < o.end), None)
            if progress and n % 10 == 0:
                progress(min(1.0, spent / whole))
            spent += PASS_COST + (UNDER_COST if span is not None else 0)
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
            # The graphics are drawn for the middle of the frame (plan.ts): boxes and pitch the same.
            source_t = freeze_at if item.kind == "freeze" else item.src_in + (n + 0.5) / out.fps * item.speed
            a = alpha[y0:y1, x0:x1]
            tracks = playermask.tracks_at(samples, times, source_t) if samples else {}
            follows = previous is not None and n == previous_n + 1 and 0 <= source_t - previous_t < frontmask.KEEP_GAP_S
            held = previous if follows else None

            def steady(colour, tracks=tracks, held=held, before=before):
                return playermask.steadied(colour, held, tracks, before, fit) if held is not None else colour

            mask, colour = frontmask.front_mask(frame, list(tracks.values()), fit, region,
                                                ground.matrix_at(camera, source_t) if samples else None, shape_model, held,
                                                steady=steady, with_colour=True)
            previous, before, previous_n, previous_t = colour, tracks, n, source_t
            a = a * (1 - mask[y0:y1, x0:x1])
            part = frame[y0:y1, x0:x1].astype(np.float32)
            frame[y0:y1, x0:x1] = (part * (1 - a[..., None]) + rgb[y0:y1, x0:x1] * a[..., None]).astype(np.uint8)
            for is_square, row in glasses:
                apply_lens(frame, row, is_square)
            writer.stdin.write(frame.tobytes())
        failed = False
    finally:
        with contextlib.suppress(OSError):
            writer.stdin.close()
        if failed:
            writer.kill()
        writer.wait()
        guard.__exit__(None, None, None)
    media.check_cancelled()
    if writer.returncode != 0:
        raise MediaError("Export non riuscito: grafiche sotto i giocatori")
    return path


def _quote(path: Path) -> str:
    """A path for ffmpeg's concat listings: single quotes, with an apostrophe written as '\\''."""
    return "'" + path.as_posix().replace("'", "'\\''") + "'"


def render_segment(item: Item, out: Output, dest: Path, workdir: Path, progress: Progress | None = None) -> Path:
    """One item → one uniform segment, graphics included, exactly `item.frames(fps)` frames long."""
    length = item.frames(out.fps) / out.fps
    inputs, filters, label, next_input, progress = _picture_graph(item, out, dest, workdir, progress)
    if out.audio and item.kind == "clip" and item.has_audio:
        # Padded with silence and cut by -t: the sound is as long as the picture.
        filters.append(f"[0:a]asetpts=PTS-STARTPTS,{_atempo(item.speed)},aresample=48000,aformat=channel_layouts=stereo,"
                       f"apad=whole_dur={length:.6f}[aud]")
        audio_map = ["-map", "[aud]"]
    else:
        # Every segment carries an audio track, so segments can always be joined.
        inputs += ["-f", "lavfi", "-t", f"{length:.6f}", "-i", "anullsrc=r=48000:cl=stereo"]
        audio_map = ["-map", f"{next_input}:a"]

    cmd = ["ffmpeg", *inputs, "-filter_complex", ";".join(filters), "-map", f"[{label}]", *audio_map,
           "-t", f"{length:.6f}", *video_codec_args(out), "-g", str(out.fps * 2), *AUDIO_ARGS,
           "-movflags", "+faststart", str(dest)]
    _run(cmd, length, progress)
    return dest


def render_still(item: Item, out: Output, dest: Path, workdir: Path, progress: Progress | None = None) -> Path:
    """
    A freeze frame as a PNG (F10a): the first frame of the segment the same item would give, made by the same
    graph (picture, graphics under the players, magnifiers, graphics, cut, banner), without encoding a video.
    """
    if item.kind != "freeze":
        raise MediaError("Solo un fermo immagine si salva come immagine.")
    inputs, filters, label, _, progress = _picture_graph(item, out, dest, workdir, progress)
    cmd = ["ffmpeg", *inputs, "-filter_complex", ";".join(filters), "-map", f"[{label}]",
           "-frames:v", "1", "-update", "1", "-f", "image2", "-c:v", "png", str(dest)]
    _run(cmd, 0, progress)
    if not dest.is_file():
        raise MediaError("Immagine non scritta: il fermo immagine è oltre la fine del video")
    return dest


def _picture_graph(item: Item, out: Output, dest: Path, workdir: Path,
                   progress: Progress | None) -> tuple[list[str], list[str], str, int, Progress | None]:
    """The inputs and filters of an item's picture (graphics, cut and banner included), the label of what comes out,
    the next free input and what is left of the progress bar for the last ffmpeg."""
    length = item.frames(out.fps) / out.fps
    inputs: list[str] = []
    if item.kind == "clip":
        inputs += ["-ss", f"{item.src_in:.3f}", "-t", f"{item.src_out - item.src_in:.3f}", "-i", str(item.source)]
        # The last frame is held if the source ends a little before the length rounded to frames.
        video = f"[0:v]setpts=(PTS-STARTPTS)/{item.speed:.6f},{_frame_filter(out)},tpad=stop_mode=clone:stop_duration=0.5[base]"
    elif item.kind == "card":
        # A card is drawn at the size of the video it goes in: a cut format has nothing to cut on it.
        w, h = out.size
        inputs += ["-f", "lavfi", "-t", f"{length:.6f}", "-i", f"color=c={CARD_COLOR}:s={w}x{h}:r={out.fps}"]
        video = f"[0:v]{_frame_filter(out, out.size)}[base]"
    else:
        still = workdir / f"{dest.stem}_still.png"
        _run(["ffmpeg", "-ss", f"{_freeze_at(item):.3f}", "-i", str(item.source), "-frames:v", "1", str(still)], 0, None)
        if not still.is_file():
            raise MediaError("Export non riuscito: il fermo immagine è oltre la fine del video")
        inputs += ["-loop", "1", "-t", f"{length:.6f}", "-i", str(still)]
        video = f"[0:v]{_frame_filter(out)}[base]"

    next_input = 1
    # A card has no players and no picture to magnify: what lies under them is not drawn (as in the preview).
    if item.kind != "card" and (item.under or item.lenses):
        frames = item.frames(out.fps)
        share = (item_cost(item, out.fps) - frames) / item_cost(item, out.fps)
        first = (lambda f: progress(f * share)) if progress else None
        prepared = _composite_under(item, out, dest, workdir, first)
        if progress:
            outer = progress
            progress = lambda f: outer(share + f * (1 - share))  # noqa: E731
        inputs += ["-i", str(prepared)]
        video = f"[{next_input}:v]fps={out.fps},setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=0.5[base]"
        next_input += 1
    filters = [video]
    label = "base"
    if item.overlays:
        size = out.size if item.kind == "card" else (out.width, out.height)
        inputs += ["-f", "concat", "-safe", "0", "-i", str(_overlay_listing(item.overlays, size, dest, workdir))]
        filters.append(f"[base][{next_input}:v]overlay=0:0:eof_action=repeat[graphics]")
        label = "graphics"
        next_input += 1
    if out.cut and item.kind != "card":
        # Vertical and square (F6): graphics and masks are on the whole frame, then the window is cut,
        # then what is laid out for the format (the banner) goes on top.
        filters.append(f"[{label}]{_crop_filter(item, out)}[cut]")
        label = "cut"
        if item.post:
            inputs += ["-f", "concat", "-safe", "0", "-i", str(_overlay_listing(item.post, out.size, dest, workdir, "post"))]
            filters.append(f"[cut][{next_input}:v]overlay=0:0:eof_action=repeat[post]")
            label = "post"
            next_input += 1
    return inputs, filters, label, next_input, progress


def join_segments(segments: list[Path], items: list[Item], out: Output, dest: Path, workdir: Path,
                  progress: Progress | None = None) -> Path:
    if len(segments) == 1:
        shutil.copyfile(segments[0], dest)
        return dest
    overlaps = overlap_frames(items, out.fps)
    if not any(overlaps):
        listing = workdir / "concat.txt"
        listing.write_text("".join(f"file {_quote(p)}\n" for p in segments), encoding="utf-8")
        _run(["ffmpeg", "-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy",
              "-movflags", "+faststart", str(dest)], 0, progress)
        return dest

    fps = out.fps
    inputs: list[str] = []
    for p in segments:
        inputs += ["-i", str(p)]
    # Same time base on every input: xfade refuses mixed ones (e.g. after a concat). Every input is cut to its
    # length in frames, the sound too (padded if short), so that the offsets below are exact.
    filters: list[str] = []
    for k, item in enumerate(items):
        n = item.frames(fps)
        seconds = n / fps
        filters.append(f"[{k}:v]settb=AVTB,setpts=PTS-STARTPTS,trim=end_frame={n}[iv{k}];"
                       f"[{k}:a]asetpts=PTS-STARTPTS,atrim=duration={seconds:.6f},apad=whole_dur={seconds:.6f}[ia{k}]")
    v, a = "iv0", "ia0"
    total = items[0].frames(fps)
    for k in range(1, len(segments)):
        item = items[k]
        d = overlaps[k]
        nv, na = f"v{k}", f"a{k}"
        if d > 0:
            filters.append(f"[{v}][iv{k}]xfade=transition=fade:duration={d / fps:.6f}:offset={(total - d) / fps:.6f}[{nv}]")
            filters.append(f"[{a}][ia{k}]acrossfade=d={d / fps:.6f}[{na}]")
        else:
            filters.append(f"[{v}][{a}][iv{k}][ia{k}]concat=n=2:v=1:a=1[{nv}][{na}]")
        total += item.frames(fps) - d
        v, a = nv, na
    cmd = ["ffmpeg", *inputs, "-filter_complex", ";".join(filters), "-map", f"[{v}]", "-map", f"[{a}]",
           *video_codec_args(out), *AUDIO_ARGS, "-movflags", "+faststart", str(dest)]
    _run(cmd, total / fps, progress)
    return dest


def sequence_length(items: list[Item], fps: int = 25) -> float:
    """Length of the joined sequence, in whole frames."""
    overlaps = overlap_frames(items, fps)
    return sum(item.frames(fps) - d for item, d in zip(items, overlaps)) / fps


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


def _part(dest: Path) -> Path:
    """Where a video is written before taking its name: a crash or ⌘Q never leaves a truncated file with the right name."""
    return dest.with_name(f"{dest.stem}.part{dest.suffix}")


@contextlib.contextmanager
def _written_as(dest: Path) -> Iterator[Path]:
    """Yields the temporary path to write; on success it becomes `dest`, on failure it is removed."""
    part = _part(dest)
    try:
        yield part
        part.replace(dest)
    except BaseException:
        part.unlink(missing_ok=True)
        raise


def under_frames(item: Item, fps: int) -> int:
    """Frames of an item that have a graphic under the players: the ones masked one by one."""
    if item.kind == "card" or not item.under:
        return 0
    return sum(1 for n in range(item.frames(fps)) if any(o.start <= n / fps < o.end for o in item.under))


def item_cost(item: Item, fps: int) -> float:
    """How long an item takes to render, in frames to encode."""
    frames = item.frames(fps)
    if item.kind == "card" or not (item.under or item.lenses):
        return float(frames)
    return frames * (1 + PASS_COST) + under_frames(item, fps) * UNDER_COST


def join_cost(items: list[Item], fps: int) -> float:
    """The same for joining the segments of a sequence: nearly nothing by copy, a second encoding with dissolves."""
    if len(items) < 2:
        return 0.0
    frames = sequence_length(items, fps) * fps
    return frames * (XFADE_COST if any(overlap_frames(items, fps)) else COPY_COST)


def step_text(index: int, count: int) -> str:
    return f"Clip {index + 1} di {count}"


JOIN_STEP = "Unisco"


def run_export(name: str, mode: Literal["sequence", "clips", "still"], items: list[Item], out: Output,
               folder: Path, workdir: Path, progress: Progress | None = None, step: Step | None = None) -> list[Path]:
    """Render a sequence (one file) or each item (one file per clip). The work folder goes in any case."""
    try:
        return _export(name, mode, items, out, folder, workdir, progress, step)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _export(name: str, mode: Literal["sequence", "clips", "still"], items: list[Item], out: Output,
            folder: Path, workdir: Path, progress: Progress | None, step: Step | None = None) -> list[Path]:
    if not items:
        raise MediaError("Niente da esportare: la sequenza è vuota.")
    made_folder = not folder.exists()
    folder.mkdir(parents=True, exist_ok=True)
    workdir.mkdir(parents=True, exist_ok=True)
    if mode == "still":
        if len(items) != 1:
            raise MediaError("Un'immagine viene da un solo fermo immagine.")
        dest = unique_path(folder, safe_name(name, "fermo"), ".png")
        try:
            with _written_as(dest) as part:
                render_still(items[0], out, part, workdir, progress)
        except media.Cancelled:
            if made_folder:
                with contextlib.suppress(OSError):
                    folder.rmdir()
            raise
        if progress:
            progress(1.0)
        return [dest]
    weights = [item_cost(it, out.fps) for it in items]
    join_weight = join_cost(items, out.fps) if mode == "sequence" else 0.0
    total = sum(weights) + join_weight
    done = 0.0

    def stage(weight: float) -> Progress:
        def report(fraction: float) -> None:
            if progress:
                progress(min(0.999, (done + fraction * weight) / total))
        return report

    outputs: list[Path] = []
    segments: list[Path] = []
    try:
        for index, item in enumerate(items):
            if step:
                step(step_text(index, len(items)))
            if mode == "clips":
                dest = unique_path(folder, f"{index + 1:02d} {safe_name(item.name)}")
                with _written_as(dest) as part:
                    render_segment(item, out, part, workdir, stage(weights[index]))
                outputs.append(dest)
            else:
                dest = workdir / f"seg_{index:03d}.mp4"
                render_segment(item, out, dest, workdir, stage(weights[index]))
                segments.append(dest)
            done += weights[index]

        if mode == "sequence":
            if step and len(items) > 1:
                step(JOIN_STEP)
            dest = unique_path(folder, safe_name(name, "sequenza"))
            with _written_as(dest) as part:
                join_segments(segments, items, out, part, workdir, stage(join_weight) if join_weight else None)
            outputs.append(dest)
    except media.Cancelled:
        # Stopped by the analyst (or by closing): nothing of this export stays, not even the clips already written.
        for path in outputs:
            path.unlink(missing_ok=True)
        if made_folder:
            with contextlib.suppress(OSError):
                folder.rmdir()
        raise
    if progress:
        progress(1.0)
    return outputs
