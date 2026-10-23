"""AI pre-analysis of one video: shots, calibration, detection, teams, tracking, positions.

The result is a compact, resolution-independent document saved in the
project cache; the interface draws it over the video and on the 2D pitch.
"""

from __future__ import annotations

import gzip
import json
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import numpy as np

from . import lines, shots, teams
from .ball import OUTSIDE_MARGIN, BallPicker, distance_outside
from .detect import KINDS, Detector
from .frames import read_frames
from .pitch import LENGTH, VERTICES, WIDTH, Calibration, PitchModel, calibrate
from .track import CameraMotion, Tracker

FORMAT_VERSION = 1
WORK_W, WORK_H = 1280, 720
PERSON = {KINDS.index("player"), KINDS.index("goalkeeper")}
REFEREE = KINDS.index("referee")
BALL = KINDS.index("ball")
ANALYSABLE = (shots.WIDE, shots.MEDIUM)


PROPAGATE_FOR = 8.0  # seconds a calibration can be carried by camera motion alone
MIN_ALIGN = 0.3      # share of the visible pitch lines matched for a refined calibration to be kept
KEYPOINTS_EVERY = 1.0  # s: keypoints are checked at least this often, even while the lines hold


def propagate(cal: Calibration, camera: np.ndarray, age: float) -> Calibration:
    """Image moved by `camera` (previous → current pixels): H_new = H · camera⁻¹."""
    A = np.vstack([camera, [0, 0, 1]]).astype(np.float64)
    H = cal.H @ np.linalg.inv(A)
    decay = max(0.0, 1 - age / PROPAGATE_FOR)
    align = cal.align * decay if cal.align is not None else None
    return Calibration(H=H / H[2, 2], inliers=int(cal.inliers * decay), error_m=cal.error_m + 0.15 * age, align=align)


def _h(v: float) -> float:
    """Homography entry: significant digits, the perspective terms are tiny."""
    return float(f"{float(v):.7g}")


class Calibrator:
    """Per-frame calibration: keypoints for a first guess, then fitted on the painted lines.

    While the lines keep matching, each frame starts from the previous one moved
    by the camera motion, and the keypoint model only runs every few seconds.
    """

    def __init__(self, pitch: PitchModel):
        self.pitch = pitch
        self.last: tuple[float, Calibration] | None = None   # last good calibration
        self.last_keypoints = -1e9

    def reset(self) -> None:
        self.last = None

    def __call__(self, t: float, frame: np.ndarray, camera: np.ndarray) -> Calibration | None:
        mask = lines.line_mask(frame)
        cal: Calibration | None = None
        moved = propagate(self.last[1], camera, t - self.last[0]) if self.last and t - self.last[0] <= PROPAGATE_FOR else None
        if moved is not None and self.last[1].align is not None and t - self.last[0] <= 1.0:
            r = lines.refine(moved.H, frame, None, mask, passes=1)
            if r is not None and r[1] >= MIN_ALIGN:
                cal = Calibration(H=r[0], inliers=10, error_m=0.0, align=r[1])
        if cal is None or t - self.last_keypoints >= KEYPOINTS_EVERY:
            self.last_keypoints = t
            kp = self.pitch.keypoints(frame)
            found = calibrate(kp) if kp is not None else None
            if found is not None:
                vis = kp.conf >= 0.5
                r = lines.refine(found.H, frame, (VERTICES[vis], kp.xy[vis]), mask)
                if r is not None and r[1] >= MIN_ALIGN:
                    found = Calibration(H=r[0], inliers=found.inliers, error_m=found.error_m, align=r[1])
                if cal is None or (found.align or 0) > (cal.align or 0):
                    cal = found
        if cal is not None:
            self.last = (t, cal)
            return cal
        if moved is not None:
            # Too few landmarks and lines in view: follow the last good
            # calibration with the camera motion, trusting it less over time.
            self.last = (self.last[0], moved)
            return moved
        return None


@dataclass
class Models:
    detector: Detector
    pitch: PitchModel


# Each object of a sample: [track id, kind, team, x1, y1, x2, y2, [x m, y m] | None]
# (box normalised to the frame; team 0/1, -1 unknown, -3 referee).
def _r(v: float, nd: int = 3) -> float:
    return round(float(v), nd)


