"""Smoothing the players' positions along each track, in metres.

A position from the video is the foot of a box seen through the calibration:
from one sample to the next it is off by about a metre, so a player standing
still seems to run and the distance covered comes out three times the true one.
Here every track is read as a whole with a constant-velocity Kalman filter run
forwards and then backwards (Rauch-Tung-Striebel): no delay, since it looks both
ways. It runs after the tracks have been joined (relink.py) and the teams
decided, so a joined track is smoothed through its gap, where the filter simply
trusts its prediction less the longer the gap.

The raw position is kept beside the smoothed one (see `apply`): nothing is lost.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from .pitch import LENGTH, WIDTH

POS, CONF, RAW = 7, 8, 9   # object entries: position in metres, detector confidence, raw position


@dataclass(frozen=True)
class Params:
    """Tuned on Metrica match 1 made to look like a video, checked on 2 and 3 (scripts/eval/smooth.py)."""

    accel: float = 3.0      # m/s²: how hard a player can change speed (process noise)
    noise: float = 0.8      # m: error of one position
    # A position this many standard deviations from the prediction is not used (a wrong box).
    # None = every position counts.
    gate: float | None = None
    split_s: float = 4.0    # a gap longer than this starts the filter again
    min_points: int = 3     # shorter tracks stay as they are


def rts(ts: np.ndarray, zs: np.ndarray, p: Params = Params()) -> tuple[np.ndarray, np.ndarray]:
    """Smoothed positions (n, 2) and velocities (n, 2) of one track seen at times `ts` (n,) in `zs` (n, 2).

    x and y share the same filter (same times, same noise), so the covariance is
    one 2×2 matrix [[a, b], [b, c]] (position, velocity) and the states are two columns.
    """
    n = len(ts)
    q, r = p.accel ** 2, p.noise ** 2
    gate2 = p.gate ** 2 if p.gate else None
    # Plain floats: a whole match is half a million positions, numpy on two numbers at a time is ten times slower.
    T = [float(v) for v in ts]
    ZX, ZY = [float(v) for v in zs[:, 0]], [float(v) for v in zs[:, 1]]
    X, Y, VX, VY = [0.0] * n, [0.0] * n, [0.0] * n, [0.0] * n     # filtered
    PX, PY, PVX, PVY = [0.0] * n, [0.0] * n, [0.0] * n, [0.0] * n  # predicted
    FA, FB, FC = [0.0] * n, [0.0] * n, [0.0] * n                  # filtered covariance
    QA, QB, QC = [0.0] * n, [0.0] * n, [0.0] * n                  # predicted covariance
    x, y, vx, vy = ZX[0], ZY[0], 0.0, 0.0
    a, b, c = r, 0.0, 16.0
    for k in range(n):
        dt = T[k] - T[k - 1] if k else 0.0
        if dt:
            x += vx * dt
            y += vy * dt
            d2 = dt * dt
            a, b, c = a + 2 * dt * b + d2 * c + q * d2 * d2 / 4, b + dt * c + q * d2 * dt / 2, c + q * d2
        PX[k], PY[k], PVX[k], PVY[k] = x, y, vx, vy
        QA[k], QB[k], QC[k] = a, b, c
        ex, ey = ZX[k] - x, ZY[k] - y
        s = a + r
        if k == 0 or gate2 is None or (ex * ex + ey * ey) / s < gate2:
            k0, k1 = a / s, b / s
            x += k0 * ex
            y += k0 * ey
            vx += k1 * ex
            vy += k1 * ey
            a, b, c = a - k0 * a, b - k0 * b, c - k1 * b
        X[k], Y[k], VX[k], VY[k] = x, y, vx, vy
        FA[k], FB[k], FC[k] = a, b, c
    for k in range(n - 2, -1, -1):
        dt = T[k + 1] - T[k]
        a, b, c = FA[k], FB[k], FC[k]
        pa, pb, pc = QA[k + 1], QB[k + 1], QC[k + 1]
        det = pa * pc - pb * pb
        if det <= 1e-12:
            continue
        # C = Pf · Fᵀ · Pp⁻¹, with F = [[1, dt], [0, 1]]
        m00, m10 = a + dt * b, b + dt * c
        c00, c01 = (m00 * pc - b * pb) / det, (b * pa - m00 * pb) / det
        c10, c11 = (m10 * pc - c * pb) / det, (c * pa - m10 * pb) / det
        dx, dy, dvx, dvy = X[k + 1] - PX[k + 1], Y[k + 1] - PY[k + 1], VX[k + 1] - PVX[k + 1], VY[k + 1] - PVY[k + 1]
        X[k] += c00 * dx + c01 * dvx
        Y[k] += c00 * dy + c01 * dvy
        VX[k] += c10 * dx + c11 * dvx
        VY[k] += c10 * dy + c11 * dvy
    return np.column_stack([X, Y]), np.column_stack([VX, VY])


def tracks_of(samples: list[dict[str, Any]]) -> dict[int, list[tuple[float, list[Any]]]]:
    """{track id: [(time, object)]} for the objects with a position."""
    out: dict[int, list[tuple[float, list[Any]]]] = {}
    for i, s in enumerate(samples):
        t = float(s.get("t", i))
        for obj in s["objs"]:
            if obj[0] and obj[POS]:
                out.setdefault(obj[0], []).append((t, obj))
    return out


def apply(samples: list[dict[str, Any]], p: Params = Params()) -> dict[str, Any]:
    """Every tracked object gets its smoothed position in place of the raw one, which moves to the end.

    An object becomes [track, kind, team, x1, y1, x2, y2, [x, y] smoothed, confidence | None, [x, y] raw].
    Objects not tracked, without a position, or on a track too short to smooth keep their eight (or nine) entries:
    their position is the raw one. Running it twice changes nothing more (the raw position is read back).
    """
    smoothed = moved = 0
    shifts: list[float] = []
    for members in tracks_of(samples).values():
        start = 0
        for end in range(1, len(members) + 1):
            if end < len(members) and members[end][0] - members[end - 1][0] <= p.split_s:
                continue
            piece = members[start:end]
            start = end
            if len(piece) < p.min_points:
                continue
            ts = np.array([t for t, _ in piece])
            raw = np.array([o[RAW] if len(o) > RAW and o[RAW] else o[POS] for _, o in piece], float)
            pos, _ = rts(ts, raw, p)
            pos[:, 0] = np.clip(pos[:, 0], -5, LENGTH + 5)
            pos[:, 1] = np.clip(pos[:, 1], -5, WIDTH + 5)
            for (_, o), z, s in zip(piece, raw, pos):
                while len(o) <= RAW:
                    o.append(None)
                o[RAW] = [round(float(z[0]), 2), round(float(z[1]), 2)]
                o[POS] = [round(float(s[0]), 2), round(float(s[1]), 2)]
            smoothed += len(piece)
            shifts.append(float(np.median(np.linalg.norm(pos - raw, axis=1))))
            moved += 1
    return {"positions": smoothed, "tracks": moved, "median_shift_m": round(float(np.median(shifts)), 2) if shifts else 0.0}


def restore(samples: list[dict[str, Any]]) -> int:
    """Puts the raw positions back in place (undoes `apply`); returns how many."""
    n = 0
    for s in samples:
        for obj in s["objs"]:
            if len(obj) > RAW and obj[RAW]:
                obj[POS], obj[RAW] = obj[RAW], None
                n += 1
    return n


def raw_position(obj: list[Any]) -> list[float] | None:
    """The position as measured on the frame, whether the object was smoothed or not."""
    return obj[RAW] if len(obj) > RAW and obj[RAW] else obj[POS]
