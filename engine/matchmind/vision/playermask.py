"""Where the players are, pixel by pixel, so that graphics can lie on the pitch under them.

The analysis says roughly where each person is; inside that box, a pixel belongs to the
player if it differs from the local pitch colour (the median of the box's border). A fixed
"green" rule does not work: on real footage yellow shirts read as green and dark green
shirts as grass, while mown stripes and shadows change the pitch colour across the frame.

A white pitch line in the box also differs from the grass, and would stay in front of the
graphic like a stick coming out of the player. Where the calibration says a line runs, white
pixels are dropped; those with the player on both sides (a white sock, say) are given back.
`app/src/editor/playerMask.ts` is the same algorithm for the preview: keep them in step.
Outside the boxes, and without an analysis, `pitchkey.py` does the work.
"""

from __future__ import annotations

from bisect import bisect_left

import cv2
import numpy as np

from .lines import MODEL

COLOR_DISTANCE = 55  # sum over the three channels, 0..255 each
# What was player in the frame before stays so down to here: a pixel near the threshold does not blink from frame to frame.
KEEP_DISTANCE = 35
MIN_SPECK = 0.08     # a piece of the box this much smaller than its largest is a speck of noise, not part of anyone
PAD_X = 0.25  # the box is widened by these fractions of its size, for arms and feet
PAD_TOP = 0.1
PAD_BOTTOM = 0.06
MAX_GAP_S = 1.0  # samples further apart than this are not interpolated
# For a 1920 px wide frame.
LINE_REACH = 11  # how far from where a line should be, as the calibration can be a few pixels off
BODY_GAP = 5  # white gaps up to twice this, with the player around them, belong to the player
MIN_PIECE = 40  # pieces left by the cut smaller than this go away
LINE_MAX_SATURATION = 110  # white or pale, seen through the grass
LINE_MIN_VALUE = 100


def _fine_model() -> np.ndarray:
    """The pitch lines every quarter of a metre: up close a metre is over 30 px, wider than the reach."""
    out = []
    for a, b in zip(MODEL[:-1], MODEL[1:]):
        out.append(a)
        if np.hypot(*(b - a)) < 1.5:  # the next point is on the same line
            out += [a + (b - a) * k / 4 for k in (1, 2, 3)]
    out.append(MODEL[-1])
    return np.array(out)


PITCH_LINES = _fine_model()


def sample_boxes(sample: dict) -> dict:
    """People of a sample, by track; external data has boxes of zero size."""
    return {o[0]: o[3:7] for o in sample.get("objs", []) if o[5] > o[3] and o[6] > o[4]}


def boxes_at(samples: list[dict], times: list[float], t: float) -> list[list[float]]:
    """Boxes at time t, moved between the two nearest samples."""
    if not samples:
        return []
    i = bisect_left(times, t)
    if i == 0:
        return list(sample_boxes(samples[0]).values())
    if i >= len(samples):
        return list(sample_boxes(samples[-1]).values())
    a, b = samples[i - 1], samples[i]
    span = b["t"] - a["t"]
    if span > MAX_GAP_S or b.get("cut"):
        return list(sample_boxes(a if t - a["t"] <= b["t"] - t else b).values())
    f = (t - a["t"]) / span if span > 0 else 0.0
    first, second = sample_boxes(a), sample_boxes(b)
    out = []
    for track, box in first.items():
        other = second.get(track)
        out.append([v + (w - v) * f for v, w in zip(box, other)] if other else box)
    out += [box for track, box in second.items() if track not in first]
    return out


