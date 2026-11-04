"""The pitch plane seen by the camera, through a stretch of video, for graphics lying on the ground.

The analysis has a homography for each sample, but a few of them are simply wrong (the fit
landed on the wrong lines), and from sample to sample they shake by a few pixels. Here each
one is checked against the white lines of its own frame, refitted if it does not match and
dropped if it still does not: a flat graphic is better than a crooked one. What survives is
smoothed, the holes inside a shot are bridged, and given as pitch metres → frame coordinates (0..1 on the 16:9 frame).
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from . import lines, pointtrack
from .frames import read_frames
from .pipeline import WORK_H, WORK_W

# Share of the pitch lines in view that must lie on white pixels. Measured on a real match:
# good calibrations score around 0.4 (players and distance hide part of the lines), wrong ones near 0.1.
MIN_ALIGN = 0.2
SMOOTH = 2  # samples on each side
CHECK_FPS = 5.0


def _score(H: np.ndarray, mask: np.ndarray) -> float:
    dist = np.minimum(cv2.distanceTransform(255 - mask, cv2.DIST_L2, 5).astype(np.float32), lines.CLIP_PX)
    G = np.linalg.inv(H)
    return lines.alignment(G / G[2, 2], dist)[0]


def _checked(H: np.ndarray, frame: np.ndarray) -> np.ndarray | None:
    region = lines.pitch_region(frame)
    mask = lines.line_mask(frame, region)
    if _score(H, mask) >= MIN_ALIGN:
        return H
    fitted = lines.refine(H, frame, None, mask, passes=2, region=region)
    return fitted[0] if fitted and fitted[1] >= MIN_ALIGN and lines.sane(fitted[0], region) else None


def _smooth(matrices: list[np.ndarray | None], cuts: list[bool]) -> list[np.ndarray | None]:
    out: list[np.ndarray | None] = []
    for i, m in enumerate(matrices):
        if m is None:
            out.append(None)
            continue
        near = [m]
        for step in (-1, 1):
            for d in range(1, SMOOTH + 1):
                j = i + step * d
                # Never across a change of shot, nor across a dropped sample.
                if j < 0 or j >= len(matrices) or matrices[j] is None or cuts[max(i, j) if step > 0 else i - d + 1]:
                    break
                near.append(matrices[j])
        out.append(np.mean(near, axis=0))
    return out


def _fill(matrices: list[np.ndarray | None], cuts: list[bool]) -> list[np.ndarray | None]:
    """Samples dropped inside a shot take the camera from their neighbours, so a graphic does not
    jump back to flat for a moment. A shot with nothing trustworthy stays empty, and flat."""
    out = list(matrices)
    start = 0
    for end in range(1, len(matrices) + 1):
        if end < len(matrices) and not cuts[end]:
            continue
        known = [i for i in range(start, end) if matrices[i] is not None]
        for i in range(start, end):
            if matrices[i] is not None or not known:
                continue
            before = [k for k in known if k < i]
            after = [k for k in known if k > i]
            if before and after:
                a, b = before[-1], after[0]
                out[i] = matrices[a] + (matrices[b] - matrices[a]) * (i - a) / (b - a)
            else:
                out[i] = matrices[before[-1] if before else after[0]]
        start = end
    return out


def _to_frame(width: int, height: int) -> np.ndarray:
    """Analysis pixels → 0..1 on the 16:9 frame, where the video is centred with bars if it is not 16:9."""
    aspect = (width / height) / (16 / 9) if width and height else 1.0
    fw, fh = (1.0, 1.0 / aspect) if aspect >= 1 else (aspect, 1.0)
    return np.array([[fw / WORK_W, 0, (1 - fw) / 2], [0, fh / WORK_H, (1 - fh) / 2], [0, 0, 1]], dtype=np.float64)


@lru_cache(maxsize=64)
def _compute(path: str, analysis: str, mtime: float, start: float, end: float, width: int, height: int) -> tuple[dict, ...]:
    samples = pointtrack.load_samples(Path(analysis))
    stretch = [s for s in samples if start - 1 <= s["t"] <= end + 1]
    if not stretch:
        return ()
    first = stretch[0]["t"]
    frames = dict()
    for t, frame in read_frames(Path(path), CHECK_FPS, WORK_W, WORK_H, start=first, duration=stretch[-1]["t"] - first + 0.25):
        frames[round((t - first) * CHECK_FPS)] = frame
    matrices: list[np.ndarray | None] = []
    for s in stretch:
        frame = frames.get(round((s["t"] - first) * CHECK_FPS))
        H = np.array(s["H"], dtype=np.float64).reshape(3, 3) if s.get("H") else None
        matrices.append(None if H is None or frame is None else _checked(H, frame))
    A = _to_frame(width, height)
    out = []
    pitch_to_image = [None if m is None else (lambda G: G / G[2, 2])(np.linalg.inv(m)) for m in matrices]
    cuts = [bool(s.get("cut")) for s in stretch]
    for s, G in zip(stretch, _fill(_smooth(pitch_to_image, cuts), cuts)):
        if G is None:
            out.append({"t": s["t"], "G": None})
            continue
        F = A @ G
        out.append({"t": s["t"], "G": [round(float(v), 9) for v in (F / F[2, 2]).ravel()]})
    return tuple(out)


def stretch(path: Path, analysis: Path, start: float, end: float, width: int, height: int) -> list[dict]:
    """[{"t": video time, "G": pitch metres → frame, 9 numbers, or None}] around [start, end]."""
    return list(_compute(str(path), str(analysis), analysis.stat().st_mtime, round(start, 2), round(end, 2), width, height))


def matrix_at(samples: list[dict], time: float) -> np.ndarray | None:
    """The matrix at a moment: between the two nearest samples, or the nearest one if close. `ground.ts` does the same."""
    if not samples:
        return None
    after = next((i for i, s in enumerate(samples) if s["t"] >= time), len(samples))
    a = samples[after - 1] if after > 0 else None
    b = samples[after] if after < len(samples) else None
    as_matrix = lambda s: np.array(s["G"], dtype=np.float64).reshape(3, 3) if s and s["G"] else None  # noqa: E731
    if a and b and a["G"] and b["G"] and b["t"] - a["t"] <= 1:
        f = (time - a["t"]) / max(1e-6, b["t"] - a["t"])
        return as_matrix(a) + (as_matrix(b) - as_matrix(a)) * f
    near = min((s for s in (a, b) if s), key=lambda s: abs(s["t"] - time))
    return as_matrix(near) if abs(near["t"] - time) <= 0.5 else None
