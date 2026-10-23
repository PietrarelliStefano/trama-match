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
        keep = (kinds >= 0) & (scores >= np.where(ball, self.ball_conf, self.conf))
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
