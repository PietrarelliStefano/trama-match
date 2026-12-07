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

import cv2
import numpy as np

from . import calibtime, lines, relink, shots, smooth, teams
from . import options as vision_options
from .ball import OUTSIDE_MARGIN, BallPicker, distance_outside
from .detect import KINDS, Detections, Detector, ball_tiles, detect_tiles
from .frames import read_frames
from .overlay import ReplayFinder
from .pitch import LENGTH, PENALTY_L, PENALTY_W, VERTICES, WIDTH, Calibration, PitchModel, calibrate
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
    return Calibration(H=H / H[2, 2], inliers=int(cal.inliers * decay), error_m=cal.error_m + 0.15 * age, align=align,
                       source=calibtime.PROPAGATED)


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

    def __call__(self, t: float, frame: np.ndarray, camera: np.ndarray, region: np.ndarray | None = None,
                 hsv: np.ndarray | None = None) -> Calibration | None:
        if region is None:
            region = lines.pitch_region(frame) if hsv is None else lines.pitch_region(frame, hsv)
        mask = lines.line_mask(frame, region) if hsv is None else lines.line_mask(frame, region, hsv)
        # The distance from the lines is the same for the two fits of a frame: computed once, when needed.
        distance: list[np.ndarray] = []

        def fit(H: np.ndarray, anchors: tuple[np.ndarray, np.ndarray] | None, passes: int) -> tuple[np.ndarray, float] | None:
            if mask is None or mask.sum() / 255 < 200:
                return lines.refine(H, frame, anchors, mask, passes=passes, region=region)   # too few lines: None
            if not distance:
                distance.append(lines.distance_map(mask))
            return lines.refine(H, frame, anchors, mask, passes=passes, region=region, distance=distance[0])

        cal: Calibration | None = None
        moved = propagate(self.last[1], camera, t - self.last[0]) if self.last and t - self.last[0] <= PROPAGATE_FOR else None
        if moved is not None and not lines.sane(moved.H, region):
            moved = None
        if moved is not None and self.last[1].align is not None and t - self.last[0] <= 1.0:
            r = fit(moved.H, None, 1)
            if r is not None and r[1] >= MIN_ALIGN and lines.sane(r[0], region):
                cal = Calibration(H=r[0], inliers=10, error_m=0.0, align=r[1], source=calibtime.LINES)
        if cal is None or t - self.last_keypoints >= KEYPOINTS_EVERY:
            self.last_keypoints = t
            kp = self.pitch.keypoints(frame)
            found = calibrate(kp) if kp is not None else None
            if found is not None:
                vis = kp.conf >= 0.5
                r = fit(found.H, (VERTICES[vis], kp.xy[vis]), 2)
                if r is not None and r[1] >= MIN_ALIGN and lines.sane(r[0], region):
                    found = Calibration(H=r[0], inliers=found.inliers, error_m=found.error_m, align=r[1], source=calibtime.LINES)
                if not lines.sane(found.H, region):
                    found = None
            if found is not None and (cal is None or (found.align or 0) > (cal.align or 0)):
                cal = found
        if cal is not None:
            self.last = (t, cal)
            return cal
        if moved is not None:
            # Too few landmarks and lines in view: follow the last good
            # calibration with the camera motion, trusting it less over time.
            self.last = (self.last[0], moved)
            return moved
        # Nothing this step: the camera motion of this frame is not added to any
        # calibration, so carrying the old one on later would place it wrongly.
        self.last = None
        return None


@dataclass
class Models:
    detector: Detector
    pitch: PitchModel


# Each object of a sample: [track id, kind, team, x1, y1, x2, y2, [x m, y m] | None]
# (box normalised to the frame; team 0/1, -1 unknown, -3 referee).
def _r(v: float, nd: int = 3) -> float:
    return round(float(v), nd)


BALL_FAST_MS = 12.0      # m/s: from here the ball is also looked for between two samples (option ball_fps)
BALL_NEW_PX = 12.0       # a tile candidate this far from every candidate of the full frame is a new one
FULL_W, FULL_H = 1920, 1080


def _pick_ball(picker: BallPicker, t: float, balls: Detections, cal: Calibration | None) -> tuple[list[Any] | None, list[Any] | None]:
    """The ball in play among the candidates as a sample entry, and all of them when it was chosen blind."""
    if not len(balls):
        return None, None
    centres = np.stack([(balls.boxes[:, 0] + balls.boxes[:, 2]) / 2, (balls.boxes[:, 1] + balls.boxes[:, 3]) / 2], 1)
    on_pitch = cal.to_pitch(centres) if cal is not None else None
    k = picker.pick(t, balls.scores, on_pitch)
    if k is None:
        return None, None
    (bx, by), pos = centres[k], on_pitch[k] if on_pitch is not None else None
    entry = [_r(bx / WORK_W), _r(by / WORK_H), _r(float(balls.scores[k]), 2), [_r(pos[0], 2), _r(pos[1], 2)] if pos is not None else None]
    blind = None
    if pos is None and len(balls) > 1:
        # Chosen blind: the backfill can re-check them once the pitch is known.
        blind = [[_r(x / WORK_W), _r(y / WORK_H), _r(float(c), 2)] for (x, y), c in zip(centres, balls.scores)]
    return entry, blind


