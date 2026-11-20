"""Players, goalkeepers, referees and ball with a football-trained detector (ONNX).

Two backends with the same contract (`__call__(frame) -> Detections`, boxes in frame pixels):
- `Detector`: YOLO (v8/11 or end-to-end YOLO26), the one installed by scripts/install-ai.sh;
- `RfDetrDetector`: RF-DETR (Apache-2.0) exported to ONNX by `rfdetr`, chosen with the option `detector: "rfdetr"`
  (vision/options.py) once installed with scripts/roboflow/install_model.py. Off by default.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .onnx import Letterbox, letterbox, nms, session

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


# Names a RF-DETR model may use for our kinds. "person" and "sports ball" are the COCO classes of the pretrained
# checkpoints: only for trying the backend, a COCO model knows nothing of goalkeepers and referees.
RFDETR_ALIASES = {"person": "player", "sports ball": "ball", "football": "ball", "players": "player",
                  "goalkeepers": "goalkeeper", "referees": "referee", "goalie": "goalkeeper", "keeper": "goalkeeper"}
IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], np.float32)


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -50, 50)))


class RfDetrDetector:
    """RF-DETR exported to ONNX by `rfdetr` (`model.export()`).

    Input: one RGB picture squeezed to `input_size` × `input_size` (RF-DETR trains on a square resize, not a
    letterbox), ImageNet mean and standard deviation. Outputs: `dets` (1, queries, 4) boxes as centre x, centre y,
    width, height normalised to the input, and `labels` (1, queries, classes) logits, one sigmoid per class (no
    softmax, no background column). As in rfdetr's own post-processing the best (query, class) pairs are taken
    over all classes; a DETR needs no NMS, but people get a class-agnostic one all the same (a query can score
    both "player" and "goalkeeper") and at most MAX_BALLS balls are kept, as with the YOLO detector.

    `session`: anything with `get_inputs()` and `run(None, feed)` (tests pass a stand-in); otherwise `path` is opened
    with ONNX Runtime. `resize`: "stretch" (as trained) or "letterbox" (for a model fine-tuned on padded pictures).
    """

    def __init__(self, path: Path | None, class_names: dict[int, str], input_size: int = 560,
                 conf: float = 0.3, ball_conf: float = 0.15, iou: float = 0.5, resize: str = "stretch",
                 top_k: int = 300, session_=None):
        self.session = session_ if session_ is not None else session(path)
        self.input = self.session.get_inputs()[0].name
        self.size = int(input_size)
        self.conf, self.ball_conf, self.iou = conf, ball_conf, iou
        self.low_conf: float | None = None
        self.resize = resize
        self.top_k = top_k
        self.class_map: dict[int, int] = {}
        for k, v in class_names.items():
            name = str(v).lower().strip()
            name = RFDETR_ALIASES.get(name, name)
            if name in KINDS:
                self.class_map[int(k)] = KINDS.index(name)
        self._outputs: tuple[int, int] | None = None   # (index of the boxes, index of the logits)

    def _blob(self, frame: np.ndarray) -> tuple[np.ndarray, Letterbox | None]:
        import cv2

        h, w = frame.shape[:2]
        if self.resize == "letterbox":
            blob, lb = letterbox(frame, self.size)
            picture = blob[0].transpose(1, 2, 0)          # RGB 0..1, HWC
        else:
            lb = None
            picture = cv2.resize(frame, (self.size, self.size), interpolation=cv2.INTER_LINEAR)[:, :, ::-1].astype(np.float32) / 255.0
        picture = (picture - IMAGENET_MEAN) / IMAGENET_STD
        return np.ascontiguousarray(picture.transpose(2, 0, 1)[None], dtype=np.float32), lb

    def _split(self, outs: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
        """(boxes (queries, 4), logits (queries, classes)) whatever the order of the outputs."""
        if self._outputs is None:
            names = [o.name for o in self.session.get_outputs()] if hasattr(self.session, "get_outputs") else []
            if "dets" in names and "labels" in names:
                self._outputs = (names.index("dets"), names.index("labels"))
            else:
                box = next(i for i, o in enumerate(outs) if o.shape[-1] == 4)
                self._outputs = (box, 1 - box)
        b, c = self._outputs
        return np.asarray(outs[b])[0], np.asarray(outs[c])[0]

    def __call__(self, frame: np.ndarray) -> Detections:
        h, w = frame.shape[:2]
        blob, lb = self._blob(frame)
        boxes_n, logits = self._split(self.session.run(None, {self.input: blob}))
        prob = _sigmoid(logits.astype(np.float32))
        mapped = np.full(prob.shape[1], -1, int)
        for c, kind in self.class_map.items():
            if 0 <= c < len(mapped):
                mapped[c] = kind
        prob = np.where(mapped[None] >= 0, prob, 0.0)
        floor = min(self.ball_conf, self.conf if self.low_conf is None else min(self.conf, self.low_conf))
        flat = prob.ravel()
        cand = np.flatnonzero(flat >= floor)
        if len(cand) > self.top_k:
            cand = cand[np.argsort(flat[cand])[::-1][:self.top_k]]
        queries, classes = cand // prob.shape[1], cand % prob.shape[1]
        scores, kinds = flat[cand], mapped[classes]
        ball = kinds == KINDS.index("ball")
        people_min = self.conf if self.low_conf is None else min(self.conf, self.low_conf)
        keep = scores >= np.where(ball, self.ball_conf, people_min)
        queries, scores, kinds = queries[keep], scores[keep], kinds[keep]
        cx, cy, bw, bh = boxes_n[queries].T.astype(np.float32)
        xyxy = np.stack([cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], axis=1) if len(queries) else np.zeros((0, 4), np.float32)
        if lb is None:
            xyxy = xyxy * np.array([w, h, w, h], np.float32)
        elif len(xyxy):
            xyxy = lb.to_frame((xyxy * self.size).reshape(-1, 2, 2)).reshape(-1, 4)
        if len(xyxy):
            xyxy = np.clip(xyxy, 0, [w, h, w, h]).astype(np.float32)
            people = kinds != KINDS.index("ball")
            idx_people = np.where(people)[0]
            idx_people = idx_people[nms(xyxy[idx_people], scores[idx_people], self.iou)]
            idx_ball = np.where(~people)[0]
            idx_ball = idx_ball[nms(xyxy[idx_ball], scores[idx_ball], self.iou)][:MAX_BALLS]
            sel = np.concatenate([idx_people, idx_ball]).astype(int)
            xyxy, scores, kinds = xyxy[sel], scores[sel], kinds[sel]
        return Detections(xyxy.reshape(-1, 4).astype(np.float32), scores.astype(np.float32), kinds.astype(int))
