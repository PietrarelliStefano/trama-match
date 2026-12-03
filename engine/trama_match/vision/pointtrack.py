"""Following a point on the picture (usually a player) through a stretch of video.

Used by the editor's "follow the player". When the pre-analysis has seen a player
at the point, its track is used: it is instant and survives crossings. Elsewhere
(no analysis, or a point that is not on a player) the picture itself is tracked:
that takes about twice the length of the stretch per point and can lose the target
(measured on a real match over 6 s: within 50 px at the end in 3 cases out of 4),
so the result is meant to be refined by hand. Half-size frames were no faster and
clearly worse, because players are only about 30×70 px at 1080p.
"""

from __future__ import annotations

import bisect
import gzip
import json
from functools import lru_cache
from pathlib import Path

import cv2

from .frames import read_frames

MAX_SECONDS = 30.0
TRACK_FPS = 25.0
SAMPLE_S = 0.12  # time between saved keyframes when tracking the picture
TRACK_WIDTH = 1920
BOX_FRAC = 75 / 1920  # side of the tracked box, on a 1920 px wide frame
BOX_UP = 0.5
# Distances in frame widths (the frame is treated as 16:9).
NEAR_PLAYER = 0.022
NEXT_NEAR = 0.035
LOST_AFTER_S = 1.2
PLAYER_KINDS = (0, 1)
ASPECT = 9 / 16


@lru_cache(maxsize=1)
def _load_samples(path: str, mtime: float) -> list[dict]:
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return json.load(f)["samples"]


def load_samples(analysis: Path) -> list[dict]:
    return _load_samples(str(analysis), analysis.stat().st_mtime)


def _analysis_stretch(analysis: Path, start: float, end: float) -> list[dict]:
    """Samples of the stretch, stopping at the first change of shot."""
    samples = load_samples(analysis)
    lo, hi = 0, len(samples)
    while lo < hi:
        mid = (lo + hi) // 2
        if samples[mid]["t"] < start - 0.2:
            lo = mid + 1
        else:
            hi = mid
    out: list[dict] = []
    for sample in samples[lo:]:
        if sample["t"] > end + 0.2:
            break
        if out and (sample.get("cut") or sample.get("shot") == "replay"):
            break
        out.append(sample)
    return out


def ball_path(analysis: Path, start: float, end: float) -> dict:
    """
    Where the ball is across the picture in a stretch (F6, a vertical window that follows it): the centre
    of the ball seen, 0..1 across the frame, and the changes of shot, where a following window jumps.
    Replays have no ball: the window holds there.
    """
    samples = load_samples(analysis)
    times = [s["t"] for s in samples]
    lo = bisect.bisect_left(times, start - 0.2)
    keys: list[dict] = []
    cuts: list[float] = []
    for sample in samples[lo:]:
        t = sample["t"]
        if t > end + 0.2:
            break
        if sample.get("cut") and t > start:
            cuts.append(round(t, 3))
        ball = sample.get("ball")
        if ball and sample.get("shot") != "replay":
            keys.append({"t": round(t, 3), "x": round(min(1.0, max(0.0, float(ball[0]))), 5)})
    return {"keys": keys, "cuts": cuts}


def _feet(obj: list) -> tuple[float, float]:
    return (obj[3] + obj[5]) / 2, obj[6]


def _gap(ax: float, ay: float, bx: float, by: float) -> float:
    return ((ax - bx) ** 2 + ((ay - by) * ASPECT) ** 2) ** 0.5


def _distance_to_box(x: float, y: float, obj: list) -> float:
    dx = max(obj[3] - x, 0.0, x - obj[5])
    dy = max(obj[4] - y, 0.0, y - obj[6])
    return (dx**2 + (dy * ASPECT) ** 2) ** 0.5


def _follow_in_analysis(stretch: list[dict], x: float, y: float, start: float) -> tuple[list[dict], bool] | None:
    """Keyframes of the player at the point, and whether it was lost; None if there is no player there."""
    if not stretch:
        return None
    first = min(stretch, key=lambda s: abs(s["t"] - start))
    if abs(first["t"] - start) > 0.4:
        return None
    people = [o for o in first.get("objs", []) if o[1] in PLAYER_KINDS]
    if not people:
        return None
    obj = min(people, key=lambda o: _distance_to_box(x, y, o))
    if _distance_to_box(x, y, obj) > NEAR_PLAYER:
        return None
    feet = _feet(obj)
    offset = (x - feet[0], y - feet[1])
    track_id, team = obj[0], obj[2]
    fx, fy = feet
    vx, vy = 0.0, 0.0
    last_t = first["t"]
    points = [(first["t"], fx, fy)]
    lost = False
    for sample in stretch[stretch.index(first) + 1:]:
        objs = sample.get("objs", [])
        match = next((o for o in objs if o[0] == track_id), None)
        dt = sample["t"] - last_t
        if match is None:
            # The track ended: take over from whoever is where the player should be.
            px, py = fx + vx * dt, fy + vy * dt
            near = [o for o in objs if o[1] in PLAYER_KINDS and (team < 0 or o[2] < 0 or o[2] == team)]
            best = min(near, key=lambda o: _gap(px, py, *_feet(o)), default=None)
            if best is not None and _gap(px, py, *_feet(best)) <= NEXT_NEAR + 0.01 * dt:
                match = best
                track_id = best[0]
        if match is None:
            if dt > LOST_AFTER_S:
                lost = True
                break
            continue
        nx, ny = _feet(match)
        if dt > 0:
            vx, vy = (nx - fx) / dt, (ny - fy) / dt
        fx, fy, last_t = nx, ny, sample["t"]
        points.append((sample["t"], fx, fy))
    return _smooth(points, offset, start), lost