def _new_candidates(tiles: Detections, seen: Detections) -> Detections:
    """The tile candidates that the full frame had not already given (and the picker already judged)."""
    if not len(tiles) or not len(seen):
        return tiles
    c = lambda d: np.stack([(d.boxes[:, 0] + d.boxes[:, 2]) / 2, (d.boxes[:, 1] + d.boxes[:, 3]) / 2], 1)  # noqa: E731
    far = np.linalg.norm(c(tiles)[:, None] - c(seen)[None], axis=2).min(1) > BALL_NEW_PX
    return Detections(tiles.boxes[far], tiles.scores[far], tiles.kinds[far])


def _ball_speed(samples: list[dict[str, Any]]) -> float | None:
    """m/s of the ball over the last two samples, when both saw it on the pitch."""
    if len(samples) < 2:
        return None
    a, b = samples[-2], samples[-1]
    if not (a["ball"] and b["ball"] and a["ball"][3] and b["ball"][3]) or b["cut"] or b["t"] <= a["t"]:
        return None
    return float(np.hypot(b["ball"][3][0] - a["ball"][3][0], b["ball"][3][1] - a["ball"][3][1]) / (b["t"] - a["t"]))


def analyze(path: Path, models: Models, fps: float = 5.0, duration: float | None = None,
            progress: Callable[[float], None] | None = None, options: dict[str, Any] | None = None,
            start: float = 0.0) -> dict[str, Any]:
    """`options`: see options.py (None = the defaults). `start`: seconds skipped at the beginning (for trials on a
    stretch of a video: the frames are then not exactly those of an analysis from the start)."""
    opts, _ = vision_options.resolve(options)
    started = time.monotonic()
    low_conf = opts["detect_low_conf"]
    low_sun = bool(opts["grass_low_sun"])
    conf = float(getattr(models.detector, "conf", 0.3))
    if hasattr(models.detector, "low_conf"):
        models.detector.low_conf = low_conf   # the detector is shared between analyses: set every time
    tracker = Tracker(team_weight=float(opts["track_team_weight"]), kalman=bool(opts["track_kalman"]),
                      low=min(0.2, low_conf) if low_conf else 0.2)
    ball_picker = BallPicker()
    replays = ReplayFinder()
    motion = CameraMotion()
    prev_hist = None
    samples: list[dict[str, Any]] = []
    colors: list[np.ndarray] = []
    color_refs: list[tuple[int, int]] = []   # (sample index, object index) of each colour
    calibrator = Calibrator(models.pitch)
    cameras: list[np.ndarray] = []           # camera motion into each sample
    total = duration or 0
    tiles_always = bool(opts["detect_tiles"])
    full = tiles_always and opts["detect_height"] > WORK_H
    # Frames between two samples, read only for the ball (option ball_fps).
    between = int(round(opts["ball_fps"] / fps)) if opts["ball_fps"] and opts["ball_fps"] > fps else 1
    size = (FULL_W, FULL_H) if full else (WORK_W, WORK_H)
    last_cal: Calibration | None = None
    last_analysable = False

    frames = read_frames(path, fps * between, *size, start=start, duration=duration) if start else \
        read_frames(path, fps * between, *size, duration=duration)
    for index, (t, picture) in enumerate(frames):
        frame = cv2.resize(picture, (WORK_W, WORK_H), interpolation=cv2.INTER_AREA) if full else picture
        if index % between:
            # Between two samples: only the ball, and only when it is lost or fast (a shot lasts a few samples).
            speed = _ball_speed(samples)
            if samples and last_analysable and (samples[-1]["ball"] is None or (speed is not None and speed >= BALL_FAST_MS)):
                balls = models.detector(frame).of("ball")
                if not len(balls):
                    balls = ball_tiles(models.detector, frame)
                entry, _ = _pick_ball(ball_picker, t, balls, last_cal)
                if entry is not None:
                    samples[-1].setdefault("ball_mid", []).append([_r(t - samples[-1]["t"]), *entry])
            continue
        hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)   # once per frame: grass share, playing surface, lines
        replays.update(frame)
        hist = shots.histogram(frame)
        cut = shots.is_cut(prev_hist, hist)
        prev_hist = hist
        if cut:
            tracker.reset()
            motion.reset()
            ball_picker.reset()
            calibrator.reset()

        found = detect_tiles(models.detector, picture, (WORK_W, WORK_H)) if tiles_always else models.detector(frame)
        # Weak boxes (below the detector's own threshold, option detect_low_conf) only continue a track.
        is_ball = found.kinds == BALL
        strong = is_ball | (found.scores >= conf)
        det = found if strong.all() else Detections(found.boxes[strong], found.scores[strong], found.kinds[strong])
        camera = motion.update(frame, det.boxes)
        # The calibration keeps the strict grass: with a low sun the hedges behind the fence are the colour of the lit
        # grass, and a region running over them cost two thirds of the calibrations (compare_options, Correggese–Oltrepò).
        region = lines.pitch_region(frame, hsv)
        cal = calibrator(t, frame, camera, region, hsv)
        grass = teams.grass_reference(frame, region)

        people = np.isin(det.kinds, list(PERSON | {REFEREE}))
        heights = det.boxes[people, 3] - det.boxes[people, 1]
        shot = shots.classify(shots.grass_ratio(frame, hsv, low_sun), heights, WORK_H, cal is not None)
        analysable = shot in ANALYSABLE
        last_cal, last_analysable = cal, analysable

        sample: dict[str, Any] = {"t": _r(t), "shot": shot, "cut": cut, "q": _r(cal.quality, 2) if cal else 0, "objs": [], "ball": None}
        cameras.append(camera)
        if cal is not None and analysable:
            sample["H"] = [_h(v) for v in cal.H.ravel()]
            sample["cs"] = cal.source
            if cal.align is not None:
                sample["al"] = _r(cal.align, 2)

        if analysable:
            person_idx = np.where(people)[0]
            boxes, scores, kinds = det.boxes[person_idx], det.scores[person_idx], det.kinds[person_idx]
            if not strong.all():
                weak = np.isin(found.kinds, list(PERSON | {REFEREE})) & ~strong
                boxes = np.vstack([boxes, found.boxes[weak]])
                scores, kinds = np.concatenate([scores, found.scores[weak]]), np.concatenate([kinds, found.kinds[weak]])
            shirt = [teams.jersey_color(frame, b, grass) for b in boxes]
            ids = tracker.update(t, boxes, scores, camera, shirt if tracker.team_weight > 0 else None)
            feet = np.stack([(boxes[:, 0] + boxes[:, 2]) / 2, boxes[:, 3]], 1) if len(boxes) else np.zeros((0, 2))
            on_pitch = cal.to_pitch(feet) if cal is not None and len(feet) else None
            for j, track_id in enumerate(ids):
                if j >= len(person_idx) and not track_id:
                    continue   # a weak box that continues nothing: thrown away, as before
                kind = int(kinds[j])
                b = boxes[j] / [WORK_W, WORK_H, WORK_W, WORK_H]
                pos = None
                if on_pitch is not None:
                    px, py = on_pitch[j]
                    if -5 <= px <= LENGTH + 5 and -5 <= py <= WIDTH + 5:
                        pos = [_r(px, 2), _r(py, 2)]
                sample["objs"].append([int(track_id), kind, -2, *[_r(v) for v in b], pos, _r(float(scores[j]), 2)])
                if shirt[j] is not None:
                    colors.append(shirt[j])
                    color_refs.append((len(samples), len(sample["objs"]) - 1))
            balls = found.of("ball")
            looked_at_tiles = tiles_always
            if not len(balls) and not looked_at_tiles:
                # Small, far balls (720p footage) are often missed on the shrunk full
                # frame: look again on two tiles at about twice the resolution.
                balls = ball_tiles(models.detector, frame)
                looked_at_tiles = True
            entry, blind = _pick_ball(ball_picker, t, balls, cal)
            if entry is None and len(balls) and opts["ball_tiles_after_reject"] and not looked_at_tiles:
                # Every candidate of the full frame was a spare ball or off the pitch: the
                # ball in play may be one the full frame does not show.
                entry, blind = _pick_ball(ball_picker, t, _new_candidates(ball_tiles(models.detector, frame), balls), cal)
            if entry is not None:
                sample["ball"] = entry
                if blind is not None:
                    sample["_balls"] = blind
        samples.append(sample)
        if progress and total:
            progress(min(0.95, (t - start) / total * 0.95))

    # Replays show past action: nothing in them is placed on the pitch or counted.
    replay = replays.finish([s["t"] for s in samples], [s["t"] for s in samples if s["cut"]])
    for s, flag in zip(samples, replay):
        if flag:
            s.update(shot=shots.REPLAY, objs=[], ball=None, q=0)
            for key in ("H", "_balls", "cs", "al", "ball_mid"):
                s.pop(key, None)
    kept = [i for i, (si, _) in enumerate(color_refs) if not replay[si]]
    colors = [colors[i] for i in kept]
    color_refs = [color_refs[i] for i in kept]
    _backfill_calibration(samples, cameras, fps)
    for s in samples:
        s.pop("_balls", None)
    checked = None
    if opts["calib_check_neighbours"]:
        checked = calibtime.check_neighbours(samples, cameras, (WORK_W, WORK_H))
    if opts["calib_smooth"]:
        calibtime.smooth(samples, cameras, (WORK_W, WORK_H))
    _place_mid_balls(samples, fps)
    # The two kits are learnt from players only; referees' shirts are then judged against them.
    is_player = [samples[si]["objs"][oi][1] in PERSON for si, oi in color_refs]
    player_colors = [c for c, ok in zip(colors, is_player) if ok]
    player_times = np.array([samples[si]["t"] for (si, _), ok in zip(color_refs, is_player) if ok], float)
    team_model = teams.fit(np.array(player_colors), l_weight=float(opts["team_l_weight"]), times=player_times,
                           window_s=float(opts["team_window_s"])) if player_colors else None
    lives = _track_lives(samples)
    joined = _assign_teams(samples, team_model, colors, color_refs, relink_tracks=True, split_on_color=bool(opts["team_split_on_color"]))
    smoothed = smooth.apply(samples) if opts["smooth_positions"] else None
    estimated = _estimate_ball(samples, float(opts["ball_estimate_max_gap_s"])) if opts["ball_estimate"] else 0
    if progress:
        progress(1.0)
    result = {
        "relinked": {"version": relink.VERSION, "joined": joined, "tracks_before": len(lives),
                     "median_before_s": _r(float(np.median(lives)), 1) if lives else 0},
        "version": FORMAT_VERSION,
        "fps": fps,
        "pitch": [LENGTH, WIDTH],
        "teams": {"colors_bgr": team_model.bgr() if team_model else None},
        "samples": samples,
        "elapsed": round(time.monotonic() - started, 1),
        "spare_balls": ball_picker.rejected,
        "options": vision_options.changed(opts),
    }
    if smoothed is not None:
        result["smoothed"] = smoothed
    if checked is not None:
        result["calibration_checked"] = checked
    if estimated:
        result["ball_estimated"] = estimated
    return result


