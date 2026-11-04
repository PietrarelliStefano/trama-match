"""Where the players are, pixel by pixel, so that graphics can lie on the pitch under them.

The analysis says roughly where each person is; inside that box, a pixel belongs to the
player if it differs from the local pitch colour (the median of the box's border). A fixed
"green" rule does not work: on real footage yellow shirts read as green and dark green
shirts as grass, while mown stripes and shadows change the pitch colour across the frame.
`app/src/editor/playerMask.ts` is the same algorithm for the preview: keep them in step.
"""

from __future__ import annotations

from bisect import bisect_left

import cv2
import numpy as np

COLOR_DISTANCE = 55  # sum over the three channels, 0..255 each
PAD_X = 0.25  # the box is widened by these fractions of its size, for arms and feet
PAD_TOP = 0.1
PAD_BOTTOM = 0.06
MAX_GAP_S = 1.0  # samples further apart than this are not interpolated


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


def player_mask(frame: np.ndarray, boxes: list[list[float]], fit: tuple[float, float, float, float],
                region: tuple[int, int, int, int] | None = None) -> np.ndarray:
    """Float mask of the frame, 1 on players. `fit` = where the video is in the frame (x, y, w, h);
    `region` (x0, y0, x1, y1) limits the work to where it is needed."""
    h, w = frame.shape[:2]
    mask = np.zeros((h, w), np.uint8)
    rx0, ry0, rx1, ry1 = region or (0, 0, w, h)
    fx, fy, fw, fh = fit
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
        pitch = np.median(border, axis=0)
        player = np.abs(part - pitch).sum(axis=2) > COLOR_DISTANCE
        mask[Y0:Y1, X0:X1][player] = 255
    return cv2.GaussianBlur(mask, (0, 0), 0.8).astype(np.float32) / 255.0
