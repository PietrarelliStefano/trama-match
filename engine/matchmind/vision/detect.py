"""Players, goalkeepers, referees and ball with a football-trained YOLO model (ONNX)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .onnx import letterbox, nms, session

KINDS = ("player", "goalkeeper", "referee", "ball")
MAX_BALLS = 5


@dataclass
class Detections:
    boxes: np.ndarray    # (n, 4) x1, y1, x2, y2 in frame pixels
    scores: np.ndarray   # (n,)
    kinds: np.ndarray    # (n,) index into KINDS

    def of(self, kind: str) -> "Detections":
        mask = self.kinds == KINDS.index(kind)
        return Detections(self.boxes[mask], self.scores[mask], self.kinds[mask])

    def __len__(self) -> int:
        return len(self.boxes)


class Detector:
    def __init__(self, path: Path, class_names: dict[int, str], input_size: int = 640,
                 conf: float = 0.3, ball_conf: float = 0.15, iou: float = 0.5):
        self.session = session(path)
        self.input = self.session.get_inputs()[0].name
        self.size = input_size
        self.conf, self.ball_conf, self.iou = conf, ball_conf, iou
        # People down to this score are returned too (None = only from `conf`): the pipeline
        # uses the weak ones only to continue a track, never to start one.
        self.low_conf: float | None = None
        # Map the model's own classes onto ours (unknown classes are dropped).
        self.class_map = {int(k): KINDS.index(v.lower()) for k, v in class_names.items() if v.lower() in KINDS}

    def __call__(self, frame: np.ndarray) -> Detections:
        blob, lb = letterbox(frame, self.size)
        out = self.session.run(None, {self.input: blob})[0][0]
        if out.shape[-1] == 6:
            # End-to-end models (YOLO26): rows of x1, y1, x2, y2, score, class, already filtered.
            boxes, scores, classes = out[:, :4], out[:, 4], out[:, 5].astype(int)
        else:
            # YOLOv8/11: (4 + classes, anchors) with centre/size boxes.
            preds = out.T
            classes = preds[:, 4:].argmax(1)
            scores = preds[np.arange(len(preds)), 4 + classes]
            cx, cy, w, h = preds[:, 0], preds[:, 1], preds[:, 2], preds[:, 3]
            boxes = np.stack([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], axis=1)
        kinds = np.array([self.class_map.get(int(c), -1) for c in classes], dtype=int)
        ball = kinds == KINDS.index("ball")
        keep = (kinds >= 0) & (scores >= np.where(ball, self.ball_conf, self.conf if self.low_conf is None else min(self.conf, self.low_conf)))
        boxes, scores, kinds = boxes[keep], scores[keep], kinds[keep]
        if out.shape[-1] != 6 and len(boxes):
            # Class-agnostic NMS for people. Several ball candidates are kept: spare
            # balls by the touchline look the same, the pipeline picks the one in play.
            people = kinds != KINDS.index("ball")
            idx_people = np.where(people)[0][nms(boxes[people], scores[people], self.iou)]
            idx_ball = np.where(~people)[0]
            idx_ball = idx_ball[nms(boxes[idx_ball], scores[idx_ball], self.iou)][:MAX_BALLS]
            sel = np.concatenate([idx_people, idx_ball])
            boxes, scores, kinds = boxes[sel], scores[sel], kinds[sel]
        corners = lb.to_frame(boxes.reshape(-1, 2, 2)).reshape(-1, 4) if len(boxes) else np.zeros((0, 4), np.float32)
        return Detections(corners, scores.astype(np.float32), kinds)


def ball_tiles(detector: "Detector", frame: np.ndarray, overlap: float = 0.1) -> Detections:
    """Ball candidates from two overlapping square tiles of a wide frame.

    The full 16:9 frame is shrunk to the network's 640 px; each tile is shrunk
    much less, so a small far ball (720p footage) keeps more pixels.
    """
    h, w = frame.shape[:2]
    side = min(h, int(w / 2 * (1 + overlap)))
    boxes, scores = [], []
    for x0 in (0, w - side):
        det = detector(np.ascontiguousarray(frame[:, x0:x0 + side])).of("ball")
        if len(det):
            boxes.append(det.boxes + [x0, 0, x0, 0])
            scores.append(det.scores)
    if not boxes:
        return Detections(np.zeros((0, 4), np.float32), np.zeros(0, np.float32), np.zeros(0, int))
    b, sc = np.vstack(boxes).astype(np.float32), np.concatenate(scores).astype(np.float32)
    keep = nms(b, sc, 0.3)[:MAX_BALLS]
    return Detections(b[keep], sc[keep], np.full(len(keep), KINDS.index("ball")))


def detect_tiles(detector: "Detector", frame: np.ndarray, out_size: tuple[int, int] | None = None,
                 overlap: float = 0.15) -> Detections:
    """Everything (players, referees, ball) from two overlapping tiles of the frame instead of the whole of it.

    Each tile is shrunk about half as much as the 16:9 frame, so far players and
    the ball keep twice the pixels; it costs two runs of the network instead of
    one. A box cut by the inner edge of its tile is dropped: the other tile sees
    that player whole (the tiles overlap by more than a player's width in a wide
    shot). `out_size`: (width, height) the boxes are scaled to, when the frame
    given is larger than the one the rest of the analysis works on.
    """
    h, w = frame.shape[:2]
    side = min(w, int(w / 2 * (1 + overlap)))
    parts: list[Detections] = []
    for x0, inner in ((0, side), (w - side, 0)):
        det = detector(np.ascontiguousarray(frame[:, x0:x0 + side]))
        if not len(det):
            continue
        # inner = the x of the tile's edge that lies inside the frame (in tile pixels)
        cut = (det.boxes[:, 2] >= side - 2) if inner else (det.boxes[:, 0] <= 2)
        keep = ~cut if side < w else np.ones(len(det), bool)
        parts.append(Detections(det.boxes[keep] + np.array([x0, 0, x0, 0], np.float32), det.scores[keep], det.kinds[keep]))
    if not parts:
        return Detections(np.zeros((0, 4), np.float32), np.zeros(0, np.float32), np.zeros(0, int))
    boxes = np.vstack([d.boxes for d in parts]).astype(np.float32)
    scores = np.concatenate([d.scores for d in parts]).astype(np.float32)
    kinds = np.concatenate([d.kinds for d in parts])
    ball = kinds == KINDS.index("ball")
    people_idx, ball_idx = np.where(~ball)[0], np.where(ball)[0]
    people_idx = people_idx[nms(boxes[people_idx], scores[people_idx], getattr(detector, "iou", 0.5))] if len(people_idx) else people_idx
    ball_idx = ball_idx[nms(boxes[ball_idx], scores[ball_idx], 0.3)][:MAX_BALLS] if len(ball_idx) else ball_idx
    sel = np.concatenate([people_idx, ball_idx]).astype(int)
    boxes, scores, kinds = boxes[sel], scores[sel], kinds[sel]
    if out_size is not None and (out_size[0] != w or out_size[1] != h):
        boxes = boxes * np.array([out_size[0] / w, out_size[1] / h, out_size[0] / w, out_size[1] / h], np.float32)
    return Detections(boxes, scores, kinds)
