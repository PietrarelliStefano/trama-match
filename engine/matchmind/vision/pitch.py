"""Pitch calibration: field keypoints → homography from image to a 105×68 m pitch.

The keypoint model is "Soccana_Keypoint" (YOLO11-pose, 29 landmarks, trained
on SoccerNet calibration data): each landmark is a line intersection of the
real markings, so the homography can be fitted on true FIFA measures.
Pitch coordinates: metres, origin at the top-left corner seen from the main
camera, x along the length (left goal → right goal), y across the width.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from .onnx import letterbox, session

LENGTH, WIDTH = 105.0, 68.0
PENALTY_W, PENALTY_L = 40.32, 16.5
GOAL_W, GOAL_L = 18.32, 5.5
CIRCLE_R = 9.15
SPOT = 11.0
ARC_TIP = SPOT + CIRCLE_R  # furthest point of the penalty arc from the goal line


def _vertices() -> np.ndarray:
    l, w = LENGTH, WIDTH
    pw, pl, gw, gl, r = PENALTY_W, PENALTY_L, GOAL_W, GOAL_L, CIRCLE_R
    top_p, bot_p = (w - pw) / 2, (w + pw) / 2
    top_g, bot_g = (w - gw) / 2, (w + gw) / 2
    return np.array([
        (0, 0),                                  # 0 sideline_top_left
        (0, top_p), (pl, top_p),                 # 1-2 big_rect_left_top pt1/pt2
        (0, bot_p), (pl, bot_p),                 # 3-4 big_rect_left_bottom
        (0, top_g), (gl, top_g),                 # 5-6 small_rect_left_top
        (0, bot_g), (gl, bot_g),                 # 7-8 small_rect_left_bottom
        (0, w),                                  # 9 sideline_bottom_left
        (ARC_TIP, w / 2),                        # 10 left_semicircle_right
        (l / 2, 0), (l / 2, w),                  # 11-12 center_line top/bottom
        (l / 2, w / 2 - r), (l / 2, w / 2 + r),  # 13-14 center_circle top/bottom
        (l / 2, w / 2),                          # 15 field_center
        (l, 0),                                  # 16 sideline_top_right
        (l, top_p), (l - pl, top_p),             # 17-18 big_rect_right_top
        (l, bot_p), (l - pl, bot_p),             # 19-20 big_rect_right_bottom
        (l, top_g), (l - gl, top_g),             # 21-22 small_rect_right_top
        (l, bot_g), (l - gl, bot_g),             # 23-24 small_rect_right_bottom
        (l, w),                                  # 25 sideline_bottom_right
        (l - ARC_TIP, w / 2),                    # 26 right_semicircle_left
        (l / 2 - r, w / 2), (l / 2 + r, w / 2),  # 27-28 center_circle left/right
    ], dtype=np.float32)


VERTICES = _vertices()
NUM_KEYPOINTS = len(VERTICES)


@dataclass
class PitchKeypoints:
    xy: np.ndarray       # (29, 2) frame pixels
    conf: np.ndarray     # (29,)
    score: float         # pitch detection confidence


@dataclass
class Calibration:
    """Homography image → pitch metres, with how much it can be trusted."""

    H: np.ndarray
    inliers: int
    error_m: float       # mean reprojection error of the inliers, in metres
    align: float | None = None  # share of the visible pitch lines matched, after refining on the lines
    # Where it comes from: "l" fitted on the lines, "k" keypoints only, "p" the previous one moved with the camera.
    source: str = "k"

    def to_pitch(self, points: np.ndarray) -> np.ndarray:
        pts = np.asarray(points, dtype=np.float32).reshape(-1, 1, 2)
        return cv2.perspectiveTransform(pts, self.H).reshape(-1, 2)

    def to_image(self, points: np.ndarray) -> np.ndarray:
        pts = np.asarray(points, dtype=np.float32).reshape(-1, 1, 2)
        return cv2.perspectiveTransform(pts, np.linalg.inv(self.H)).reshape(-1, 2)

    @property
    def quality(self) -> float:
        """0..1: lines matched (when refined), otherwise many inliers and a small error."""
        if self.align is not None:
            return float(min(1.0, max(0.0, (self.align - 0.2) / 0.4)))
        return float(min(1.0, self.inliers / 10) * max(0.0, 1 - self.error_m / 3))


class PitchModel:
    def __init__(self, path: Path, input_size: int = 640):
        self.session = session(path)
        self.input = self.session.get_inputs()[0].name
        self.size = input_size

    def keypoints(self, frame: np.ndarray) -> PitchKeypoints | None:
        blob, lb = letterbox(frame, self.size)
        out = self.session.run(None, {self.input: blob})[0][0]  # (5 + 29×3, anchors)
        scores = out[4]
        best = int(scores.argmax())
        if scores[best] < 0.25:
            return None
        kp = out[5:, best].reshape(NUM_KEYPOINTS, 3)
        return PitchKeypoints(xy=lb.to_frame(kp[:, :2]), conf=kp[:, 2].astype(np.float32), score=float(scores[best]))


def calibrate(kp: PitchKeypoints, min_conf: float = 0.5, min_points: int = 4) -> Calibration | None:
    mask = kp.conf >= min_conf
    if mask.sum() < min_points:
        return None
    src = kp.xy[mask].astype(np.float32)
    dst = VERTICES[mask]
    H, inlier_mask = cv2.findHomography(src, dst, cv2.RANSAC, 1.5)
    if H is None:
        return None
    inl = inlier_mask.ravel().astype(bool)
    if inl.sum() < min_points:
        return None
    if not _well_spread(dst[inl]) or not _plausible(H, kp.xy[mask][inl]):
        return None
    projected = cv2.perspectiveTransform(src[inl].reshape(-1, 1, 2), H).reshape(-1, 2)
    error = float(np.linalg.norm(projected - dst[inl], axis=1).mean())
    return Calibration(H=H, inliers=int(inl.sum()), error_m=error)


def _well_spread(points: np.ndarray, min_area: float = 40.0) -> bool:
    """Nearly collinear landmarks (e.g. only the halfway line) give a meaningless homography."""
    hull = cv2.convexHull(points.astype(np.float32))
    return cv2.contourArea(hull) >= min_area


def _plausible(H: np.ndarray, image_points: np.ndarray) -> bool:
    """The mapping must keep orientation and land the visible area on (or near) the pitch."""
    if np.linalg.det(H[:2, :2]) == 0 or abs(H[2, 2]) < 1e-9:
        return False
    x0, y0 = image_points.min(axis=0)
    x1, y1 = image_points.max(axis=0)
    box = np.array([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], np.float32).reshape(-1, 1, 2)
    on_pitch = cv2.perspectiveTransform(box, H).reshape(-1, 2)
    margin = 25.0
    inside = (on_pitch[:, 0] > -margin) & (on_pitch[:, 0] < LENGTH + margin) & \
             (on_pitch[:, 1] > -margin) & (on_pitch[:, 1] < WIDTH + margin)
    if not inside.all():
        return False
    # Same winding in image and on the pitch (no mirror image).
    area_img = cv2.contourArea(box.reshape(-1, 2), oriented=True)
    area_pitch = cv2.contourArea(on_pitch.astype(np.float32), oriented=True)
    return area_img * area_pitch > 0
