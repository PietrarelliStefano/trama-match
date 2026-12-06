"""RF-DETR detector backend (vision/detect.py RfDetrDetector) and its selection (options `detector`, models.load).

No real model here: a stand-in with the same signature as rfdetr's ONNX export (input `input` 1×3×S×S, outputs
`dets` 1×Q×4 centre/size normalised and `labels` 1×Q×C logits).
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from trama_match.vision import models as vision_models
from trama_match.vision import options as vision_options
from trama_match.vision import pipeline
from trama_match.vision import synthetic as sy
from trama_match.vision.detect import KINDS, MAX_BALLS, RfDetrDetector, detect_tiles

ROOT = Path(__file__).resolve().parents[2]
LOGIT = lambda p: float(np.log(p / (1 - p)))  # noqa: E731


class FakeSession:
    """Answers with fixed queries; remembers the blob it was given."""

    def __init__(self, queries: list[tuple[list[float], dict[int, float]]], classes: int = 5, size: int = 560,
                 order: tuple[str, str] = ("dets", "labels")):
        self.size, self.order = size, order
        self.boxes = np.zeros((1, max(1, len(queries)), 4), np.float32)
        self.logits = np.full((1, max(1, len(queries)), classes), -10.0, np.float32)
        for q, (box, probs) in enumerate(queries):
            self.boxes[0, q] = box
            for c, p in probs.items():
                self.logits[0, q, c] = LOGIT(p)
        self.blobs: list[np.ndarray] = []

    def get_inputs(self):
        return [SimpleNamespace(name="input", shape=[1, 3, self.size, self.size])]

    def get_outputs(self):
        return [SimpleNamespace(name=n) for n in self.order]

    def run(self, _names, feed):
        self.blobs.append(feed["input"])
        out = {"dets": self.boxes, "labels": self.logits}
        return [out[n] for n in self.order]


# rfdetr 1.12 on a Roboflow COCO export: the parent category is dropped, the four classes take outputs 0-3 in id
# order (alphabetical) and the last output slot is unused. A name we do not know (slot 4 here) is ignored.
NAMES = {0: "ball", 1: "goalkeeper", 2: "player", 3: "referee", 4: "players-dataset"}


def detector(queries, **kw) -> RfDetrDetector:
    order = kw.pop("order", ("dets", "labels"))
    return RfDetrDetector(None, NAMES, 560, session_=FakeSession(queries, order=order), **kw)


def test_boxes_come_back_in_frame_pixels_with_our_kinds():
    det = detector([([0.5, 0.5, 0.1, 0.2], {2: 0.9}), ([0.25, 0.75, 0.01, 0.02], {0: 0.4}), ([0.8, 0.2, 0.05, 0.1], {3: 0.7})])
    out = det(np.zeros((720, 1280, 3), np.uint8))
    assert len(out) == 3
    player = out.of("player")
    assert np.allclose(player.boxes[0], [576, 288, 704, 432], atol=0.01)
    assert np.isclose(player.scores[0], 0.9, atol=1e-4)
    assert np.allclose(out.of("ball").boxes[0], [313.6, 532.8, 326.4, 547.2], atol=0.01)
    assert len(out.of("referee")) == 1 and len(out.of("goalkeeper")) == 0


def test_input_is_a_square_resize_with_imagenet_normalisation():
    det = detector([])
    frame = np.zeros((720, 1280, 3), np.uint8)
    frame[:, :, 2] = 255           # red in BGR
    det(frame)
    blob = det.session.blobs[0]
    assert blob.shape == (1, 3, 560, 560) and blob.dtype == np.float32
    assert np.allclose(blob[0, 0], (1 - 0.485) / 0.229, atol=1e-4)    # R channel first
    assert np.allclose(blob[0, 1], (0 - 0.456) / 0.224, atol=1e-4)


def test_thresholds_unknown_classes_and_the_superclass_are_dropped():
    det = detector([([0.5, 0.5, 0.1, 0.2], {2: 0.25}),       # player under conf 0.3
                    ([0.3, 0.5, 0.01, 0.02], {0: 0.2}),       # ball above ball_conf 0.15
                    ([0.6, 0.5, 0.1, 0.2], {4: 0.99})])       # superclass: not one of ours
    out = det(np.zeros((720, 1280, 3), np.uint8))
    assert out.kinds.tolist() == [KINDS.index("ball")]
    det.low_conf = 0.2                                        # option detect_low_conf: weak people come back too
    assert len(det(np.zeros((720, 1280, 3), np.uint8)).of("player")) == 1


def test_one_box_per_person_and_at_most_five_balls():
    queries = [([0.5, 0.5, 0.1, 0.2], {2: 0.9, 1: 0.6}),      # same query scoring player and goalkeeper
               ([0.501, 0.5, 0.1, 0.2], {2: 0.8})]            # duplicate box
    queries += [([0.1 + 0.05 * k, 0.9, 0.01, 0.02], {0: 0.5 + 0.01 * k}) for k in range(8)]
    out = detector(queries)(np.zeros((720, 1280, 3), np.uint8))
    assert len(out.of("player")) == 1 and len(out.of("goalkeeper")) == 0
    assert len(out.of("ball")) == MAX_BALLS


def test_outputs_in_the_other_order_and_letterbox():
    det = detector([([0.5, 0.5, 0.1, 0.1], {2: 0.9})], order=("labels", "dets"), resize="letterbox")
    out = det(np.zeros((720, 1280, 3), np.uint8))
    # 1280×720 into 560: scale 0.4375, 122.5 px of padding above; the centre of the input is the centre of the frame.
    assert np.allclose(out.boxes[0], [640 - 64, 360 - 64, 640 + 64, 360 + 64], atol=1.5)


def test_tiles_work_with_the_rfdetr_backend():
    det = detector([([0.5, 0.5, 0.1, 0.2], {2: 0.9})])
    out = detect_tiles(det, np.zeros((720, 1280, 3), np.uint8))
    assert len(out) >= 1 and (out.boxes[:, 2] <= 1280).all()


def test_a_coco_model_maps_person_and_sports_ball_only():
    det = RfDetrDetector(None, {1: "person", 37: "sports ball", 3: "car"}, 560, session_=FakeSession([], classes=91))
    assert det.class_map == {1: KINDS.index("player"), 37: KINDS.index("ball")}


# ---------------------------------------------------------------- selection

def test_the_detector_option_is_off_by_default_and_checked():
    assert vision_options.DEFAULTS["detector"] == "yolo"
    assert vision_options.resolve({"detector": "rfdetr"})[0]["detector"] == "rfdetr"
    assert vision_options.resolve({"detector": "detr"})[1] == ["detector"]
    assert vision_options.changed(vision_options.resolve({"detector": "rfdetr"})[0]) == {"detector": "rfdetr"}


def test_default_pipeline_output_does_not_mention_the_detector(monkeypatch):
    def once(options):
        detector, pitch = sy.FakeDetector(miss=0.05, ball_seen=0.6), sy.FakePitch()
        monkeypatch.setattr(pipeline, "read_frames", sy.reader(sy.Scene(), detector, pitch, 3.0))
        return pipeline.analyze(Path("sintetico"), pipeline.Models(detector, pitch), fps=5.0, duration=3.0, options=options)

    doc = once(None)
    assert doc["options"] == {}
    again = once(vision_options.load(None))     # the installation's defaults, with the new `detector` option
    assert again["options"] == {}
    assert json.dumps(again["samples"]) == json.dumps(doc["samples"])


def test_models_load_picks_the_backend_and_never_falls_back(tmp_path, monkeypatch):
    folder = tmp_path / "models"
    folder.mkdir()
    for name in ("detector.onnx", "pitch.onnx", "detector_rfdetr.onnx"):
        (folder / name).write_bytes(b"x")
    info = {"detector": {"file": "detector.onnx", "imgsz": 640, "names": {"0": "player"}},
            "pitch": {"file": "pitch.onnx", "imgsz": 640, "names": {}}}
    (folder / "models.json").write_text(json.dumps(info))
    opened: list[str] = []
    monkeypatch.setattr("trama_match.vision.detect.session", lambda p: opened.append(Path(p).name) or FakeSession([]))
    monkeypatch.setattr(vision_models, "PitchModel", lambda path, size: ("pitch", size))
    assert type(vision_models.load(tmp_path).detector).__name__ == "Detector"
    with pytest.raises(FileNotFoundError, match="RF-DETR non installato"):
        vision_models.load(tmp_path, "rfdetr")
    info[vision_models.RFDETR_KEY] = {"file": "detector_rfdetr.onnx", "backend": "rfdetr", "imgsz": 704,
                                      "names": {"1": "ball", "3": "player"}, "conf": 0.4}
    (folder / "models.json").write_text(json.dumps(info))
    models = vision_models.load(tmp_path, "rfdetr")
    assert isinstance(models.detector, RfDetrDetector) and models.detector.size == 704 and models.detector.conf == 0.4
    assert opened[-1] == "detector_rfdetr.onnx"
    assert vision_models.describe(tmp_path)["rfdetr"] is True


def test_the_job_runner_reloads_when_the_detector_option_changes():
    import inspect

    from trama_match import jobs

    source = inspect.getsource(jobs.JobRunner._run_analysis)
    assert 'opts["detector"]' in source and "options=opts" in source


# ---------------------------------------------------------------- scripts

def run(script: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(ROOT / "scripts" / script), *args], capture_output=True, text=True, timeout=300)


def test_roboflow_scripts_explain_themselves_without_optional_packages():
    for name in ("roboflow/prepare_dataset.py", "roboflow/train_rfdetr.py", "roboflow/install_model.py", "eval/compare_detectors.py"):
        out = run(name, "--help")
        assert out.returncode == 0, (name, out.stderr)
        assert "uso" in out.stdout.lower() or "usage" in out.stdout.lower()


def load_script(folder: str, name: str):
    import importlib.util

    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / folder / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_matches_are_never_split_between_train_and_validation():
    prep = load_script("roboflow", "prepare_dataset")
    names = [f"gara{k}" for k in range(7)]
    splits = prep.assign_splits(names, [], [])
    assert set(splits) == set(names) and set(splits.values()) == {"train", "valid", "test"}
    assert splits == prep.assign_splits(list(reversed(names)), [], [])          # stable
    assert prep.assign_splits(["a", "b"], ["b"], []) == {"b": "valid", "a": "train"}
    assert set(prep.assign_splits(["a", "b"], [], []).values()) == {"train"}     # too few matches: all in train


def test_training_frames_are_spread_and_skip_replays_and_close_ups():
    prep = load_script("roboflow", "prepare_dataset")
    samples = [{"t": k * 0.2, "shot": "replay" if 1000 <= k < 1500 else ("primo_piano" if k % 7 == 0 else "campo_largo"),
                "objs": [[1, 0, 0, 0.1, 0.1, 0.12, 0.2, None]] * 20, "ball": [0.5, 0.5] if k % 3 else None} for k in range(5000)]
    picks = prep.choose_samples({"samples": samples}, 100, 1)
    times = [samples[i]["t"] for i, _ in picks]
    assert 90 <= len(picks) <= 100
    assert all(samples[i]["shot"] == "campo_largo" for i, _ in picks)
    assert min(b - a for a, b in zip(times, times[1:])) >= prep.MIN_GAP_S
    assert times[0] < 60 and times[-1] > 900                                    # the whole match


def test_shot_frames_cover_every_shot_and_skip_replays():
    prep = load_script("roboflow", "prepare_dataset")
    samples = [{"t": k * 0.2, "shot": "replay" if 500 <= k < 520 else "campo_largo", "objs": [], "ball": None} for k in range(2000)]
    doc = {"samples": samples}
    picks = prep.choose_shot_samples(doc, [20.0, 101.0, 300.0], 1000, 0.4)
    times = [samples[i]["t"] for i, _ in picks]
    assert {why for _, why in picks} == {"tiro"}
    # 13 frames from 2 s before to 3 s after each shot, but none in the replay (100–104 s).
    assert sum(18 <= t <= 23 for t in times) == 13 and sum(298 <= t <= 303 for t in times) == 13
    assert 0 < sum(99 <= t <= 104 for t in times) < 13 and not any(100 <= t < 104 for t in times)
    # With a cap every shot keeps some frames, not the first ones whole.
    capped = [samples[i]["t"] for i, _ in prep.choose_shot_samples(doc, [20.0, 101.0, 300.0], 9, 0.4)]
    assert len(capped) == 9 and all(any(abs(t - s) <= 3 for t in capped) for s in (20.0, 101.0, 300.0))
    assert prep.choose_shot_samples(doc, [], 50, 0.4) == []


def test_golden_set_becomes_a_test_only_coco_with_the_four_classes(tmp_path):
    import cv2

    prep = load_script("roboflow", "prepare_dataset")
    src = tmp_path / "set_oro"
    (src / "fotogrammi").mkdir(parents=True)
    cv2.imwrite(str(src / "fotogrammi" / "0001_00010.0.png"), np.zeros((720, 1280, 3), np.uint8))
    frame = {"file": "fotogrammi/0001_00010.0.png", "t": 10.0, "why": "caso", "shot": "campo_largo", "ball": [100.0, 200.0],
             "objs": [{"box": [10, 10, 30, 60], "kind": "giocatore", "category": "giocatore_0"},
                      {"box": [50, 10, 70, 60], "kind": "portiere", "category": "portiere_1"},
                      {"box": [90, 10, 110, 60], "kind": "arbitro", "category": "arbitro"}]}
    (src / "set_oro.json").write_text(json.dumps({"video": "v.mp4", "size": [1280, 720], "frames": [frame]}))
    assert prep.main(["oro", str(src), "--uscita", str(tmp_path / "out")]) == 0
    coco = json.loads((tmp_path / "out" / "test" / "_annotations.coco.json").read_text())
    assert [c["name"] for c in coco["categories"]] == ["ball", "goalkeeper", "player", "referee"]
    names = {c["id"]: c["name"] for c in coco["categories"]}
    assert sorted(names[a["category_id"]] for a in coco["annotations"]) == ["ball", "goalkeeper", "player", "referee"]
    assert not (tmp_path / "out" / "train").exists()
    manifest = json.loads((tmp_path / "out" / "manifest.json").read_text())
    assert manifest["set_oro"] is True and manifest["conteggi"]["test"] == 1
    # The same frames, labelled in Roboflow (renamed, resized, English classes), are read by golden_score.
    golden_score = load_script("eval", "golden_score")
    coco["images"][0].update(file_name="0001_00010-0_png.rf.0a1b2c.jpg", width=640, height=360)
    for a in coco["annotations"]:
        a["bbox"] = [v / 2 for v in a["bbox"]]
    truth = golden_score.from_coco(coco, None)
    assert list(truth) == ["0001"] and len(truth["0001"]["objs"]) == 3
    assert truth["0001"]["ball"] == pytest.approx([100.0, 200.0])
    model = {"frames": [{**frame, "objs": [{"box": o["box"], "category": o["category"]} for o in frame["objs"]]}]}
    result = golden_score.score(model, truth)
    assert result["classi"]["persone"]["richiamo"] == 1.0 and result["classi"]["pallone"]["richiamo"] == 1.0