def _track_lives(samples: list[dict[str, Any]]) -> list[float]:
    """Seconds between the first and the last sample of every track (plus one sample)."""
    span: dict[int, list[float]] = {}
    step = min((b["t"] - a["t"] for a, b in zip(samples, samples[1:]) if b["t"] > a["t"]), default=0.2)
    for s in samples:
        for o in s["objs"]:
            if o[0]:
                span.setdefault(o[0], [s["t"], s["t"]])[1] = s["t"]
    return [b - a + step for a, b in span.values()]


def _place_mid_balls(samples: list[dict[str, Any]], fps: float) -> None:
    """Balls seen between two samples (option ball_fps) get their place on the pitch from the calibrations around them."""
    for i, s in enumerate(samples):
        if not s.get("ball_mid"):
            continue
        nxt = samples[i + 1] if i + 1 < len(samples) and not samples[i + 1]["cut"] else None
        for entry in s["ball_mid"]:
            dt, x, y = entry[0], entry[1], entry[2]
            H = np.array(s["H"], float).reshape(3, 3) if "H" in s else None
            if H is not None and nxt is not None and "H" in nxt:
                f = min(1.0, max(0.0, dt * fps))
                H = H * (1 - f) + np.array(nxt["H"], float).reshape(3, 3) * f
            if H is None:
                entry[4] = None
                continue
            p = Calibration(H=H / H[2, 2], inliers=0, error_m=0).to_pitch(np.array([[x * WORK_W, y * WORK_H]]))[0]
            entry[4] = [_r(p[0], 2), _r(p[1], 2)] if distance_outside(p) <= OUTSIDE_MARGIN else None


