"""Calibrations checked against their neighbours in time, after the whole video has been read.

Each sample is calibrated on its own frame. Where the painted lines could not
be matched, the homography comes from the keypoints alone and can be metres
off (on a synthetic sequence: median 4.7 m, against 0.25 m with the lines),
while the samples around it, fitted on the lines, are right. Inside a shot the
camera motion between samples is known, so a calibration fitted on the lines
can be carried to a neighbour and compared with what that one says.

- `check_neighbours`: a keypoints-only calibration that disagrees with what its
  line-fitted neighbours predict is replaced by their prediction.
- `smooth`: every line-fitted calibration is averaged with its line-fitted neighbours
  (±2 samples), each one first carried to that sample by the camera motion, so a pan is not blurred.

Positions of players and ball are recomputed where the calibration changed.
The source of each calibration is in the sample: `cs` = "l" fitted on the lines,
"k" keypoints only, "p" carried by the camera motion, "b" walked back from a
later sample, "r" replaced here.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from .ball import OUTSIDE_MARGIN, distance_outside
from .pitch import LENGTH, WIDTH

LINES, KEYPOINTS, PROPAGATED, BACKFILLED, REPLACED = "l", "k", "p", "b", "r"


@dataclass(frozen=True)
class Params:
    reach_s: float = 4.0        # how far a line-fitted neighbour may be
    tolerance_m: float = 2.0    # disagreement accepted next to the neighbour …
    tolerance_per_s: float = 0.5  # … plus this for every second of distance (the camera motion drifts)
    half: int = 2               # samples on each side averaged by `smooth`


def _matrix(sample: dict[str, Any]) -> np.ndarray:
    return np.array(sample["H"], dtype=np.float64).reshape(3, 3)


def _affine(camera: np.ndarray) -> np.ndarray:
    return np.vstack([camera, [0, 0, 1]]).astype(np.float64)


def transport(H: np.ndarray, cameras: list[np.ndarray], i: int, j: int) -> np.ndarray:
    """The homography of sample i (image → pitch) as seen at sample j, following the camera motion.

    `cameras[k]` moves the pixels of sample k-1 onto sample k.
    """
    out = H.astype(np.float64)
    if j > i:
        for k in range(i + 1, j + 1):
            out = out @ np.linalg.inv(_affine(cameras[k]))
    else:
        for k in range(i, j, -1):
            out = out @ _affine(cameras[k])
    return out / out[2, 2]


def _grid(size: tuple[int, int]) -> np.ndarray:
    w, h = size
    xs, ys = np.linspace(0.08 * w, 0.92 * w, 8), np.linspace(0.3 * h, 0.95 * h, 5)
    return np.array([[x, y, 1.0] for y in ys for x in xs])


def _to_pitch(H: np.ndarray, pts: np.ndarray) -> np.ndarray:
    p = pts @ H.T
    with np.errstate(divide="ignore", invalid="ignore"):
        return p[:, :2] / p[:, 2:3]


def deviation(Ha: np.ndarray, Hb: np.ndarray, size: tuple[int, int]) -> float | None:
    """Median distance (m) between where two homographies put the same picture points, on the pitch of Hb."""
    grid = _grid(size)
    a, b = _to_pitch(Ha, grid), _to_pitch(Hb, grid)
    on = (b[:, 0] > -10) & (b[:, 0] < LENGTH + 10) & (b[:, 1] > -10) & (b[:, 1] < WIDTH + 10) & np.isfinite(a).all(1)
    if on.sum() < 6:
        return None
    return float(np.median(np.linalg.norm(a[on] - b[on], axis=1)))


def _shots(samples: list[dict[str, Any]]) -> list[tuple[int, int]]:
    """[start, end) of every stretch without a cut inside."""
    out, start = [], 0
    for i in range(1, len(samples) + 1):
        if i == len(samples) or samples[i]["cut"]:
            out.append((start, i))
            start = i
    return out


def reposition(sample: dict[str, Any], H: np.ndarray, size: tuple[int, int]) -> None:
    """Players and ball of the sample placed again with H (which becomes the sample's own)."""
    w, h = size
    sample["H"] = [float(f"{float(v):.7g}") for v in (H / H[2, 2]).ravel()]
    H = _matrix(sample)
    objs = sample["objs"]
    if objs:
        feet = np.array([[(o[3] + o[5]) / 2 * w, o[6] * h, 1.0] for o in objs])
        for o, (px, py) in zip(objs, _to_pitch(H, feet)):
            ok = np.isfinite(px) and np.isfinite(py) and -5 <= px <= LENGTH + 5 and -5 <= py <= WIDTH + 5
            o[7] = [round(float(px), 2), round(float(py), 2)] if ok else None
    ball = sample.get("ball")
    if ball:
        p = _to_pitch(H, np.array([[ball[0] * w, ball[1] * h, 1.0]]))[0]
        if np.isfinite(p).all() and distance_outside(p) <= OUTSIDE_MARGIN:
            ball[3] = [round(float(p[0]), 2), round(float(p[1]), 2)]
        else:
            ball[3] = None   # the picture point is still there; off the pitch it has no place on it


def check_neighbours(samples: list[dict[str, Any]], cameras: list[np.ndarray], size: tuple[int, int],
                     p: Params = Params()) -> dict[str, int]:
    """Keypoints-only calibrations that disagree with the line-fitted ones around them are replaced.

    (Blending the calibrations carried by the camera from both sides was tried too: on the
    synthetic sequence it made them slightly worse, 1.27 → 1.41 m, and was left out.)
    """
    judged = replaced = 0
    for start, end in _shots(samples):
        good = [i for i in range(start, end) if samples[i].get("cs") == LINES and "H" in samples[i]]
        if not good:
            continue
        good_arr = np.array(good)
        fixed: dict[int, tuple[np.ndarray, float]] = {}
        for i in range(start, end):
            s = samples[i]
            if s.get("cs") != KEYPOINTS or "H" not in s:
                continue
            k = int(np.searchsorted(good_arr, i))
            near = [j for j in (good[k - 1] if k > 0 else None, good[k] if k < len(good) else None)
                    if j is not None and abs(samples[j]["t"] - s["t"]) <= p.reach_s]
            if not near:
                continue
            H = _matrix(s)
            predictions, agree = [], False
            for j in near:
                pred = transport(_matrix(samples[j]), cameras, j, i)
                gap = abs(samples[j]["t"] - s["t"])
                d = deviation(H, pred, size)
                predictions.append((pred, 1.0 / (gap + 0.2)))
                if d is not None and d <= p.tolerance_m + p.tolerance_per_s * gap:
                    agree = True
            judged += 1
            if agree:
                continue
            total = sum(wt for _, wt in predictions)
            mean = sum(pred * wt for pred, wt in predictions) / total
            fixed[i] = (mean, min(float(s.get("q", 0)), min(float(samples[j].get("q", 0)) for j in near) * 0.8))
        # Written at the end: every prediction above comes from line-fitted samples, never from a replaced one.
        for i, (H, quality) in fixed.items():
            s = samples[i]
            reposition(s, H, size)
            s["cs"] = REPLACED
            s.pop("al", None)
            s["q"] = round(quality, 2)
            replaced += 1
    return {"judged": judged, "replaced": replaced}


def smooth(samples: list[dict[str, Any]], cameras: list[np.ndarray], size: tuple[int, int], p: Params = Params()) -> int:
    """Each line-fitted calibration averaged with its line-fitted neighbours inside the shot, carried along by the camera motion.

    Only those fitted on the lines, on both sides: averaging in a keypoints-only
    or carried calibration spread its error to the good ones around it (synthetic
    sequence: frames over 3 m from 5.3% to 6.3%).
    """
    def fitted(i: int) -> bool:
        return samples[i].get("cs") == LINES and "H" in samples[i]

    new: dict[int, np.ndarray] = {}
    for start, end in _shots(samples):
        for i in range(start, end):
            if not fitted(i):
                continue
            near = [_matrix(samples[i])]
            for step in (-1, 1):
                for d in range(1, p.half + 1):
                    j = i + step * d
                    if j < start or j >= end or not fitted(j):
                        break   # never across a cut, nor across a sample that is not line-fitted
                    near.append(transport(_matrix(samples[j]), cameras, j, i))
            if len(near) > 1:
                new[i] = np.mean(near, axis=0)
    for i, H in new.items():
        reposition(samples[i], H, size)
    return len(new)
