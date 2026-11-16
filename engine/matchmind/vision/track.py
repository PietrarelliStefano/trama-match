"""Multi-object tracking in the spirit of ByteTrack: confident detections first,
then weak ones to keep tracks alive through occlusions.

Samples are a fraction of a second apart and TV cameras pan, so boxes are
first moved by the camera motion, then by each player's own velocity, and
matched on distance (relative to body height) rather than on box overlap."""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment


class CameraMotion:
    """Global image motion between consecutive samples, measured on the background."""

    def __init__(self, scale: float = 0.5):
        self.scale = scale
        self.prev: np.ndarray | None = None

    def reset(self) -> None:
        self.prev = None

    def update(self, frame: np.ndarray, people: np.ndarray) -> np.ndarray:
        """2×3 affine transform mapping previous-frame pixels to this frame."""
        identity = np.array([[1, 0, 0], [0, 1, 0]], np.float32)
        gray = cv2.cvtColor(cv2.resize(frame, None, fx=self.scale, fy=self.scale), cv2.COLOR_BGR2GRAY)
        prev, self.prev = self.prev, gray
        if prev is None:
            return identity
        mask = np.full(prev.shape, 255, np.uint8)
        for x1, y1, x2, y2 in (people * self.scale).astype(int):
            mask[max(0, y1):y2, max(0, x1):x2] = 0  # players move on their own
        pts = cv2.goodFeaturesToTrack(prev, maxCorners=400, qualityLevel=0.01, minDistance=8, mask=mask)
        if pts is None or len(pts) < 12:
            return identity
        nxt, status, _ = cv2.calcOpticalFlowPyrLK(prev, gray, pts, None, winSize=(21, 21), maxLevel=3)
        ok = status.ravel() == 1
        if ok.sum() < 12:
            return identity
        affine, _ = cv2.estimateAffinePartial2D(pts[ok], nxt[ok], method=cv2.RANSAC, ransacReprojThreshold=2.0)
        if affine is None:
            return identity
        affine = affine.astype(np.float32)
        affine[:, 2] /= self.scale
        return affine


def warp_boxes(boxes: np.ndarray, affine: np.ndarray) -> np.ndarray:
    if len(boxes) == 0:
        return boxes
    pts = boxes.reshape(-1, 2)
    moved = pts @ affine[:, :2].T + affine[:, 2]
    return moved.reshape(-1, 4)


def iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    if len(a) == 0 or len(b) == 0:
        return np.zeros((len(a), len(b)), dtype=np.float32)
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area_a = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    area_b = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    return inter / (area_a[:, None] + area_b[None, :] - inter + 1e-9)


def distance_cost(predicted: np.ndarray, boxes: np.ndarray) -> np.ndarray:
    """Foot-point distance in body heights, lowered when the boxes overlap and have similar size."""
    def feet(b):
        return np.stack([(b[:, 0] + b[:, 2]) / 2, b[:, 3]], 1)
    heights = np.maximum(predicted[:, 3] - predicted[:, 1], 1)
    d = np.linalg.norm(feet(predicted)[:, None] - feet(boxes)[None], axis=2) / heights[:, None]
    size = np.abs(np.log((boxes[None, :, 3] - boxes[None, :, 1] + 1) / (heights[:, None] + 1)))
    return d + 0.5 * size - 0.3 * iou_matrix(predicted, boxes)


# Shirt colours (Lab) in the association cost: two boxes of clearly different colour are
# unlikely to be the same player. The lightness counts less (sun and shadow change it).
COLOR_L_WEIGHT = 0.5
COLOR_SAME = 12.0     # Lab distance up to which two colours are the same shirt
COLOR_OTHER = 35.0    # ... from which they are surely two shirts
COLOR_MIN_SEEN = 3    # colours a track needs before its own colour counts
COLOR_BLEND = 0.15    # weight of a new colour in the track's own


def color_cost(track_colors: list[np.ndarray | None], det_colors: list[np.ndarray | None]) -> np.ndarray:
    """0 (same shirt, or unknown) … 1 (surely another shirt) for every track × detection."""
    out = np.zeros((len(track_colors), len(det_colors)), np.float32)
    rows = [i for i, c in enumerate(track_colors) if c is not None]
    cols = [j for j, c in enumerate(det_colors) if c is not None]
    if not rows or not cols:
        return out
    scale = np.array([COLOR_L_WEIGHT, 1.0, 1.0], np.float32)
    a = np.array([track_colors[i] for i in rows], np.float32) * scale
    b = np.array([det_colors[j] for j in cols], np.float32) * scale
    d = np.linalg.norm(a[:, None] - b[None], axis=2)
    out[np.ix_(rows, cols)] = np.clip((d - COLOR_SAME) / (COLOR_OTHER - COLOR_SAME), 0, 1)
    return out


