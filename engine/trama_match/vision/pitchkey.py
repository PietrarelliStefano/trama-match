"""Chroma key of the pitch: what is grass, where the field ends and what stands on it, without any analysis.

No fixed green: the frame's own grass colour is estimated first, as light, stripes and pitches differ.
`field` is where a graphic may show: the pitch's own outline when the calibration knows it, as the
grass's colour wobbles from frame to frame and climbs green boards, without what is not grass and
comes in from outside it or is wider than a person, otherwise the grass with what stands on it. `foreground` is who stands on the field, so that a player the analysis has missed
(or a video without one) stays in front: only pieces shaped like a person, because lines, shadows
and patches of grass that also differ from the grass around them flickered in front of the graphic.
Inside the analysis's boxes the key says nothing: `playermask.py` is more precise there.
A shirt the colour of the grass cannot be told apart here.
`app/src/editor/pitchKey.ts` is the same algorithm for the preview: keep them in step. The common golden test
(`tests/golden-masks/`, `tests/test_golden_masks.py` and `goldenMasks.test.ts`) fails when they give different pixels.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

WORK_WIDTH = 960
WORK_HEIGHT = 540
SMALL = 4              # the field's shape and the grass colour are read on a frame this many times smaller
# Grass, in OpenCV's HSV (hue 0..179).
HUE_MIN, HUE_MAX = 25, 95
SAT_MIN, VAL_MIN = 35, 35
MIN_GRASS = 0.3        # less grass than this: a close-up or the stands, no key
HUE_MARGIN = 3         # around the band that holds most of the grass
PEAK_SHARE = 0.9       # the band holds this share of the grass-coloured pixels
# Most of real grass is in a narrow band of hues: measured at most 28 on whole matches, 60 or more on a coloured test picture.
CORE_SHARE = 0.7
MAX_CORE_BAND = 40
VAL_SHADOW = 0.55      # shadows darker than the grass's darkest 5% by this factor are not grass any more
SAT_SHADOW = 0.6
CLOSE_SMALL = 3        # radius (small frame) that joins the grass across lines and players
OPEN_SMALL = 5         # radius (small frame) that cuts off what only touches the field, as the stairs of the stands
BLOCK = 24             # side of the blocks of the local grass colour, in px of the working frame
MIN_BLOCK_GRASS = 0.25 # a block with less grass than this takes the colour of its neighbours
COLOR_DISTANCE = 55    # sum over the three channels: as in playermask, a pixel this far from the local grass stands out
# What stands on the field.
MIN_AREA = 28          # px of the working frame: smaller pieces are noise
LINE_SAT, LINE_VAL = 110, 90  # white and pale, seen through the grass
LINE_LONG = 5.0        # a pale piece this many times longer than its mean width is a line, however wide near the camera
LINE_WIDTH = 2         # radius: pale parts thinner than this are lines, not bodies
LINE_MEAN_WIDTH = 3.0  # area over longest side: thinner than this (px) is a line or a curve of one, whatever its colour
# What a person looks like, in px of the working frame. Crouched people and the ball do not pass: seen on a real match,
# what would let them through also lets through shadows and pieces of lines.
BODY_HEIGHT = (14, 140)
BODY_MAX_WIDTH = 70
BODY_MIN_RATIO = 1.1   # height over width
BODY_MIN_FILL = 0.3    # share of its box
FIELD_MARGIN = 1.5     # metres around the lines the grass may still count as field
EDGE_CLOSE = 2         # radius in px of the working frame: joins the grass across the pitch lines
BOX_MARGIN = 6         # px of the working frame around the analysis's boxes


@dataclass(frozen=True)
class GrassModel:
    hue_lo: int
    hue_hi: int
    sat_lo: int
    val_lo: int


def _band(hist: np.ndarray, wanted: float) -> tuple[int, int]:
    """The narrowest band around the peak, grown towards the fuller side, that holds `wanted` pixels."""
    lo = hi = int(hist.argmax())
    held = int(hist[lo])
    while held < wanted:
        left = int(hist[lo - 1]) if lo > HUE_MIN else -1
        right = int(hist[hi + 1]) if hi < HUE_MAX else -1
        if left >= right:
            lo -= 1
            held += left
        else:
            hi += 1
            held += right
    return lo, hi


def grass_model(small_hsv: np.ndarray) -> GrassModel | None:
    """The grass colour of this frame; None when there is not enough grass in it."""
    h, s, v = small_hsv[..., 0], small_hsv[..., 1], small_hsv[..., 2]
    green = (h >= HUE_MIN) & (h <= HUE_MAX) & (s >= SAT_MIN) & (v >= VAL_MIN)
    count = int(green.sum())
    if count < MIN_GRASS * h.size:
        return None
    hist = np.bincount(h[green], minlength=180)
    lo, hi = _band(hist, CORE_SHARE * count)
    if hi - lo > MAX_CORE_BAND:
        return None
    lo, hi = _band(hist, PEAK_SHARE * count)
    band = green & (h >= lo) & (h <= hi)
    return GrassModel(max(0, lo - HUE_MARGIN), min(179, hi + HUE_MARGIN),
                      max(SAT_MIN // 2, int(np.percentile(s[band], 5) * SAT_SHADOW)),
                      max(VAL_MIN // 2, int(np.percentile(v[band], 5) * VAL_SHADOW)))


def local_grass(work: np.ndarray, grass: np.ndarray) -> np.ndarray:
    """The grass colour around each pixel (BGR, float): mown stripes and shadows change it across the frame."""
    h, w = grass.shape
    rows, cols = h // BLOCK + 1, w // BLOCK + 1
    # Blocks of the same size all over: the last row and column run past the frame and hold less.
    padded = cv2.copyMakeBorder((work * grass[..., None]).astype(np.float32), 0, rows * BLOCK - h, 0, cols * BLOCK - w, cv2.BORDER_CONSTANT)
    weight = cv2.copyMakeBorder(grass.astype(np.float32), 0, rows * BLOCK - h, 0, cols * BLOCK - w, cv2.BORDER_CONSTANT)
    total = cv2.resize(padded, (cols, rows), interpolation=cv2.INTER_AREA)
    share = cv2.resize(weight, (cols, rows), interpolation=cv2.INTER_AREA)
    known = share >= MIN_BLOCK_GRASS
    colours = np.zeros((rows, cols, 3), np.float64)
    colours[known] = total[known] / share[known][:, None]
    # Blocks without grass take the average of the known ones around them, until all are filled.
    while not known.all() and known.any():
        nxt = known.copy()
        for r, c in zip(*np.nonzero(~known)):
            near = [(a, b) for a in range(max(0, r - 1), min(rows, r + 2)) for b in range(max(0, c - 1), min(cols, c + 2)) if known[a, b]]
            if near:
                colours[r, c] = np.mean([colours[a, b] for a, b in near], axis=0)
                nxt[r, c] = True
        known = nxt
    # Each block's colour holds at its centre, and blends towards the next.
    gy = np.clip((np.arange(h) + 0.5) / BLOCK - 0.5, 0, rows - 1)
    gx = np.clip((np.arange(w) + 0.5) / BLOCK - 0.5, 0, cols - 1)
    return cv2.remap(colours.astype(np.float32), *np.meshgrid(gx.astype(np.float32), gy.astype(np.float32)), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def _grass(hsv: np.ndarray, m: GrassModel) -> np.ndarray:
    return (hsv[..., 0] >= m.hue_lo) & (hsv[..., 0] <= m.hue_hi) & (hsv[..., 1] >= m.sat_lo) & (hsv[..., 2] >= m.val_lo)


def _filled_largest(on: np.ndarray) -> np.ndarray:
    """The largest piece, with its holes filled."""
    count, labels, stats, _ = cv2.connectedComponentsWithStats(on.astype(np.uint8), connectivity=4)
    if count < 2:
        return np.zeros(on.shape, bool)
    largest = labels == 1 + int(stats[1:, cv2.CC_STAT_AREA].argmax())
    h, w = on.shape
    outside = np.ones((h + 2, w + 2), bool)
    outside[1:-1, 1:-1] = ~largest
    seen, lab2, _, _ = cv2.connectedComponentsWithStats(outside.astype(np.uint8), connectivity=4)
    return ~(lab2[1:-1, 1:-1] == lab2[0, 0]) if seen else largest


def field_from_pitch(pitch: np.ndarray) -> np.ndarray:
    """The pitch's outline with a margin, from `pitch` = metres → frame 0..1, as a boolean image of the working size."""
    x0, y0, x1, y1 = -FIELD_MARGIN, -FIELD_MARGIN, 105 + FIELD_MARGIN, 68 + FIELD_MARGIN
    # Many points on each side: a corner behind the camera does not project, and only that piece is lost.
    n = 40
    t = np.arange(n) / n
    outline = np.vstack([np.c_[x0 + (x1 - x0) * t, np.full(n, y0)], np.c_[np.full(n, x1), y0 + (y1 - y0) * t],
                         np.c_[x1 - (x1 - x0) * t, np.full(n, y1)], np.c_[np.full(n, x0), y1 - (y1 - y0) * t]])
    v = (pitch @ np.c_[outline, np.ones(len(outline))].T).T
    seen = v[:, 2] > 1e-6
    out = np.zeros((WORK_HEIGHT, WORK_WIDTH), np.uint8)
    if seen.sum() >= 3:
        points = v[seen, :2] / v[seen, 2:] * [WORK_WIDTH, WORK_HEIGHT]
        cv2.fillPoly(out, [np.round(points * 8).astype(np.int32)], 1, lineType=cv2.LINE_8, shift=3)
    return out.astype(bool)