def analyze(path: Path, models: Models, fps: float = 5.0, duration: float | None = None,
            progress: Callable[[float], None] | None = None) -> dict[str, Any]:
    started = time.monotonic()
    tracker = Tracker()
    ball_picker = BallPicker()
    motion = CameraMotion()
    prev_hist = None
    samples: list[dict[str, Any]] = []
    colors: list[np.ndarray] = []
    color_refs: list[tuple[int, int]] = []   # (sample index, object index) of each colour
    calibrator = Calibrator(models.pitch)
    cameras: list[np.ndarray] = []           # camera motion into each sample
    total = duration or 0

    for t, frame in read_frames(path, fps, WORK_W, WORK_H, duration=duration):
        hist = shots.histogram(frame)
        cut = shots.is_cut(prev_hist, hist)
        prev_hist = hist
        if cut:
            tracker.reset()
            motion.reset()
            ball_picker.reset()
            calibrator.reset()

        det = models.detector(frame)
        camera = motion.update(frame, det.boxes)
        cal = calibrator(t, frame, camera)

        people = np.isin(det.kinds, list(PERSON | {REFEREE}))
        heights = det.boxes[people, 3] - det.boxes[people, 1]
        shot = shots.classify(shots.grass_ratio(frame), heights, WORK_H, cal is not None)
        analysable = shot in ANALYSABLE

        sample: dict[str, Any] = {"t": _r(t), "shot": shot, "cut": cut, "q": _r(cal.quality, 2) if cal else 0, "objs": [], "ball": None}
        cameras.append(camera)
        if cal is not None and analysable:
            sample["H"] = [_h(v) for v in cal.H.ravel()]

        if analysable:
            person_idx = np.where(people)[0]
            ids = tracker.update(t, det.boxes[person_idx], det.scores[person_idx], camera)
            feet = np.stack([(det.boxes[person_idx, 0] + det.boxes[person_idx, 2]) / 2, det.boxes[person_idx, 3]], 1) if len(person_idx) else np.zeros((0, 2))
            on_pitch = cal.to_pitch(feet) if cal is not None and len(feet) else None
            for j, (i, track_id) in enumerate(zip(person_idx, ids)):
                kind = int(det.kinds[i])
                b = det.boxes[i] / [WORK_W, WORK_H, WORK_W, WORK_H]
                pos = None
                if on_pitch is not None:
                    px, py = on_pitch[j]
                    if -5 <= px <= LENGTH + 5 and -5 <= py <= WIDTH + 5:
                        pos = [_r(px, 2), _r(py, 2)]
                sample["objs"].append([int(track_id), kind, -2, *[_r(v) for v in b], pos])
                if kind in PERSON:
                    color = teams.jersey_color(frame, det.boxes[i])
                    if color is not None:
                        colors.append(color)
                        color_refs.append((len(samples), len(sample["objs"]) - 1))
            balls = det.of("ball")
            if len(balls):
                centres = np.stack([(balls.boxes[:, 0] + balls.boxes[:, 2]) / 2, (balls.boxes[:, 1] + balls.boxes[:, 3]) / 2], 1)
                on_pitch_balls = cal.to_pitch(centres) if cal is not None else None
                k = ball_picker.pick(t, balls.scores, on_pitch_balls)
                if k is not None:
                    (bx, by), pos = centres[k], on_pitch_balls[k] if on_pitch_balls is not None else None
                    sample["ball"] = [_r(bx / WORK_W), _r(by / WORK_H), _r(float(balls.scores[k]), 2),
                                      [_r(pos[0], 2), _r(pos[1], 2)] if pos is not None else None]
                    if pos is None and len(balls) > 1:
                        # Chosen blind: the backfill can re-check them once the pitch is known.
                        sample["_balls"] = [[_r(x / WORK_W), _r(y / WORK_H), _r(float(c), 2)] for (x, y), c in zip(centres, balls.scores)]
        samples.append(sample)
        if progress and total:
            progress(min(0.95, t / total * 0.95))

    _backfill_calibration(samples, cameras, fps)
    for s in samples:
        s.pop("_balls", None)
    team_model = teams.fit(np.array(colors)) if colors else None
    _assign_teams(samples, team_model, colors, color_refs)
    if progress:
        progress(1.0)
    return {
        "version": FORMAT_VERSION,
        "fps": fps,
        "pitch": [LENGTH, WIDTH],
        "teams": {"colors_bgr": team_model.bgr() if team_model else None},
        "samples": samples,
        "elapsed": round(time.monotonic() - started, 1),
        "spare_balls": ball_picker.rejected,
    }


