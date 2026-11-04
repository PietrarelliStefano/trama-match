"""Player shapes from a segmentation model, for graphics that lie on the pitch under them.

The model runs on a crop around each person the analysis or the chroma key has found, as a
far player is too small for it in the whole frame. Everybody it finds in a crop counts: who
stands next to the player must stay in front as well. Slower than the colour rules of
`playermask.py` and `pitchkey.py`, which remain the fallback where it finds nobody or is not installed.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from .onnx import letterbox, nms, session

PAD = 0.35            # each side of the crop, as a fraction of the box's longest side
MIN_CROP = 64         # px of the frame
CONF = 0.25
IOU = 0.6
# The model's outline is coarse and takes some grass with it: on its rim, what is too close to the colour around goes.
# Inside the rim the shape holds, or a shirt the colour of the grass would be emptied.
RIM = 3               # radius, px
GRASS_DISTANCE = 40   # sum over the three channels
BODY_GAP = 2          # radius: holes of the trim this small are closed again
MIN_COVER = 0.15      # a neighbour in the crop does not count: the shape must fill this share of the person's box
PERSON = "person"


@dataclass(frozen=True)
class Found:
    """What the model made of one crop."""

    mask: np.ndarray  # bool, the crop's size
    people: int


class ShapeModel:
    def __init__(self, path: Path, names: dict[int, str], size: int = 320):
        self.session = session(path)
        self.input = self.session.get_inputs()[0].name
        self.size = size
        self.person = next(k for k, v in names.items() if v.lower() == PERSON)
        self.classes = len(names)

    def crop(self, crop: np.ndarray) -> Found:
        blob, lb = letterbox(crop, self.size)
        output = self.session.run(None, {self.input: blob})
        preds, protos = output[0][0].T, output[1][0]
        scores = preds[:, 4 + self.person]
        best = preds[:, 4:4 + self.classes].argmax(1)
        keep = (best == self.person) & (scores >= CONF)
        h, w = crop.shape[:2]
        if not keep.any():
            return Found(np.zeros((h, w), bool), 0)
        chosen = preds[keep]
        cx, cy, bw, bh = chosen[:, 0], chosen[:, 1], chosen[:, 2], chosen[:, 3]
        boxes = np.stack([cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], axis=1)
        picked = nms(boxes, scores[keep], IOU)
        coefficients = chosen[picked, 4 + self.classes:]
        heat = (coefficients @ protos.reshape(protos.shape[0], -1)).reshape(-1, *protos.shape[1:])
        scale = protos.shape[1] / self.size
        union = np.zeros(protos.shape[1:], np.float32)
        for one, (x1, y1, x2, y2) in zip(heat, boxes[picked] * scale):
            # Inside the person's own box, as the model is trained to give it.
            inside = np.zeros_like(one, bool)
            inside[max(0, int(y1)):int(np.ceil(y2)), max(0, int(x1)):int(np.ceil(x2))] = True
            union = np.maximum(union, np.where(inside, one, -20.0))
        full = cv2.resize(union, (self.size, self.size), interpolation=cv2.INTER_LINEAR)
        top, left = int(lb.pad_y), int(lb.pad_x)
        nw, nh = int(round(w * lb.scale)), int(round(h * lb.scale))
        return Found(cv2.resize(full[top:top + nh, left:left + nw], (w, h), interpolation=cv2.INTER_LINEAR) > 0, len(picked))


def crop_of(box: list[float] | tuple[float, ...], w: int, h: int) -> tuple[int, int, int, int]:
    """Crop (x0, y0, x1, y1) in pixels around a box in pixels."""
    x1, y1, x2, y2 = box
    side = max(x2 - x1, y2 - y1, MIN_CROP / (1 + 2 * PAD))
    cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
    half = side * (0.5 + PAD)
    return max(0, int(cx - half)), max(0, int(cy - half)), min(w, int(cx + half) + 1), min(h, int(cy + half) + 1)


def trimmed(shape: np.ndarray, crop: np.ndarray) -> np.ndarray:
    """The shape without the grass around the body; colour of the grass from the crop's border."""
    if not shape.any():
        return shape
    part = crop.astype(np.int16)
    around = np.median(np.concatenate([part[0], part[-1], part[:, 0], part[:, -1]]), axis=0)
    rim = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (RIM * 2 + 1, RIM * 2 + 1))
    core = cv2.erode(shape.astype(np.uint8), rim).astype(bool)
    kept = core | (shape & (np.abs(part - around).sum(axis=2) > GRASS_DISTANCE))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (BODY_GAP * 2 + 1, BODY_GAP * 2 + 1))
    return cv2.morphologyEx(kept.astype(np.uint8), cv2.MORPH_CLOSE, kernel).astype(bool) & shape


def shapes(model: ShapeModel, frame: np.ndarray, boxes: list[list[float]]) -> tuple[np.ndarray, list[bool]]:
    """(bool mask of the frame, whether a person was found for each box). Boxes in pixels of the frame."""
    h, w = frame.shape[:2]
    mask = np.zeros((h, w), bool)
    found = []
    for box in boxes:
        x0, y0, x1, y1 = crop_of(box, w, h)
        if x1 - x0 < 3 or y1 - y0 < 3:
            found.append(False)
            continue
        crop = frame[y0:y1, x0:x1]
        result = model.crop(crop)
        shape = trimmed(result.mask, crop)
        mask[y0:y1, x0:x1] |= shape
        bx0, by0, bx1, by1 = (int(v) for v in box)
        own = shape[max(0, by0 - y0):max(0, by1 - y0), max(0, bx0 - x0):max(0, bx1 - x0)]
        found.append(bool(own.size) and float(own.mean()) >= MIN_COVER)
    return mask, found


@lru_cache(maxsize=1)
def _load(file: str, names: tuple[tuple[int, str], ...], size: int) -> ShapeModel:
    return ShapeModel(Path(file), dict(names), size)


def load(home: Path) -> ShapeModel | None:
    """The installed model; None when it is not there, or cannot be read: the colour rules do the work then."""
    import json

    folder = home / "models"
    try:
        info = json.loads((folder / "models.json").read_text(encoding="utf-8"))["segment"]
        return _load(str(folder / info["file"]), tuple((int(k), v) for k, v in info["names"].items()), int(info.get("imgsz", 320)))
    except (OSError, ValueError, KeyError, StopIteration, RuntimeError):
        return None
