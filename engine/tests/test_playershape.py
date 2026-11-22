"""Player shapes: decoding the model's output, keeping what it finds and falling back where it finds nobody."""

from __future__ import annotations

import numpy as np
import pytest

from trama_match.vision import frontmask, playermask, playershape
from trama_match.vision.playershape import Found, ShapeModel


def _session(boxes: list[tuple[float, float, float, float, float]], classes: int = 2, size: int = 320):
    """A model's output: rows of cx, cy, w, h, class scores, mask coefficients; one prototype, on everywhere."""
    rows = [[cx, cy, w, h, score, 0.0, 10.0] for cx, cy, w, h, score in boxes]
    preds = np.array(rows, np.float32).T[None] if rows else np.zeros((1, 4 + classes + 1, 0), np.float32)
    protos = np.ones((1, 1, size // 4, size // 4), np.float32)

    class Input:
        name = "x"

    class Session:
        def get_inputs(self):
            return [Input()]

        def run(self, _names, _feed):
            return [preds, protos]

    return Session()


def _model(monkeypatch, boxes) -> ShapeModel:
    monkeypatch.setattr(playershape, "session", lambda _path: _session(boxes))
    return ShapeModel(None, {0: "person", 1: "car"}, 320)


def test_a_person_fills_only_their_box_in_the_crop(monkeypatch):
    found = _model(monkeypatch, [(160, 160, 80, 160, 0.9)]).crop(np.zeros((100, 100, 3), np.uint8))
    assert found.people == 1
    assert found.mask[50, 50] and not found.mask[50, 5] and not found.mask[5, 50]


def test_low_scores_are_nobody(monkeypatch):
    found = _model(monkeypatch, [(160, 160, 80, 160, 0.1)]).crop(np.zeros((100, 100, 3), np.uint8))
    assert found.people == 0 and not found.mask.any()


def test_a_wide_crop_maps_back_through_the_letterbox(monkeypatch):
    # 200×100 fits in 320×160, 80 px below the top; a person in the input's centre is in the crop's centre.
    found = _model(monkeypatch, [(160, 160, 40, 40, 0.9)]).crop(np.zeros((100, 200, 3), np.uint8))
    assert found.mask[50, 100] and not found.mask[5, 100] and not found.mask[50, 10]


def test_shape_is_trimmed_of_the_grass_around_the_body():
    crop = np.full((60, 60, 3), (50, 120, 60), np.uint8)
    crop[20:40, 25:35] = (0, 230, 240)
    shape = np.zeros((60, 60), bool)
    shape[15:45, 20:40] = True
    kept = playershape.trimmed(shape, crop)
    assert kept[30, 30] and not kept[17, 30] and not kept[30, 22]


def test_crop_stays_in_the_frame_and_has_a_minimum_size():
    x0, y0, x1, y1 = playershape.crop_of([0, 0, 10, 10], 1920, 1080)
    assert (x0, y0) == (0, 0) and x1 >= 20
    a = playershape.crop_of([500, 500, 510, 510], 1920, 1080)
    assert a[2] - a[0] >= 64


def test_no_model_installed_is_not_an_error(tmp_path):
    assert playershape.load(tmp_path) is None


def _pitch() -> np.ndarray:
    frame = np.full((540, 960, 3), (55, 120, 62), np.uint8)
    frame[:120] = (45, 40, 60)
    frame[250:320, 300:330] = (0, 230, 240)   # someone the analysis does not know
    return frame


class _Everywhere:
    """Finds a person who fills the whole crop."""

    def crop(self, crop):
        return Found(np.ones(crop.shape[:2], bool), 1)


class _Nobody:
    def crop(self, crop):
        return Found(np.zeros(crop.shape[:2], bool), 0)


def test_front_mask_without_analysis_or_model_is_the_key():
    mask = frontmask.front_mask(_pitch(), [], (0, 0, 960, 540))
    assert mask[50, 500] > 0.9 and mask[285, 315] > 0.9 and mask[400, 700] < 0.1


def test_front_mask_runs_the_model_on_what_the_key_found():
    mask = frontmask.front_mask(_pitch(), [], (0, 0, 960, 540), model=_Everywhere())
    assert mask[250, 290] > 0.9                                  # the crop around the body, though wider than it
    assert mask[400, 700] < 0.1


def test_front_mask_falls_back_on_colour_where_the_model_finds_nobody():
    frame = _pitch()
    frame[400:470, 600:630] = (0, 230, 240)
    box = [600 / 960, 400 / 540, 630 / 960, 470 / 540]
    mask = frontmask.front_mask(frame, [box], (0, 0, 960, 540), model=_Nobody())
    assert mask[435, 615] > 0.9
    # A green shirt the key cannot see: the shape is what keeps it in front.
    frame = _pitch()
    frame[400:470, 600:630] = (55, 120, 62)
    assert frontmask.front_mask(frame, [box], (0, 0, 960, 540), model=_Nobody())[435, 615] < 0.1
    assert frontmask.front_mask(frame, [box], (0, 0, 960, 540), model=_Everywhere())[435, 615] > 0.9


def test_only_what_touches_the_graphic_is_worked_on():
    calls = []

    class Counting(_Nobody):
        def crop(self, crop):
            calls.append(crop.shape)
            return super().crop(crop)

    frame = _pitch()
    box = [600 / 960, 400 / 540, 630 / 960, 470 / 540]
    frontmask.front_mask(frame, [box], (0, 0, 960, 540), region=(0, 130, 100, 200), model=Counting())
    assert calls == []


def test_inside_the_boxes_of_the_analysis_the_key_says_nothing(monkeypatch):
    """A shadow or a line near a player is not brought back, with or without a shape for him."""
    frame = np.full((1080, 1920, 3), (50, 120, 70), np.uint8)
    frame[500:590, 600:636] = (0, 236, 245)   # the player, in his box
    frame[500:590, 1200:1236] = (0, 236, 245) # someone the analysis has missed, far from any box
    box = [[590 / 1920, 490 / 1080, 646 / 1920, 600 / 1080]]
    monkeypatch.setattr(frontmask.playermask, "player_mask", lambda *_a, **_k: np.zeros((1080, 1920), np.float32))
    mask = frontmask.front_mask(frame, box, (0, 0, 1920, 1080))
    assert mask[545, 618] < 0.1   # the key leaves him to the other rules
    assert mask[545, 1218] > 0.9  # the one the analysis has missed stays in front


def test_a_neighbour_in_the_crop_does_not_count_as_finding_the_person():
    class Neighbour:
        def crop(self, crop):
            mask = np.zeros(crop.shape[:2], bool)
            mask[:6, :6] = True                                    # someone in the corner of the crop
            return Found(mask, 1)

    frame = np.full((400, 400, 3), (55, 120, 62), np.uint8)
    _, found = playershape.shapes(Neighbour(), frame, [[180, 150, 220, 250]])
    assert found == [False]


def test_colour_rule_holds_what_was_player_and_drops_specks():
    from trama_match.vision import playermask

    frame = np.full((200, 200, 3), (60, 120, 50), np.uint8)
    frame[80:120, 90:110] = (60, 120, 90)                    # 40 from the grass: under the threshold
    box = [[60 / 200, 50 / 200, 140 / 200, 150 / 200]]
    fit = (0, 0, 200, 200)
    assert playermask.player_mask(frame, box, fit)[100, 100] < 0.5
    before = np.zeros((200, 200), np.float32)
    before[80:120, 90:110] = 1
    assert playermask.player_mask(frame, box, fit, previous=before)[100, 100] > 0.5
    # A speck next to a body goes away; the body stays.
    other = np.full((200, 200, 3), (60, 120, 50), np.uint8)
    other[80:120, 90:110] = (0, 230, 240)
    other[60, 70] = (0, 230, 240)
    mask = playermask.player_mask(other, box, fit)
    assert mask[100, 100] > 0.5 and mask[60, 70] < 0.2


def test_mask_moves_with_its_player_and_lets_go_slowly():
    fit = (0, 0, 100, 100)
    box = [0.3, 0.3, 0.5, 0.7]
    now, then = np.zeros((100, 100), np.float32), np.zeros((100, 100), np.float32)
    now[50, 40], then[50, 45] = 1, 1
    out = playermask.steadied(now, then, {1: box}, {1: box}, fit)
    assert out[50, 40] == pytest.approx(playermask.RISE)
    assert out[50, 45] == pytest.approx(1 - playermask.FALL)
    moved = [0.2, 0.3, 0.4, 0.7]  # the player went 10 px to the left: what was at 45 is now at 35
    then2 = np.zeros((100, 100), np.float32)
    then2[50, 45], now2 = 1, np.zeros((100, 100), np.float32)
    now2[50, 35] = 1
    out = playermask.steadied(now2, then2, {1: moved}, {1: box}, fit)
    assert out[50, 35] == 1
    assert out[50, 45] == 0
    # Someone not there before, or who jumped too far to be the same, is left alone.
    assert playermask.steadied(now, then, {2: box}, {1: box}, fit)[50, 45] == 0
    assert playermask.steadied(now, then, {1: [0.7, 0.3, 0.9, 0.7]}, {1: box}, fit)[50, 45] == 0