def _estimate_ball(samples: list[dict[str, Any]], max_gap_s: float) -> int:
    """`ball_est` = [x m, y m] where the ball is not seen for a moment, between two places where it was.

    A straight line between the last and the next position seen, inside the same
    shot and only over gaps up to `max_gap_s`: beyond that a pass may have
    happened in between and the line would be an invention. It is an estimate:
    it never goes in `ball`, so whoever reads the analysis can tell them apart.
    """
    def seen(s: dict[str, Any]) -> list[float] | None:
        return s["ball"][3] if s.get("ball") and s["ball"][3] else None

    count = 0
    last: int | None = None
    for i, s in enumerate(samples):
        s.pop("ball_est", None)
        if s["cut"] or s["shot"] not in ANALYSABLE:
            last = None
        here = seen(s)
        if here is None:
            continue
        if last is not None and i - last > 1 and s["t"] - samples[last]["t"] <= max_gap_s + 1e-6:
            a, t0, span = seen(samples[last]), samples[last]["t"], s["t"] - samples[last]["t"]
            for j in range(last + 1, i):
                f = (samples[j]["t"] - t0) / span
                samples[j]["ball_est"] = [_r(a[0] + (here[0] - a[0]) * f, 2), _r(a[1] + (here[1] - a[1]) * f, 2)]
                count += 1
        last = i
    return count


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
        s["cs"] = calibtime.BACKFILLED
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


REFEREE_SHARE = 0.5         # of nearby detections labelled referee: a referee whatever the shirt
REFEREE_SHARE_ODD = 0.25    # enough when the shirt matches neither team
REFEREE_WINDOW = 7          # detections on each side (~1.5 s at 5 per second) for the share
SPLIT_OFFSET = 100_000      # new track ids for the pieces of a split track
COLOR_SPLIT_MIN = 8         # detections with a team colour on each side of a change of shirt (1.6 s at 5 per second)
COLOR_SPLIT_PURITY = 0.8    # share of them that must agree, on each side