def _without_lines(part: np.ndarray, player: np.ndarray, lines_near: np.ndarray, scale: float) -> np.ndarray:
    reach = max(2, round(LINE_REACH * scale))
    strip = np.zeros(player.shape, np.uint8)
    for x, y in lines_near:
        cv2.circle(strip, (int(x), int(y)), reach, 1, -1)
    hsv = cv2.cvtColor(part.astype(np.uint8), cv2.COLOR_BGR2HSV)
    white = (hsv[..., 1] < LINE_MAX_SATURATION) & (hsv[..., 2] > LINE_MIN_VALUE)
    kept = player & ~(strip.astype(bool) & white)
    gap = max(1, round(BODY_GAP * scale))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (gap * 2 + 1, gap * 2 + 1))
    closed = cv2.morphologyEx(kept.astype(np.uint8), cv2.MORPH_CLOSE, kernel).astype(bool)
    out = kept | (closed & player)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(out.astype(np.uint8))
    for c in range(1, count):
        if stats[c, cv2.CC_STAT_AREA] < MIN_PIECE * scale * scale and strip[labels == c].any():
            out[labels == c] = False
    return out


def _without_specks(player: np.ndarray) -> np.ndarray:
    """Only the sizeable pieces: isolated specks come and go at each frame around the body."""
    count, labels, stats, _ = cv2.connectedComponentsWithStats(player.astype(np.uint8), connectivity=8)
    if count <= 2:
        return player
    areas = stats[1:, cv2.CC_STAT_AREA]
    keep = np.zeros(count, bool)
    keep[1:] = areas >= max(1, MIN_SPECK * areas.max())
    return keep[labels]


def player_mask(frame: np.ndarray, boxes: list[list[float]], fit: tuple[float, float, float, float],
                region: tuple[int, int, int, int] | None = None, pitch: np.ndarray | None = None,
                previous: np.ndarray | None = None) -> np.ndarray:
    """Float mask of the frame, 1 on players. `fit` = where the video is in the frame (x, y, w, h);
    `region` (x0, y0, x1, y1) limits the work to where it is needed; `pitch` = pitch metres → frame 0..1,
    when known, to leave out the white lines; `previous` = the mask of the frame before, to hold what was player."""
    h, w = frame.shape[:2]
    mask = np.zeros((h, w), np.uint8)
    rx0, ry0, rx1, ry1 = region or (0, 0, w, h)
    fx, fy, fw, fh = fit
    scale = w / 1920
    lines = None
    if pitch is not None:
        v = (pitch @ np.c_[PITCH_LINES, np.ones(len(PITCH_LINES))].T).T
        lines = v[:, :2] / v[:, 2:] * [w, h]
    margin = LINE_REACH * scale
    for x1, y1, x2, y2 in boxes:
        bw, bh = (x2 - x1) * fw, (y2 - y1) * fh
        X0 = max(0, int(fx + x1 * fw - PAD_X * bw))
        X1 = min(w, int(fx + x2 * fw + PAD_X * bw) + 1)
        Y0 = max(0, int(fy + y1 * fh - PAD_TOP * bh))
        Y1 = min(h, int(fy + y2 * fh + PAD_BOTTOM * bh) + 1)
        if X1 - X0 < 3 or Y1 - Y0 < 3 or X0 >= rx1 or X1 <= rx0 or Y0 >= ry1 or Y1 <= ry0:
            continue
        part = frame[Y0:Y1, X0:X1].astype(np.int16)
        border = np.concatenate([part[0], part[-1], part[:, 0], part[:, -1]])
        pitch_colour = np.median(border, axis=0)
        distance = np.abs(part - pitch_colour).sum(axis=2)
        player = distance > COLOR_DISTANCE
        if previous is not None:
            player |= (previous[Y0:Y1, X0:X1] > 0.5) & (distance > KEEP_DISTANCE)
        if lines is not None:
            near = (lines[:, 0] > X0 - margin) & (lines[:, 0] < X1 + margin) & (lines[:, 1] > Y0 - margin) & (lines[:, 1] < Y1 + margin)
            if near.any():
                player = _without_lines(part, player, lines[near] - [X0, Y0], scale)
        player = _without_specks(player)
        mask[Y0:Y1, X0:X1][player] = 255
    return cv2.GaussianBlur(mask, (0, 0), 0.8).astype(np.float32) / 255.0
