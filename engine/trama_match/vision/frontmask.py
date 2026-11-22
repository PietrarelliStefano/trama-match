"""Where a graphic lying on the pitch must not show: everything the three ways of seeing the picture agree on.

Off the field and on who stands on it unseen by the analysis (`pitchkey`, needs nothing); on the
people the analysis or the key have found, by their shape (`playershape`, when installed) or else by
the colour rule inside their box (`playermask`). Inside the analysis's boxes the key says nothing:
it would bring back the lines and shadows the other two leave out.
"""

from __future__ import annotations

from typing import Callable

import cv2
import numpy as np

from . import pitchkey, playermask
from .playershape import ShapeModel, shapes

# What the key found is worth a run of the model only without an analysis, and only if it looks like a person.
MIN_BODY = 10    # height in px of the key's working frame
MIN_TALL = 0.8   # height over width
MAX_BODIES = 30  # the tallest ones: the model costs about 13 ms for each
# The colour rule's mask of the frame before is held only if that frame is this close (playerMask.ts KEEP_GAP_S).
KEEP_GAP_S = 0.2


def _overlaps(a: list[float], b: list[float]) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _bodies(foreground: np.ndarray, sx: float, sy: float) -> list[list[float]]:
    """Boxes (px of the video) of what the key found standing on the field."""
    count, _, stats, _ = cv2.connectedComponentsWithStats(foreground.astype(np.uint8), connectivity=8)
    tall = sorted((s for s in stats[1:count] if s[3] >= MIN_BODY and s[3] >= MIN_TALL * s[2]), key=lambda s: -s[3])[:MAX_BODIES]
    return [[float(x * sx), float(y * sy), float((x + w) * sx), float((y + h) * sy)] for x, y, w, h, _ in tall]


def front_mask(frame: np.ndarray, boxes: list[list[float]], fit: tuple[float, float, float, float],
               region: tuple[int, int, int, int] | None = None, pitch: np.ndarray | None = None,
               model: ShapeModel | None = None, previous: np.ndarray | None = None,
               steady: Callable[[np.ndarray], np.ndarray] | None = None,
               with_colour: bool = False) -> np.ndarray | tuple[np.ndarray, np.ndarray]:
    """Float mask of the frame, 1 where the graphic must not show. `boxes` normalised on the video,
    `fit` = where the video is in the frame, `region` limits the work, `pitch` = pitch metres → frame 0..1.
    As in the preview (`playerMask.ts`), only the colour rule looks at the frame before: `previous` is the
    colour rule's mask of that frame (the one `with_colour` returns), so that what was on a player does not
    blink, and `steady` (e.g. `playermask.steadied`) is applied to the colour rule's mask alone, before the
    shapes and the key are added. `with_colour` returns (mask, colour rule's mask)."""
    h, w = frame.shape[:2]
    fx, fy, fw, fh = (int(round(v)) for v in fit)
    video = frame[fy:fy + fh, fx:fx + fw]
    vh, vw = video.shape[:2]
    rx0, ry0, rx1, ry1 = region or (0, 0, w, h)
    seen = [rx0 - fx, ry0 - fy, rx1 - fx, ry1 - fy]
    # The calibration is in frame coordinates: it only serves the key when the video fills the frame.
    keyed = pitchkey.key(video, pitch if (vw, vh) == (w, h) else None)
    people = [[b[0] * vw, b[1] * vh, b[2] * vw, b[3] * vh] for b in boxes]
    wanted = [p for p in people if _overlaps(p, seen)]
    missed = [boxes[i] for i, p in enumerate(people) if _overlaps(p, seen)]
    foreground = None
    extra: list[list[float]] = []
    if keyed is not None:
        foreground = cv2.resize(keyed[1].astype(np.uint8), (vw, vh), interpolation=cv2.INTER_NEAREST).astype(bool)
        pad = pitchkey.BOX_MARGIN * vw / pitchkey.WORK_WIDTH
        for p in people:
            foreground[max(0, int(p[1] - pad)):int(p[3] + pad) + 1, max(0, int(p[0] - pad)):int(p[2] + pad) + 1] = False
        if model is not None and not boxes:
            sx, sy = vw / pitchkey.WORK_WIDTH, vh / pitchkey.WORK_HEIGHT
            extra = [b for b in _bodies(keyed[1], sx, sy) if _overlaps(b, seen)]
    shape = np.zeros((vh, vw), bool)
    if model is not None and wanted + extra:
        shape, found = shapes(model, video, wanted + extra)
        missed = [box for box, ok in zip(missed, found) if not ok]
        if foreground is not None:
            # Where the model has found someone its outline holds, not the key's.
            for box, ok in zip(wanted + extra, found):
                if ok:
                    foreground[max(0, int(box[1])):int(box[3]) + 1, max(0, int(box[0])):int(box[2]) + 1] = False
    mask = playermask.player_mask(frame, missed, fit, region, pitch, previous) if missed else np.zeros((h, w), np.float32)
    if steady is not None:
        mask = steady(mask)
    colour = mask.copy() if with_colour else None
    inside = shape.copy()
    if keyed is not None:
        field = cv2.resize(keyed[0].astype(np.uint8), (vw, vh), interpolation=cv2.INTER_NEAREST).astype(bool)
        inside |= ~field | foreground
    soft = cv2.GaussianBlur(inside.astype(np.uint8) * 255, (0, 0), 0.8).astype(np.float32) / 255.0
    mask[fy:fy + vh, fx:fx + vw] = np.maximum(mask[fy:fy + vh, fx:fx + vw], soft)
    return (mask, colour) if with_colour else mask