def _color_changes(labels: list[int], depth: int = 3) -> list[int]:
    """Where along a track the shirt changes for good: indices at which a new piece starts.

    `labels`: the team colour of each detection (0 / 1, anything else = unknown).
    The tracker sometimes carries an id from a player to an opponent who crosses
    him: before the crossing the colours say one team, after it the other. A
    change counts only with COLOR_SPLIT_MIN coloured detections on both sides,
    COLOR_SPLIT_PURITY of them agreeing: one odd colour, or a second behind an
    opponent, does not split anything.
    """
    v = np.array([1 if x == 1 else -1 if x == 0 else 0 for x in labels])
    known = np.cumsum(v != 0)
    ones = np.cumsum(v == 1)
    n = len(v)
    if n < 2 * COLOR_SPLIT_MIN or known[-1] < 2 * COLOR_SPLIT_MIN:
        return []
    k = np.arange(1, n)                      # the first piece is [0, k)
    left_n, left_1 = known[k - 1], ones[k - 1]
    right_n, right_1 = known[-1] - left_n, ones[-1] - left_1
    with np.errstate(divide="ignore", invalid="ignore"):
        left_share, right_share = left_1 / left_n, right_1 / right_n
    ok = (left_n >= COLOR_SPLIT_MIN) & (right_n >= COLOR_SPLIT_MIN)
    a = ok & (left_share >= COLOR_SPLIT_PURITY) & (right_share <= 1 - COLOR_SPLIT_PURITY)
    b = ok & (left_share <= 1 - COLOR_SPLIT_PURITY) & (right_share >= COLOR_SPLIT_PURITY)
    if not (a | b).any():
        # No clean cut in two: the track may still change twice (A, B, A). Try the halves.
        if depth <= 0 or n < 4 * COLOR_SPLIT_MIN:
            return []
        mid = n // 2
        return _color_changes(labels[:mid], depth - 1) + [mid + c for c in _color_changes(labels[mid:], depth - 1)]
    # The cut that leaves the fewest detections on the wrong side.
    agree = np.where(a, left_1 + (right_n - right_1), np.where(b, (left_n - left_1) + right_1, -1))
    cut = int(k[int(agree.argmax())])
    if depth <= 0:
        return [cut]
    return _color_changes(labels[:cut], depth - 1) + [cut] + [cut + c for c in _color_changes(labels[cut:], depth - 1)]


def _assign_teams(samples: list[dict[str, Any]], model: teams.TeamModel | None,
                  colors: list[np.ndarray], refs: list[tuple[int, int]], relink_tracks: bool = False,
                  split_on_color: bool = False) -> int:
    """Team 0/1, referee (-3) or unknown (-1) for every detection, consistent along each track.

    The detector calls a player "referee" in a few frames (and the other way
    round), and the tracker sometimes swaps the referee with a player who
    crosses him. So each track is read stretch by stretch: a detection is a
    referee when most detections around it (about 1.5 s each way) are labelled
    so, or many are with a shirt matching neither team. Where a track turns from
    referee to player (or back) it is split in two, and every piece takes the
    team of its shirts.

    `relink_tracks`: broken tracks are joined first (relink.py), on the shirt
    colours of each detection, so the teams are voted on the whole track.
    `split_on_color`: a piece whose shirts change team for good (`_color_changes`)
    is split there too, each part voting on its own.
    Returns the number of joins.
    """
    if model is not None and colors:
        if getattr(model, "windows", None):
            # Colours that follow the light: each one judged against the centres of its part of the match.
            labels, _ = model.assign(np.array(colors), np.array([float(samples[si].get("t", si)) for si, _ in refs]))
        else:
            labels, _ = model.assign(np.array(colors))
        for (si, oi), label in zip(refs, labels):
            samples[si]["objs"][oi][2] = int(label)
    joined = relink.relink(samples)["joined"] if relink_tracks else 0
    tracks: dict[int, list[list[Any]]] = {}
    for s in samples:
        for obj in s["objs"]:
            if obj[0]:
                tracks.setdefault(obj[0], []).append(obj)
    final: dict[int, int] = {}
    piece_of: dict[int, int] = {}   # id(obj) -> track id after splitting
    next_piece: dict[int, int] = {}
    used = set(tracks)

    def new_id(tid: int, k: int) -> int:
        # tid + k·SPLIT_OFFSET reads as "piece k of tid"; when a real track already has
        # that id (very long videos) the piece takes the first id after all those in use.
        piece = tid + SPLIT_OFFSET * k
        if piece in used:
            piece = max(used) + 1
        used.add(piece)
        return piece

    for tid, objs in tracks.items():
        is_ref = np.array([o[1] == REFEREE for o in objs], float)
        odd = np.array([o[2] == -1 for o in objs], float)
        window = np.ones(2 * REFEREE_WINDOW + 1)
        around = np.convolve(np.ones(len(objs)), window, mode="same")  # neighbours that exist
        share = np.convolve(is_ref, window, mode="same") / around
        odd_share = np.convolve(odd, window, mode="same") / around
        referee = (share >= REFEREE_SHARE) | ((share >= REFEREE_SHARE_ODD) & (odd_share >= 0.5))
        # Pieces: runs of the same referee flag.
        piece, pieces = tid, []
        starts: set[int] = set()
        if split_on_color:
            # Inside every stretch that is not a referee, where the shirt changes team.
            run_start = 0
            for i in range(1, len(objs) + 1):
                if i < len(objs) and referee[i] == referee[run_start]:
                    continue
                if not referee[run_start]:
                    run = [o[2] if o[1] != REFEREE else -1 for o in objs[run_start:i]]
                    starts.update(run_start + c for c in _color_changes(run))
                run_start = i
        for i, (o, r) in enumerate(zip(objs, referee)):
            if i and (r != referee[i - 1] or i in starts):
                next_piece[tid] = next_piece.get(tid, 0) + 1
                piece = new_id(tid, next_piece[tid])
            piece_of[id(o)] = piece
            if not pieces or pieces[-1][0] != piece:
                pieces.append((piece, bool(r), []))
            pieces[-1][2].append(o)
        for piece, r, members in pieces:
            if r:
                final[piece] = -3
                continue
            votes = [o[2] for o in members if o[1] != REFEREE and o[2] in (-1, 0, 1)]
            team_votes = [v for v in votes if v in (0, 1)]
            if team_votes and len(team_votes) >= 0.3 * len(votes):
                final[piece] = max(set(team_votes), key=team_votes.count)
            else:
                final[piece] = -1
    for s in samples:
        for obj in s["objs"]:
            if id(obj) in piece_of:
                obj[0] = piece_of[id(obj)]
    keepers = _keepers_and_assistants(samples, final)
    for s in samples:
        for obj in s["objs"]:
            if obj[0] in final:
                obj[2] = final[obj[0]]
                if final[obj[0]] in (0, 1) and obj[0] in keepers:
                    obj[1] = KINDS.index("goalkeeper")
            elif obj[1] == REFEREE:
                obj[2] = -3
            elif obj[2] not in (0, 1):
                obj[2] = -1
    return joined