def _without_what_comes_from_outside(outline: np.ndarray, grass: np.ndarray) -> np.ndarray:
    """The outline without what is not grass and reaches its edge or is wider than a person: the calibration can be
    metres off on one side, and a graphic would climb the boards and the benches. Lines are joined over, so they do not count."""
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (EDGE_CLOSE * 2 + 1, EDGE_CLOSE * 2 + 1))
    joined = cv2.morphologyEx(grass.astype(np.uint8), cv2.MORPH_CLOSE, kernel).astype(bool)
    _, labels, stats, _ = cv2.connectedComponentsWithStats((~joined | ~outline).astype(np.uint8), connectivity=4)
    reached = stats[:, cv2.CC_STAT_WIDTH] > BODY_MAX_WIDTH
    reached[np.unique(labels[~outline])] = True
    reached[0] = False
    return outline & ~reached[labels]


def _is_person(w: int, h: int, area: int) -> bool:
    return (area >= MIN_AREA and area / max(w, h) >= LINE_MEAN_WIDTH and BODY_HEIGHT[0] <= h <= BODY_HEIGHT[1]
            and w <= BODY_MAX_WIDTH and h >= w * BODY_MIN_RATIO and area / (w * h) >= BODY_MIN_FILL)


def key(frame: np.ndarray, pitch: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray] | None:
    """(field, foreground) as boolean images of the working size; None when the frame has no pitch to speak of.
    `pitch` = metres → frame 0..1, when the calibration knows it."""
    work = cv2.resize(frame, (WORK_WIDTH, WORK_HEIGHT), interpolation=cv2.INTER_AREA)
    small = cv2.resize(work, (WORK_WIDTH // SMALL, WORK_HEIGHT // SMALL), interpolation=cv2.INTER_AREA)
    model = grass_model(cv2.cvtColor(small, cv2.COLOR_BGR2HSV))
    if model is None:
        return None
    hsv = cv2.cvtColor(work, cv2.COLOR_BGR2HSV)
    grass = _grass(hsv, model)
    if pitch is not None:
        field = _without_what_comes_from_outside(field_from_pitch(pitch), grass)
    else:
        # The field's shape, from the grass joined across lines and players.
        small_grass = _grass(cv2.cvtColor(small, cv2.COLOR_BGR2HSV), model)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (CLOSE_SMALL * 2 + 1, CLOSE_SMALL * 2 + 1))
        joined = cv2.morphologyEx(small_grass.astype(np.uint8), cv2.MORPH_CLOSE, kernel)
        cut = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (OPEN_SMALL * 2 + 1, OPEN_SMALL * 2 + 1))
        joined = cv2.morphologyEx(joined, cv2.MORPH_OPEN, cut).astype(bool)
        # Blended up, or the edge of the field would be a staircase of the small frame's pixels.
        field = cv2.resize(_filled_largest(joined).astype(np.float32), (WORK_WIDTH, WORK_HEIGHT), interpolation=cv2.INTER_LINEAR) > 0.5
    # What stands on it: far from the grass around it, and not a pitch line.
    on = field & (np.abs(work.astype(np.float32) - local_grass(work, grass)).sum(axis=2) > COLOR_DISTANCE)
    white = (hsv[..., 1] < LINE_SAT) & (hsv[..., 2] > LINE_VAL)
    pale = (on & white).astype(np.uint8)
    body = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (LINE_WIDTH * 2 + 1, LINE_WIDTH * 2 + 1))
    thick = cv2.dilate(cv2.morphologyEx(pale, cv2.MORPH_OPEN, body), body).astype(bool)
    on &= ~(pale.astype(bool) & ~thick)
    count, labels, stats, _ = cv2.connectedComponentsWithStats((on & white).astype(np.uint8), connectivity=8)
    for c in range(1, count):
        x, y, w, h, area = stats[c]
        if max(w, h) * max(w, h) >= LINE_LONG * area:
            on[y:y + h, x:x + w] &= labels[y:y + h, x:x + w] != c
    count, labels, stats, _ = cv2.connectedComponentsWithStats(on.astype(np.uint8), connectivity=8)
    foreground = np.zeros(on.shape, bool)
    for c in range(1, count):
        x, y, w, h, area = stats[c]
        if _is_person(int(w), int(h), int(area)):
            foreground[y:y + h, x:x + w] |= labels[y:y + h, x:x + w] == c
    return field, foreground


def in_front(frame: np.ndarray, pitch: np.ndarray | None = None, boxes: list[list[float]] | None = None) -> np.ndarray | None:
    """Float mask of the frame's size, 1 where a graphic on the pitch must not show: off the field, and on who stands on it.
    `boxes` (normalised) are people another rule takes care of. None when the frame has no pitch to speak of (a close-up, the stands)."""
    found = key(frame, pitch)
    if found is None:
        return None
    field, foreground = found
    for x0, y0, x1, y1 in boxes or []:
        foreground[max(0, int(y0 * WORK_HEIGHT) - BOX_MARGIN):int(y1 * WORK_HEIGHT) + BOX_MARGIN,
                   max(0, int(x0 * WORK_WIDTH) - BOX_MARGIN):int(x1 * WORK_WIDTH) + BOX_MARGIN] = False
    mask = (~field | foreground).astype(np.uint8) * 255
    h, w = frame.shape[:2]
    return cv2.GaussianBlur(cv2.resize(mask, (w, h), interpolation=cv2.INTER_LINEAR), (0, 0), 0.8).astype(np.float32) / 255.0
