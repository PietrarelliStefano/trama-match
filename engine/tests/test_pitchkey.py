"""The pitch's chroma key on a drawn frame: stands above, mown stripes, players of various colours, white lines."""

from __future__ import annotations

import cv2
import numpy as np

from trama_match.vision import pitchkey


def _frame(shirt=(0, 236, 245)) -> np.ndarray:
    frame = np.zeros((1080, 1920, 3), np.uint8)
    frame[:300] = (45, 40, 60)                                    # the stands
    for x in range(0, 1920, 240):                                 # mown stripes
        frame[300:, x:x + 120] = (60, 130, 70)
        frame[300:, x + 120:x + 240] = (50, 110, 58)
    cv2.line(frame, (0, 800), (1919, 800), (235, 240, 240), 4)    # a pitch line
    cv2.circle(frame, (1400, 650), 150, (235, 240, 240), 4)
    cv2.rectangle(frame, (600, 500), (636, 590), shirt, -1)       # a player
    return frame


def _at(mask: np.ndarray, x: int, y: int) -> bool:
    return bool(mask[y // 2, x // 2])


def test_field_and_what_stands_on_it():
    field, fg = pitchkey.key(_frame())
    assert field.shape == (540, 960)
    assert not _at(field, 900, 100) and _at(field, 900, 700)      # stands out, pitch in
    assert _at(fg, 618, 545)                                      # the yellow shirt, though close to green in hue
    assert not _at(fg, 300, 800) and not _at(fg, 1400, 500)       # lines are not players
    assert not _at(fg, 130, 500) and not _at(fg, 300, 500)        # neither shade of the stripes


def test_dark_green_shirt_stands_out_from_the_grass_around_it():
    _, fg = pitchkey.key(_frame(shirt=(20, 55, 15)))
    assert _at(fg, 618, 545)


def test_no_pitch_no_key():
    crowd = np.random.default_rng(1).integers(0, 80, (1080, 1920, 3), np.uint8)
    assert pitchkey.key(crowd) is None
    assert pitchkey.in_front(crowd) is None


def test_in_front_covers_stands_and_player_at_frame_size():
    mask = pitchkey.in_front(_frame())
    assert mask.shape == (1080, 1920)
    assert mask[100, 900] > 0.9 and mask[545, 618] > 0.9 and mask[700, 1000] < 0.1


def test_a_coloured_picture_is_not_a_pitch():
    picture = np.zeros((1080, 1920, 3), np.uint8)
    hsv = np.zeros((1080, 1920, 3), np.uint8)
    hsv[..., 0] = (np.linspace(25, 95, 1920)).astype(np.uint8)    # greens and yellows spread over a wide band
    hsv[..., 1:] = 200
    picture = cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)
    assert pitchkey.key(picture) is None


def test_only_what_is_shaped_like_a_person_counts():
    frame = _frame()
    cv2.rectangle(frame, (1000, 600), (1120, 624), (20, 30, 20), -1)   # a shadow lying down, wider than tall
    cv2.rectangle(frame, (1200, 500), (1203, 700), (20, 30, 20), -1)   # a thin strip
    cv2.rectangle(frame, (1500, 900), (1507, 907), (20, 30, 20), -1)   # a speck
    _, fg = pitchkey.key(frame)
    assert _at(fg, 618, 545)
    assert not _at(fg, 1060, 612) and not _at(fg, 1202, 600) and not _at(fg, 1503, 903)


def test_with_the_calibration_the_field_is_the_real_outline():
    # Metres → frame: the whole pitch in the middle of the frame.
    pitch = np.array([[0.5 / 105, 0, 0.25], [0, 0.5 / 68, 0.25], [0, 0, 1]], dtype=np.float64)
    field = pitchkey.field_from_pitch(pitch)
    assert field[270, 480] and not field[5, 5]
    assert field[270, 240 - 2] and not field[270, 240 - 12]            # the margin past the line
    found, _ = pitchkey.key(_frame(), pitch)
    assert not found[300, 5]                                           # grass, but off the pitch


def test_behind_the_camera_the_outline_loses_only_that_piece():
    pitch = np.array([[0.01, 0, 0], [0, 0.02, 0], [0, 0, 1]], dtype=np.float64)
    pitch[2] = [0.02, 0, -0.5]                                         # x < 25 m is behind the camera
    assert isinstance(pitchkey.field_from_pitch(pitch), np.ndarray)


def test_inside_the_boxes_of_the_analysis_the_key_says_nothing():
    box = [[600 / 1920, 500 / 1080, 636 / 1920, 590 / 1080]]
    assert pitchkey.in_front(_frame(), None, box)[545, 618] < 0.1
    other = [[1000 / 1920, 500 / 1080, 1036 / 1920, 590 / 1080]]
    assert pitchkey.in_front(_frame(), None, other)[545, 618] > 0.9


def test_a_board_is_not_field_even_when_the_calibration_puts_it_inside():
    """The outline can be metres off on one side: a purple board reached from outside stays uncovered, a player in the middle counts as field."""
    frame = np.full((1080, 1920, 3), (50, 120, 70), np.uint8)
    frame[:300] = (130, 30, 110)     # outside the outline
    frame[300:420] = (130, 30, 110)  # the same board, well inside it
    frame[700:790, 900:936] = (0, 236, 245)
    frame[900:980, 200:900] = (240, 240, 240)  # a board with grass all around it, as the calibration is off here
    outline = np.array([[1 / 105, 0, 0], [0, (1 - 300 / 1080) / 68, 300 / 1080], [0, 0, 1]])
    found = pitchkey.key(frame, outline)
    assert found is not None
    field, foreground = found
    assert not field[180, 480]    # the board
    assert not field[470, 275]    # the one with grass all around
    assert field[300, 480]        # the pitch
    assert field[372, 459]        # the player is on the field
    assert foreground[372, 459]   # and stays in front


def test_a_wide_line_near_the_camera_is_not_a_player():
    frame = _frame()
    cv2.line(frame, (0, 950), (1919, 1000), (225, 235, 230), 16)  # wide enough to survive the thin-line rule
    _, fg = pitchkey.key(frame)
    assert not _at(fg, 900, 975)
    assert _at(fg, 618, 545)


def test_a_white_shirt_is_not_a_line():
    _, fg = pitchkey.key(_frame(shirt=(235, 240, 240)))
    assert _at(fg, 618, 545)
