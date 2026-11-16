"""Shot changes and shot types, needed for TV footage (close-ups, replays, crowd).

Only wide and medium shots of the pitch go on to calibration and tracking.
"""

from __future__ import annotations

import cv2
import numpy as np

WIDE, MEDIUM, CLOSE, OTHER = "campo_largo", "campo_medio", "primo_piano", "altro"
REPLAY = "replay"  # set afterwards, from the on-screen graphics (see overlay.py)


def grass_ratio(frame: np.ndarray, hsv: np.ndarray | None = None) -> float:
    """Share of grass-coloured pixels in the lower two thirds of the picture. `hsv`: the whole frame already converted."""
    h = frame.shape[0]
    hsv = cv2.cvtColor(frame[h // 3:], cv2.COLOR_BGR2HSV) if hsv is None else hsv[h // 3:]
    mask = cv2.inRange(hsv, (30, 40, 40), (90, 255, 255))
    return float(mask.mean() / 255)


def histogram(frame: np.ndarray) -> np.ndarray:
    small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [32, 16], [0, 180, 0, 256])
    return cv2.normalize(hist, hist).flatten()


def is_cut(prev: np.ndarray | None, current: np.ndarray, threshold: float = 0.55) -> bool:
    """A sharp change of colour distribution between samples: a new shot."""
    if prev is None:
        return True
    return float(cv2.compareHist(prev, current, cv2.HISTCMP_CORREL)) < threshold


def classify(grass: float, person_heights: np.ndarray, frame_height: int, calibrated: bool) -> str:
    tallest = float(person_heights.max()) / frame_height if len(person_heights) else 0.0
    if grass < 0.15:
        return OTHER
    if tallest > 0.45 or (grass < 0.35 and len(person_heights) < 3):
        return CLOSE
    if calibrated and tallest < 0.22:
        return WIDE
    return MEDIUM if tallest < 0.45 else CLOSE