def _backfill_calibration(samples: list[dict[str, Any]], cameras: list[np.ndarray], fps: float) -> None:
    """Samples before the first good calibration of a shot get it by walking back with the camera motion."""
    limit = int(PROPAGATE_FOR * fps)
    for i in range(len(samples) - 2, -1, -1):
        s, nxt = samples[i], samples[i + 1]
        if "H" in s or "H" not in nxt or nxt["cut"] or s["shot"] not in ANALYSABLE or nxt.get("back", 0) >= limit:
            continue
        A = np.vstack([cameras[i + 1], [0, 0, 1]]).astype(np.float64)
        H = np.array(nxt["H"], dtype=np.float64).reshape(3, 3) @ A  # pixels of i → pixels of i+1 → pitch
        H /= H[2, 2]
        s["H"] = [_h(v) for v in H.ravel()]
        s["back"] = nxt.get("back", 0) + 1
        s["q"] = _r(max(0.0, nxt["q"] * (1 - 1 / max(limit, 1))), 2)
        cal = Calibration(H=H, inliers=0, error_m=0)
        for obj in s["objs"]:
            x1, y1, x2, y2 = obj[3:7]
            px, py = cal.to_pitch(np.array([[(x1 + x2) / 2 * WORK_W, y2 * WORK_H]]))[0]
            obj[7] = [_r(px, 2), _r(py, 2)] if -5 <= px <= LENGTH + 5 and -5 <= py <= WIDTH + 5 else None
        if s["ball"]:
            cands = s.get("_balls") or [s["ball"][:3]]
            pts = cal.to_pitch(np.array([[x * WORK_W, y * WORK_H] for x, y, _ in cands]))
            inside = [j for j, p in enumerate(pts) if distance_outside(p) <= OUTSIDE_MARGIN]
            if inside:
                j = max(inside, key=lambda j: cands[j][2])
                s["ball"] = [*cands[j], [_r(pts[j][0], 2), _r(pts[j][1], 2)]]
            else:
                s["ball"] = None   # only balls off the pitch: spare balls


def _assign_teams(samples: list[dict[str, Any]], model: teams.TeamModel | None,
                  colors: list[np.ndarray], refs: list[tuple[int, int]]) -> None:
    """Team per detection, then a majority vote per track so a whole track has one team."""
    votes: dict[int, list[int]] = {}
    if model is not None and colors:
        labels, _ = model.assign(np.array(colors))
        for (si, oi), label in zip(refs, labels):
            obj = samples[si]["objs"][oi]
            obj[2] = int(label)
            if obj[0]:
                votes.setdefault(obj[0], []).append(int(label))
    majority = {tid: max(set(v), key=v.count) for tid, v in votes.items()}
    for s in samples:
        for obj in s["objs"]:
            if obj[1] == REFEREE:
                obj[2] = -3                      # referee
            elif obj[0] in majority:
                obj[2] = majority[obj[0]]
            elif obj[2] == -2:
                obj[2] = -1                      # unknown


def save(result: dict[str, Any], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8") as fh:
        json.dump(result, fh, separators=(",", ":"))
    tmp.replace(path)


def load(path: Path) -> dict[str, Any]:
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def heatmap(samples: list[dict[str, Any]], team: int, track: int | None = None, cell: float = 1.0) -> np.ndarray:
    """Time spent per pitch cell (seconds-weighted counts), for a team or a single track."""
    nx, ny = int(LENGTH / cell), int(WIDTH / cell)
    grid = np.zeros((ny, nx), np.float32)
    for s in samples:
        for obj in s["objs"]:
            pos = obj[7]
            if pos is None or obj[2] != team or (track is not None and obj[0] != track):
                continue
            x = min(nx - 1, max(0, int(pos[0] / cell)))
            y = min(ny - 1, max(0, int(pos[1] / cell)))
            grid[y, x] += 1
    return grid


def summary(result: dict[str, Any]) -> dict[str, Any]:
    """Figures shown to the analyst to judge how reliable the analysis is."""
    samples = result["samples"]
    analysable = [s for s in samples if s["shot"] in ANALYSABLE]
    objs = [o for s in analysable for o in s["objs"]]
    tracks = {o[0] for o in objs if o[0]}
    return {
        "samples": len(samples),
        "fps": result["fps"],
        "analysable": len(analysable),
        "calibrated": sum(1 for s in analysable if "H" in s),
        "with_ball": sum(1 for s in analysable if s["ball"]),
        "spare_balls": result.get("spare_balls", 0),
        "positions": sum(1 for o in objs if o[7]),
        "detections": len(objs),
        "tracks": len(tracks),
        "shots": {k: sum(1 for s in samples if s["shot"] == k) for k in (shots.WIDE, shots.MEDIUM, shots.CLOSE, shots.OTHER)},
        "elapsed": result["elapsed"],
    }
