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


@dataclass
class Track:
    id: int
    box: np.ndarray
    velocity: np.ndarray = field(default_factory=lambda: np.zeros(4, np.float32))
    last_t: float = 0.0
    hits: int = 1

    def predicted(self, t: float) -> np.ndarray:
        return self.box + self.velocity * (t - self.last_t)


class Tracker:
    def __init__(self, high: float = 0.5, low: float = 0.2, max_distance: float = 0.9, max_age: float = 1.5):
        self.high, self.low, self.max_distance, self.max_age = high, low, max_distance, max_age
        self.tracks: list[Track] = []
        self._next = 1

    def reset(self) -> None:
        """After a shot change nothing can be matched with what came before."""
        self.tracks = []

    def update(self, t: float, boxes: np.ndarray, scores: np.ndarray, camera: np.ndarray | None = None) -> np.ndarray:
        """Returns a track id for each detection (0 = not tracked)."""
        ids = np.zeros(len(boxes), dtype=int)
        self.tracks = [tr for tr in self.tracks if t - tr.last_t <= self.max_age]
        if camera is not None:
            for tr in self.tracks:
                tr.box = warp_boxes(tr.box[None], camera)[0]
        pending = list(range(len(self.tracks)))
        for stage in ("high", "low"):
            det_idx = np.where(scores >= self.high)[0] if stage == "high" else np.where((scores >= self.low) & (scores < self.high))[0]
            det_idx = det_idx[ids[det_idx] == 0]
            if not len(det_idx) or not pending:
                continue
            predicted = np.array([self.tracks[i].predicted(t) for i in pending])
            cost = distance_cost(predicted, boxes[det_idx])
            rows, cols = linear_sum_assignment(cost)
            matched_tracks = set()
            for r, c in zip(rows, cols):
                if cost[r, c] > self.max_distance:
                    continue
                track = self.tracks[pending[r]]
                d = det_idx[c]
                dt = max(t - track.last_t, 1e-3)
                track.velocity = 0.6 * track.velocity + 0.4 * (boxes[d] - track.box) / dt
                track.box, track.last_t = boxes[d].astype(np.float32), t
                track.hits += 1
                ids[d] = track.id
                matched_tracks.add(pending[r])
            pending = [p for p in pending if p not in matched_tracks]
        for d in np.where((ids == 0) & (scores >= self.high))[0]:
            self.tracks.append(Track(id=self._next, box=boxes[d].astype(np.float32), last_t=t))
            ids[d] = self._next
            self._next += 1
        return ids
