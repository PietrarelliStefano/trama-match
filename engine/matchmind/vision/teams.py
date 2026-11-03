"""Team assignment from jersey colour.

Each player's torso colour (grass pixels removed) is measured in Lab; the two
most common colours across the match become the two teams. Players far from
both (typically goalkeepers) are kept apart.

The grass is removed by its own colour in each frame, not by a fixed range of
greens: a yellow or dark green shirt under floodlights falls inside any such
range, and whole teams were left without a colour.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass
class Grass:
    lab: np.ndarray   # median Lab colour of the playing surface in this frame
    tol: float        # pixels closer than this to it are grass


def grass_reference(frame: np.ndarray, region: np.ndarray) -> Grass | None:
    """The grass colour of this frame, from the playing surface (sampled for speed)."""
    lab = cv2.cvtColor(frame[::4, ::4], cv2.COLOR_BGR2LAB)
    px = lab[region[::4, ::4] > 0].astype(np.float32)
    if len(px) < 500:
        return None
    ref = np.median(px, axis=0)
    # Mowing stripes and shadows spread the grass around its median; a wider
    # tolerance would also eat dark green shirts (Frosinone-Sassuolo: 1.5x, 8-12).
    tol = float(np.clip(1.5 * float(np.median(np.linalg.norm(px - ref, axis=1))), 8.0, 12.0))
    return Grass(lab=ref, tol=tol)


def jersey_color(frame: np.ndarray, box: np.ndarray, grass: Grass | None = None) -> np.ndarray | None:
    """Median Lab colour of the shirt area, or None if too small or hidden."""
    x1, y1, x2, y2 = box.astype(int)
    h, w = y2 - y1, x2 - x1
    if h < 24 or w < 8:
        return None
    # Upper body: below the head, above the shorts, central part of the width.
    crop = frame[max(0, y1 + int(h * 0.18)):max(0, y1 + int(h * 0.5)), max(0, x1 + int(w * 0.2)):max(0, x2 - int(w * 0.2))]
    if crop.size == 0:
        return None
    lab = cv2.cvtColor(crop, cv2.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float32)
    if grass is not None:
        keep = lab[np.linalg.norm(lab - grass.lab, axis=1) > grass.tol]
        if len(keep) < 12:
            return None
        return np.median(keep, axis=0)
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV).reshape(-1, 3)
    is_grass = (hsv[:, 0] >= 30) & (hsv[:, 0] <= 90) & (hsv[:, 1] > 40)
    keep = lab[~is_grass]
    if len(keep) < 20:
        return None
    return np.median(keep, axis=0)


@dataclass
class TeamModel:
    centers: np.ndarray   # (2, 3) Lab
    spread: float         # typical distance of a player from his team colour

    def assign(self, colors: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Team index (0/1, or -1 for "different shirt") and confidence 0..1 per colour."""
        d = np.linalg.norm(colors[:, None, :] - self.centers[None], axis=2)
        team = d.argmin(1)
        near, far = d.min(1), d.max(1)
        confidence = np.clip(1 - near / (far + 1e-6), 0, 1)
        team[near > self.spread * 3.0] = -1
        return team, confidence

    def bgr(self) -> list[list[int]]:
        lab = self.centers.astype(np.uint8).reshape(1, 2, 3)
        return cv2.cvtColor(lab, cv2.COLOR_LAB2BGR).reshape(2, 3).tolist()


def fit(colors: np.ndarray, seed: int = 0) -> TeamModel | None:
    """Two-cluster k-means; ignores the 10% of samples furthest from both clusters."""
    if len(colors) < 10:
        return None
    data = colors.astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 50, 0.5)
    cv2.setRNGSeed(seed)
    _, labels, centers = cv2.kmeans(data, 2, None, criteria, 5, cv2.KMEANS_PP_CENTERS)
    d = np.linalg.norm(data - centers[labels.ravel()], axis=1)
    inliers = d <= np.quantile(d, 0.9)
    _, labels, centers = cv2.kmeans(data[inliers], 2, None, criteria, 5, cv2.KMEANS_PP_CENTERS)
    spread = float(np.median(np.linalg.norm(data[inliers] - centers[labels.ravel()], axis=1))) or 1.0
    return TeamModel(centers=centers, spread=max(spread, 4.0))