@dataclass
class Track:
    id: int
    box: np.ndarray
    velocity: np.ndarray = field(default_factory=lambda: np.zeros(4, np.float32))
    last_t: float = 0.0
    hits: int = 1
    color: np.ndarray | None = None
    colors_seen: int = 0
    # Kalman filter on the box (constant velocity), used with Tracker(kalman=True):
    # variance of position, of velocity and their covariance, the same for the four sides.
    cov: tuple[float, float, float] = (4.0, 0.0, 400.0)

    def predicted(self, t: float) -> np.ndarray:
        return self.box + self.velocity * (t - self.last_t)

    def own_color(self) -> np.ndarray | None:
        return self.color if self.colors_seen >= COLOR_MIN_SEEN else None

    def add_color(self, color: np.ndarray | None) -> None:
        if color is None:
            return
        c = np.asarray(color, np.float32)
        # The first few colours are averaged, then the colour follows slowly (light changes
        # along the pitch); one odd colour (another player in front) moves it little.
        w = max(COLOR_BLEND, 1.0 / (self.colors_seen + 1))
        self.color = c if self.color is None else (1 - w) * self.color + w * c
        self.colors_seen += 1

    def correct(self, t: float, box: np.ndarray, accel: float, noise: float) -> None:
        """Kalman step: the box moves on with its speed, then is pulled towards the one seen."""
        dt = max(t - self.last_t, 1e-3)
        a, b, c = self.cov
        q = accel * accel
        a, b, c = a + 2 * dt * b + dt * dt * c + q * dt ** 4 / 4, b + dt * c + q * dt ** 3 / 2, c + q * dt * dt
        r = noise * noise
        k0, k1 = a / (a + r), b / (a + r)
        residual = box - (self.box + self.velocity * dt)
        self.box = (self.box + self.velocity * dt + k0 * residual).astype(np.float32)
        self.velocity = (self.velocity + k1 * residual).astype(np.float32)
        self.cov = (a - k0 * a, b - k0 * b, c - k1 * b)
        self.last_t = t


class Tracker:
    """`team_weight`: what a surely different shirt adds to the cost (0 = shirts ignored, as before;
    the cost is in body heights and a match needs less than `max_distance`). `kalman`: the box and its
    speed come from a Kalman filter instead of a running mean of the last displacements."""

    def __init__(self, high: float = 0.5, low: float = 0.2, max_distance: float = 0.9, max_age: float = 1.5,
                 team_weight: float = 0.0, kalman: bool = False):
        self.high, self.low, self.max_distance, self.max_age = high, low, max_distance, max_age
        self.team_weight, self.kalman = team_weight, kalman
        self.tracks: list[Track] = []
        self._next = 1

    def reset(self) -> None:
        """After a shot change nothing can be matched with what came before."""
        self.tracks = []

    def update(self, t: float, boxes: np.ndarray, scores: np.ndarray, camera: np.ndarray | None = None,
               colors: list[np.ndarray | None] | None = None) -> np.ndarray:
        """Returns a track id for each detection (0 = not tracked). `colors`: the shirt colour (Lab) of each, or None."""
        ids = np.zeros(len(boxes), dtype=int)
        self.tracks = [tr for tr in self.tracks if t - tr.last_t <= self.max_age]
        if camera is not None:
            for tr in self.tracks:
                tr.box = warp_boxes(tr.box[None], camera)[0]
        use_colors = self.team_weight > 0 and colors is not None
        pending = list(range(len(self.tracks)))
        for stage in ("high", "low"):
            det_idx = np.where(scores >= self.high)[0] if stage == "high" else np.where((scores >= self.low) & (scores < self.high))[0]
            det_idx = det_idx[ids[det_idx] == 0]
            if not len(det_idx) or not pending:
                continue
            predicted = np.array([self.tracks[i].predicted(t) for i in pending])
            cost = distance_cost(predicted, boxes[det_idx])
            choice = cost
            if use_colors:
                # The shirts only choose between boxes that are both near enough: whether a box is
                # near enough is still a matter of distance alone, or one odd colour (another
                # player in front for a frame) would end the track.
                choice = cost + self.team_weight * color_cost([self.tracks[i].own_color() for i in pending], [colors[d] for d in det_idx])
            rows, cols = linear_sum_assignment(choice)
            matched_tracks = set()
            for r, c in zip(rows, cols):
                if cost[r, c] > self.max_distance:
                    continue
                track = self.tracks[pending[r]]
                d = det_idx[c]
                if self.kalman:
                    height = max(float(boxes[d][3] - boxes[d][1]), 8.0)
                    # A player changes speed by a few m/s² (a body height is about 1.8 m); a box is off by a few px.
                    track.correct(t, boxes[d].astype(np.float32), accel=2.0 * height, noise=0.06 * height + 1.0)
                else:
                    dt = max(t - track.last_t, 1e-3)
                    track.velocity = 0.6 * track.velocity + 0.4 * (boxes[d] - track.box) / dt
                    track.box, track.last_t = boxes[d].astype(np.float32), t
                track.hits += 1
                if use_colors:
                    track.add_color(colors[d])
                ids[d] = track.id
                matched_tracks.add(pending[r])
            pending = [p for p in pending if p not in matched_tracks]
        for d in np.where((ids == 0) & (scores >= self.high))[0]:
            track = Track(id=self._next, box=boxes[d].astype(np.float32), last_t=t)
            if use_colors:
                track.add_color(colors[d])
            self.tracks.append(track)
            ids[d] = self._next
            self._next += 1
        return ids