def _smooth(points: list[tuple[float, float, float]], offset: tuple[float, float], start: float) -> list[dict]:
    """Detection boxes shake by a few pixels: an average over neighbours keeps markers steady."""
    keys = []
    for i, (t, _, _) in enumerate(points):
        window = points[max(0, i - 1):i + 2]
        x = sum(p[1] for p in window) / len(window) + offset[0]
        y = sum(p[2] for p in window) / len(window) + offset[1]
        keys.append({"t": round(max(start, t), 3), "x": round(min(1.0, max(0.0, x)), 5), "y": round(min(1.0, max(0.0, y)), 5)})
    return keys


def _track_picture(path: Path, points: list[dict], start: float, end: float, width: int, height: int) -> tuple[dict[str, list[dict]], list[int]]:
    w = min(width, TRACK_WIDTH)
    h = int(round(height * w / width)) & ~1
    side = max(16, int(w * BOX_FRAC))
    every = max(1, int(round(SAMPLE_S * TRACK_FPS)))
    lost_after = int(LOST_AFTER_S * TRACK_FPS)
    tracks: dict[str, list[dict]] = {}
    trackers: dict[int, tuple] = {}
    misses: dict[int, int] = {}
    lost: list[int] = []
    index = 0
    for t, frame in read_frames(path, TRACK_FPS, w, h, start=start, duration=end - start):
        if index == 0:
            for p in points:
                x, y = float(p["x"]) * w, float(p["y"]) * h
                box = (max(0, int(x - side / 2)), max(0, int(y - side * BOX_UP)), side, side)
                tracker = cv2.TrackerMIL_create()
                tracker.init(frame, box)
                trackers[p["idx"]] = (tracker, x - box[0], y - box[1])
                misses[p["idx"]] = 0
                tracks[str(p["idx"])] = [{"t": round(start, 3), "x": float(p["x"]), "y": float(p["y"])}]
        else:
            for idx, (tracker, ox, oy) in list(trackers.items()):
                ok, box = tracker.update(frame)
                if not ok:
                    misses[idx] += 1
                    if misses[idx] > lost_after:
                        lost.append(idx)
                        del trackers[idx]
                    continue
                misses[idx] = 0
                if index % every == 0:
                    tracks[str(idx)].append({
                        "t": round(t, 3),
                        "x": round(min(1.0, max(0.0, (box[0] + ox) / w)), 5),
                        "y": round(min(1.0, max(0.0, (box[1] + oy) / h)), 5),
                    })
        index += 1
    if index == 0:
        raise ValueError("Non riesco a leggere il video in questo punto")
    return tracks, lost


def track_points(path: Path, points: list[dict], start: float, end: float, width: int, height: int,
                 analysis: Path | None = None) -> dict:
    """points: [{"idx", "x", "y"}] normalised on the frame at `start`.
    Returns {"tracks": {idx: [{"t", "x", "y"}]}, "lost": [idx], "clamped": bool, "source": "ai" | "image"}; `t` is video time."""
    clamped = end - start > MAX_SECONDS
    end = min(end, start + MAX_SECONDS)
    tracks: dict[str, list[dict]] = {}
    lost: list[int] = []
    remaining = list(points)
    if analysis is not None:
        stretch = _analysis_stretch(analysis, start, end)
        remaining = []
        for p in points:
            found = _follow_in_analysis(stretch, float(p["x"]), float(p["y"]), start)
            if found is None:
                remaining.append(p)
                continue
            tracks[str(p["idx"])] = found[0]
            if found[1]:
                lost.append(int(p["idx"]))
    source = "image" if remaining else "ai"
    if remaining:
        found_tracks, found_lost = _track_picture(path, remaining, start, end, width, height)
        tracks.update(found_tracks)
        lost += found_lost
    return {"tracks": tracks, "lost": sorted(lost), "clamped": clamped, "source": source}