KEEPER_SHARE = 0.7      # of a track's positions inside one penalty area
ASSISTANT_SHARE = 0.6   # of a track's positions beyond a touchline
KEEPER_WINDOW_S = 300.0  # s around a track where the teams' sides are read (they change ends at half time)
SIDE_MIN_POSITIONS = 20  # positions of each team needed in the window, else it is widened
SIDE_BUCKET_S = 30.0     # the teams' sides are compared in stretches this long to find the change of ends
SIDE_MIN_BUCKETS = 10    # stretches needed on each side of a change of ends (5 minutes)
SIDE_MIN_GAP_M = 2.0     # mean distance between the two teams' average x on each side of it
SIDE_PAUSE_S = 5.0       # a pause in the positions this long, near the change, is half time


def _change_of_ends(team_t: dict[int, np.ndarray], team_x: dict[int, np.ndarray]) -> float | None:
    """When the teams change ends (whole-match video), or None if they never do.

    Every SIDE_BUCKET_S the gap between the two teams' average x is taken; the
    change is the one split of the video after which that gap has the opposite
    sign, consistently on both sides (a window around a goalkeeper track near
    half time would otherwise mix the two halves and can pick the wrong team).
    """
    if not len(team_t[0]) or not len(team_t[1]):
        return None
    b0 = (team_t[0] // SIDE_BUCKET_S).astype(int)
    b1 = (team_t[1] // SIDE_BUCKET_S).astype(int)
    first = min(b0.min(), b1.min())
    n = int(max(b0.max(), b1.max()) - first + 1)
    cnt0 = np.bincount(b0 - first, minlength=n)
    cnt1 = np.bincount(b1 - first, minlength=n)
    sum0 = np.bincount(b0 - first, weights=team_x[0], minlength=n)
    sum1 = np.bincount(b1 - first, weights=team_x[1], minlength=n)
    ok = (cnt0 >= 5) & (cnt1 >= 5)
    if ok.sum() < 2 * SIDE_MIN_BUCKETS:
        return None
    idx = np.where(ok)[0]
    gap = np.clip(sum0[ok] / cnt0[ok] - sum1[ok] / cnt1[ok], -15, 15)   # team 0 left of team 1: negative
    before = np.cumsum(gap)
    total = before[-1]
    best, best_k = 0.0, None
    for k in range(SIDE_MIN_BUCKETS, len(gap) - SIDE_MIN_BUCKETS + 1):
        a, b = before[k - 1], total - before[k - 1]
        if a * b >= 0:
            continue
        mean_a, mean_b = a / k, b / (len(gap) - k)
        if min(abs(mean_a), abs(mean_b)) < SIDE_MIN_GAP_M:
            continue
        agree = (np.mean(np.sign(gap[:k]) == np.sign(a)) + np.mean(np.sign(gap[k:]) == np.sign(b))) / 2
        if agree < 0.6:
            continue
        score = abs(a - b)
        if score > best:
            best, best_k = score, k
    if best_k is None or best < 1.5 * abs(total):
        return None
    # The stretch at the change mixes the two halves: the change itself is the
    # longest pause in the play near it (half time; at least a few seconds even
    # when the video skips the break), else where the sides flip second by second.
    lo = (idx[best_k - 1] + first - 1) * SIDE_BUCKET_S
    hi = (idx[best_k] + first + 2) * SIDE_BUCKET_S
    times = np.unique(np.concatenate([team_t[0], team_t[1]]))
    times = times[(times >= lo) & (times <= hi)]
    if len(times) >= 2:
        pause = np.diff(times)
        j = int(pause.argmax())
        if pause[j] >= SIDE_PAUSE_S:
            return float(times[j] + times[j + 1]) / 2
    sign_a = np.sign(before[best_k - 1])   # < 0: team 0 on the left before the change
    steps = np.arange(lo, hi, 1.0)
    fit = []
    for c in steps:
        score = 0.0
        for k, sign in ((0, 1), (1, -1)):
            sel = (team_t[k] >= lo) & (team_t[k] <= hi)
            side = np.where(team_t[k][sel] < c, sign_a, -sign_a)
            # Positive when the team stands on the side it should have at that time.
            score += np.sum(side * sign * (team_x[k][sel] - LENGTH / 2))
        fit.append(score)
    return float(steps[int(np.argmax(fit))])


def _left_team(team_t: dict[int, np.ndarray], team_x: dict[int, np.ndarray], t0: float, t1: float,
               bounds: tuple[float, float] = (-np.inf, np.inf)) -> int | None:
    """The team standing on average on the left half around [t0, t1]; the window grows until both teams are seen.

    `bounds`: the half the track is in; the window never leaves it.
    """
    if not len(team_x[0]) or not len(team_x[1]):
        return None
    span = KEEPER_WINDOW_S
    end = min(bounds[1], max(float(team_t[0].max()), float(team_t[1].max())))
    start = max(bounds[0], min(float(team_t[0].min()), float(team_t[1].min())))
    while True:
        lo, hi = max(bounds[0], t0 - span), min(bounds[1], t1 + span)
        means = []
        for k in (0, 1):
            inside = (team_t[k] >= lo) & (team_t[k] <= hi)
            means.append(team_x[k][inside] if inside.sum() >= SIDE_MIN_POSITIONS else None)
        if means[0] is not None and means[1] is not None:
            return 0 if means[0].mean() < means[1].mean() else 1
        if lo <= start and hi >= end:
            # Not enough even over the whole half (or video): whatever there is.
            inside = [(team_t[k] >= bounds[0]) & (team_t[k] <= bounds[1]) for k in (0, 1)]
            if inside[0].any() and inside[1].any():
                return 0 if team_x[0][inside[0]].mean() < team_x[1][inside[1]].mean() else 1
            return 0 if team_x[0].mean() < team_x[1].mean() else 1
        span *= 2


def _keepers_and_assistants(samples: list[dict[str, Any]], label: dict[int, int]) -> set[int]:
    """Tracks whose shirt matches neither team: goalkeepers and assistant referees.

    An assistant runs along a touchline, outside the pitch; a goalkeeper stays
    in a penalty area and belongs to the team that defends that goal (the team
    standing on average nearer to it, around the time of the track and in the
    same half: the teams change ends at half time). Returns the goalkeepers' track ids.
    """
    pos: dict[int, list[tuple[float, float]]] = {}
    when: dict[int, list[float]] = {}
    team_pts: dict[int, list[tuple[float, float]]] = {0: [], 1: []}
    for i, s in enumerate(samples):
        t = float(s.get("t", i))
        for obj in s["objs"]:
            if not obj[0] or not obj[7]:
                continue
            pos.setdefault(obj[0], []).append(obj[7])
            when.setdefault(obj[0], []).append(t)
            if label.get(obj[0]) in (0, 1):
                team_pts[label[obj[0]]].append((t, obj[7][0]))
    team_t = {k: np.array([p[0] for p in v], float) for k, v in team_pts.items()}
    team_x = {k: np.array([p[1] for p in v], float) for k, v in team_pts.items()}
    change = _change_of_ends(team_t, team_x)
    y0, y1 = (WIDTH - PENALTY_W) / 2, (WIDTH + PENALTY_W) / 2
    keepers: set[int] = set()
    for tid, pts in pos.items():
        if label.get(tid) != -1 or len(pts) < 5:
            continue
        xy = np.array(pts)
        outside = np.mean((xy[:, 1] < -0.5) | (xy[:, 1] > WIDTH + 0.5))
        in_box = (xy[:, 1] >= y0) & (xy[:, 1] <= y1)
        left = np.mean(in_box & (xy[:, 0] <= PENALTY_L))
        right = np.mean(in_box & (xy[:, 0] >= LENGTH - PENALTY_L))
        if outside >= ASSISTANT_SHARE:
            label[tid] = -3
        elif max(left, right) >= KEEPER_SHARE:
            t0, t1 = min(when[tid]), max(when[tid])
            bounds = (-np.inf, np.inf)
            if change is not None:
                bounds = (-np.inf, change) if (t0 + t1) / 2 < change else (change, np.inf)
            left_team = _left_team(team_t, team_x, t0, t1, bounds)
            if left_team is None:
                continue
            label[tid] = left_team if left > right else 1 - left_team
            keepers.add(tid)
    return keepers


def save(result: dict[str, Any], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8") as fh:
        json.dump(result, fh, separators=(",", ":"))
    tmp.replace(path)


def load(path: Path) -> dict[str, Any]:
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def relink_saved(path: Path) -> dict[str, Any] | None:
    """Joins the broken tracks of an analysis made before relink.py (once): the new summary, or None if nothing changed."""
    result = load(path)
    if relink.relink_document(result) is None:
        return None
    save(result, path)
    return summary(result)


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


def summary(result: dict[str, Any], diagnose: bool = False) -> dict[str, Any]:
    """Figures shown to the analyst to judge how reliable the analysis is.

    `diagnose`: with the figures of `diagnostics` too (the pre-analysis of a video saves them in the
    project; the documents made from external tracking keep the short form).
    """
    samples = result["samples"]
    analysable = [s for s in samples if s["shot"] in ANALYSABLE]
    objs = [o for s in analysable for o in s["objs"]]
    tracks = {o[0] for o in objs if o[0]}
    out = {
        "samples": len(samples),
        "fps": result["fps"],
        "analysable": len(analysable),
        "calibrated": sum(1 for s in analysable if "H" in s),
        "with_ball": sum(1 for s in analysable if s["ball"]),
        "spare_balls": result.get("spare_balls", 0),
        "positions": sum(1 for o in objs if o[7]),
        "detections": len(objs),
        "tracks": len(tracks),
        "shots": {k: sum(1 for s in samples if s["shot"] == k) for k in (shots.WIDE, shots.MEDIUM, shots.CLOSE, shots.OTHER, shots.REPLAY)},
        "elapsed": result["elapsed"],
    }
    if result.get("relinked"):
        out["relinked"] = result["relinked"]   # tracks already joined (relink.py)
    if diagnose:
        out.update(diagnostics(result))
    return out


BALL_GAP_BUCKETS = (0.4, 1.0, 2.0, 5.0)   # s: gaps of the ball up to each, then longer


def diagnostics(result: dict[str, Any]) -> dict[str, Any]:
    """What the analyst's zip must tell about a real video: where the pre-analysis is weak.

    All from the saved document, so it also works on the analyses made before
    (the figures that need the new fields are simply missing there).
    - `cuts`, `cuts_per_min`: changes of shot found (a tactical camera should have about none);
    - `persons_per_sample`: people seen in an analysable sample (median, and share of samples with fewer than 16);
    - `calibration`: how each calibrated sample got its homography (lines / keypoints only / carried by the
      camera / walked back / replaced), `keypoints_only_share`, and the alignment score (10th percentile, median);
    - `ball_gaps`: how many times the ball is lost for up to 0.4 / 1 / 2 / 5 s and longer, inside a shot
      (from the last sample with it to the next), and `lost`: lost and not seen again before the shot ends;
    - `ball_estimated`: samples with an estimated ball position (`ball_est`);
    - `confidence`: the detector's score of the people kept (10th percentile, median) and share below 0.5;
    - `track_median_s`: median life of a track, and before joining the broken ones when known.
    """
    samples = result["samples"]
    analysable = [s for s in samples if s["shot"] in ANALYSABLE]
    out: dict[str, Any] = {}
    if not samples:
        return out
    minutes = max((samples[-1]["t"] - samples[0]["t"]) / 60, 1e-6)
    cuts = sum(1 for s in samples[1:] if s["cut"])
    out["cuts"] = cuts
    out["cuts_per_min"] = _r(cuts / minutes, 2)
    if analysable:
        people = np.array([sum(1 for o in s["objs"] if o[1] != REFEREE) for s in analysable])
        out["persons_per_sample"] = {"median": float(np.median(people)), "mean": _r(float(people.mean()), 1),
                                     "under_16": _r(float(np.mean(people < 16)), 3)}
    sources = [s["cs"] for s in analysable if "H" in s and "cs" in s]
    if sources:
        names = {calibtime.LINES: "lines", calibtime.KEYPOINTS: "keypoints", calibtime.PROPAGATED: "propagated",
                 calibtime.BACKFILLED: "backfilled", calibtime.REPLACED: "replaced"}
        out["calibration"] = {name: sources.count(code) for code, name in names.items()}
        out["keypoints_only_share"] = _r(sources.count(calibtime.KEYPOINTS) / len(sources), 3)
        align = [s["al"] for s in analysable if "al" in s]
        if align:
            out["align"] = {"p10": _r(float(np.quantile(align, 0.1)), 2), "median": _r(float(np.median(align)), 2)}
    # Gaps of the ball: runs of analysable samples without it, between two samples with it, with no cut inside.
    gaps: list[float] = []
    last_seen: float | None = None
    missing = False
    lost = 0   # seen, then not seen again before the shot ends
    for s in samples:
        if s["cut"] or s["shot"] not in ANALYSABLE:
            lost += last_seen is not None and missing
            last_seen, missing = None, False
            if s["shot"] not in ANALYSABLE:
                continue
        if s["ball"]:
            if last_seen is not None and missing:
                gaps.append(s["t"] - last_seen)
            last_seen, missing = s["t"], False
        else:
            missing = True
    lost += last_seen is not None and missing
    hist = {}
    lower = 0.0
    for upper in BALL_GAP_BUCKETS:
        hist[f"<={upper:g}s"] = sum(1 for g in gaps if lower < g - 1e-6 <= upper)   # the gap is last seen → seen again
        lower = upper
    hist[f">{BALL_GAP_BUCKETS[-1]:g}s"] = sum(1 for g in gaps if g - 1e-6 > BALL_GAP_BUCKETS[-1])
    hist["lost"] = int(lost)
    out["ball_gaps"] = hist
    estimated = sum(1 for s in samples if s.get("ball_est"))
    if estimated:
        out["ball_estimated"] = estimated
    mid = sum(len(s.get("ball_mid") or ()) for s in samples)
    if mid:
        out["ball_between_samples"] = mid
    conf = [o[8] for s in analysable for o in s["objs"] if len(o) > 8 and o[8] is not None]
    if conf:
        out["confidence"] = {"p10": _r(float(np.quantile(conf, 0.1)), 2), "median": _r(float(np.median(conf)), 2),
                             "under_0.5": _r(float(np.mean(np.array(conf) < 0.5)), 3)}
    lives = _track_lives(analysable)
    if lives:
        out["track_median_s"] = _r(float(np.median(lives)), 1)
    for key in ("smoothed", "calibration_checked", "options"):
        if result.get(key):
            out[key] = result[key]
    return out
