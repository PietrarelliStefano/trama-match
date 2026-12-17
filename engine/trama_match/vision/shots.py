"""Shot changes and shot types, needed for TV footage (close-ups, replays, crowd).

Only wide and medium shots of the pitch go on to calibration and tracking.
"""

from __future__ import annotations

import cv2
import numpy as np

WIDE, MEDIUM, CLOSE, OTHER = "campo_largo", "campo_medio", "primo_piano", "altro"
REPLAY = "replay"  # set afterwards, from the on-screen graphics (see overlay.py)


def grass_mask(hsv: np.ndarray, low_sun: bool = False) -> np.ndarray:
    """Grass-coloured pixels (255). `low_sun` (option grass_low_sun): with the sun low, the grass in the shadows is very
    dark and the grass in the sun turns yellow; both still count (the yellow only when not bright, as ad boards are).
    Only to tell a shot of the pitch from «altro»: the calibration keeps its own strict grass (lines.pitch_region)."""
    green = cv2.inRange(hsv, (30, 40, 40), (90, 255, 255))
    if not low_sun:
        return green
    shade = cv2.inRange(hsv, (30, 40, LOW_SUN_VAL), (90, 255, 255))
    golden = cv2.inRange(hsv, (LOW_SUN_HUE, LOW_SUN_SAT, LOW_SUN_VAL), (29, 255, LOW_SUN_GOLD_VAL))
    return cv2.bitwise_or(shade, golden)


# Option grass_low_sun: grass in a deep shadow is this dark (V), grass lit by a low sun this yellow (H) and saturated,
# and never brighter than LOW_SUN_GOLD_VAL (yellow ad boards are). Measured on a Veo match (Correggese–Oltrepò) at sunset.
LOW_SUN_VAL = 10
LOW_SUN_HUE = 18
LOW_SUN_SAT = 60
LOW_SUN_GOLD_VAL = 170


def grass_ratio(frame: np.ndarray, hsv: np.ndarray | None = None, low_sun: bool = False) -> float:
    """Share of grass-coloured pixels in the lower two thirds of the picture. `hsv`: the whole frame already converted."""
    h = frame.shape[0]
    hsv = cv2.cvtColor(frame[h // 3:], cv2.COLOR_BGR2HSV) if hsv is None else hsv[h // 3:]
    return float(grass_mask(hsv, low_sun).mean() / 255)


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
