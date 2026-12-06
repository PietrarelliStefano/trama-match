"""Crea i fotogrammi del test d'oro comune delle maschere (blocco CM4 di docs/PIANO_CRITICITA.md).

    engine/.venv/bin/python scripts/eval/golden_masks.py            # controlla che i file siano aggiornati
    engine/.venv/bin/python scripts/eval/golden_masks.py scrivi     # li riscrive

Anteprima (TypeScript: `editor/playerMask.ts`, `editor/pitchKey.ts`) ed export (Python: `vision/playermask.py`,
`vision/pitchkey.py`) devono dare le stesse maschere. In `tests/golden-masks/` stanno fotogrammi sintetici (prato a
strisce con ombre, linee del campo in prospettiva, giocatori con maglie gialle, verde scuro, bianche, chi è accovacciato,
tribune e cartelloni verdi) e le maschere che l'export ne ricava. `engine/tests/test_golden_masks.py` controlla che
l'export dia ancora quelle, `app/src/editor/goldenMasks.test.ts` che l'anteprima dia le stesse. Dopo una modifica voluta
all'algoritmo: cambiare entrambe le versioni, poi rifare i file con `scrivi`.

Sintetici e deterministici: nessuna immagine vera di una partita va nel repo.
"""

from __future__ import annotations

import gzip
import json
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine"))

from trama_match.vision import pitchkey, playermask  # noqa: E402

OUT = ROOT / "tests" / "golden-masks"

# Metres on the pitch → frame 0..1: a wide shot from the main stand, the far touchline a fifth of the way down.
# Rounded: OpenCV and numpy versions differ in the last bits, and the golden files must not depend on them.
PITCH = np.round(cv2.getPerspectiveTransform(
    np.float32([[28, 0], [77, 0], [84, 68], [21, 68]]),
    np.float32([[0.04, 0.22], [0.96, 0.22], [1.25, 1.12], [-0.25, 1.12]]),
).astype(np.float64), 12) + 0.0

# (x m, y m, shirt BGR, shorts BGR, socks BGR, in the analysis's boxes, pose)
PLAYERS = [
    (40.0, 20.0, (40, 220, 240), (40, 40, 40), (40, 220, 240), True, "up"),      # yellow shirt: reads as green
    (52.5, 30.0, (35, 85, 30), (230, 230, 230), (35, 85, 30), True, "up"),       # dark green shirt, on the halfway line
    (52.5, 47.0, (235, 235, 235), (30, 30, 160), (240, 240, 240), True, "up"),   # white shirt and socks, on a line
    (61.0, 12.0, (180, 60, 30), (230, 230, 230), (180, 60, 30), True, "up"),
    (45.0, 55.0, (30, 30, 200), (230, 230, 230), (30, 30, 200), True, "up"),
    (66.0, 40.0, (40, 220, 240), (40, 40, 40), (40, 220, 240), False, "up"),     # missed by the analysis
    (35.0, 35.0, (30, 30, 200), (230, 230, 230), (30, 30, 200), False, "up"),    # missed by the analysis
    (58.0, 58.0, (20, 20, 20), (20, 20, 20), (20, 20, 20), True, "crouched"),    # a referee, crouched
    (70.0, 25.0, (180, 60, 30), (230, 230, 230), (180, 60, 30), False, "crouched"),
]
BALL = (55.0, 44.0)


def _project(points: np.ndarray, w: int, h: int) -> np.ndarray:
    v = (PITCH @ np.c_[points, np.ones(len(points))].T).T
    return v[:, :2] / v[:, 2:] * [w, h]


def _grass(w: int, h: int, rng: np.random.Generator) -> np.ndarray:
    """Mown stripes 5.25 m wide, light changing across the frame, stands above the far touchline, green boards."""
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float64)
    inv = np.linalg.inv(PITCH)
    v = inv @ np.stack([(xs.ravel() + 0.5) / w, (ys.ravel() + 0.5) / h, np.ones(w * h)])
    px, py = (v[0] / v[2]).reshape(h, w), (v[1] / v[2]).reshape(h, w)
    stripe = (np.floor(px / 5.25).astype(int) % 2) * 14
    light = 1.0 - 0.18 * (xs / w) + 0.06 * np.sin(ys / h * 3.0)
    frame = np.empty((h, w, 3), np.float64)
    frame[..., 0] = (52 + stripe * 0.4) * light
    frame[..., 1] = (128 + stripe) * light
    frame[..., 2] = (62 + stripe * 0.5) * light
    # A long shadow from the stand on the left of the pitch.
    shade = (px < 34) & (py > 6)
    frame[shade] *= 0.72
    # Boards just beyond the far touchline: green, but not grass to the key once they reach outside the pitch.
    boards = (py < -1.2) & (py > -3.2)
    frame[boards] = (40, 150, 20)
    # The stands above them: grey and coloured seats.
    stands = py <= -3.2
    seats = ((np.floor(xs / 7) + np.floor(ys / 5)) % 3)[stands]
    frame[stands] = np.stack([90 + 40 * seats, 80 + 25 * seats, 95 + 30 * (2 - seats)], 1)
    noise = rng.integers(-3, 4, size=((h + 1) // 2, (w + 1) // 2, 1)).repeat(2, 0).repeat(2, 1)[:h, :w]
    return np.clip(frame + noise, 0, 255).astype(np.uint8)


def _lines(frame: np.ndarray) -> None:
    h, w = frame.shape[:2]
    thick = max(2, round(3 * w / 1280))
    model = playermask.PITCH_LINES
    for a, b in zip(model[:-1], model[1:]):
        if np.hypot(*(b - a)) < 1.5:
            p, q = _project(np.array([a, b]), w, h)
            cv2.line(frame, (int(p[0] * 16), int(p[1] * 16)), (int(q[0] * 16), int(q[1] * 16)), (228, 232, 230),
                     thick, cv2.LINE_AA, shift=4)


def _people(frame: np.ndarray, moved: tuple[float, float]) -> list[list[float]]:
    """Draws everyone; gives the analysis's boxes (normalised) of those it saw, a little loose as a detector's are."""
    h, w = frame.shape[:2]
    boxes = []
    for x, y, shirt, shorts, socks, seen, pose in PLAYERS:
        fx, fy = _project(np.array([[x + moved[0], y + moved[1]]]), w, h)[0]
        tall = h * (0.075 + 0.11 * fy / h)
        if pose == "crouched":
            tall *= 0.55
        wide = tall * (0.36 if pose == "up" else 0.75)
        skin = (120, 160, 210)
        # Shadow on the grass, to the right of the feet.
        cv2.ellipse(frame, (int(fx + wide * 0.5), int(fy)), (int(wide * 0.6), max(2, int(tall * 0.05))), 0, 0, 360,
                    (34, 82, 40), -1, cv2.LINE_AA)
        legs = (int(fx - wide * 0.22), int(fy - tall * 0.45), int(fx + wide * 0.22), int(fy))
        cv2.rectangle(frame, legs[:2], (legs[0] + int(wide * 0.16), legs[3]), socks, -1, cv2.LINE_AA)
        cv2.rectangle(frame, (legs[2] - int(wide * 0.16), legs[1]), legs[2:], socks, -1, cv2.LINE_AA)
        cv2.rectangle(frame, (legs[0], legs[1]), (legs[2], int(fy - tall * 0.3)), skin, -1, cv2.LINE_AA)
        cv2.rectangle(frame, (int(fx - wide * 0.3), int(fy - tall * 0.58)), (int(fx + wide * 0.3), int(fy - tall * 0.42)),
                      shorts, -1, cv2.LINE_AA)
        cv2.rectangle(frame, (int(fx - wide * 0.34), int(fy - tall * 0.86)), (int(fx + wide * 0.34), int(fy - tall * 0.56)),
                      shirt, -1, cv2.LINE_AA)
        cv2.line(frame, (int(fx - wide * 0.34), int(fy - tall * 0.84)), (int(fx - wide * 0.55), int(fy - tall * 0.6)),
                 shirt, max(2, int(wide * 0.12)), cv2.LINE_AA)
        cv2.line(frame, (int(fx + wide * 0.34), int(fy - tall * 0.84)), (int(fx + wide * 0.6), int(fy - tall * 0.66)),
                 skin, max(2, int(wide * 0.1)), cv2.LINE_AA)
        cv2.circle(frame, (int(fx), int(fy - tall * 0.93)), max(2, int(wide * 0.2)), skin, -1, cv2.LINE_AA)
        if seen:
            # A detector's box: around the body, not exactly on it. Kept off whole pixels, where an export and a
            # preview can round the same value to different sides.
            box = [(fx - wide * 0.52) / w, (fy - tall * 1.03) / h, (fx + wide * 0.55) / w, (fy + tall * 0.02) / h]
            boxes.append([round(v, 6) + 0.0000013 for v in box])
    bx, by = _project(np.array([BALL]), w, h)[0]
    cv2.circle(frame, (int(bx), int(by)), max(2, int(h * 0.006)), (245, 245, 245), -1, cv2.LINE_AA)
    return boxes


def _distant(frame: np.ndarray) -> None:
    """Far-away people of every size around the key's limits (area, height, width, fill), none in the analysis's boxes."""
    h, w = frame.shape[:2]
    sizes = [(3, 10), (3, 13), (4, 14), (3, 15), (2, 16), (4, 16), (5, 18), (6, 20), (9, 12), (7, 22), (4, 30), (12, 14),
             (3, 12), (2, 14), (4, 13), (5, 7), (8, 8)]
    for k, (bw, bh) in enumerate(sizes):
        fx, fy = _project(np.array([[30.0 + k * 2.7, 4.0 + (k % 3) * 1.5]]), w, h)[0]
        x, y = int(fx), int(fy)
        shirt = ((30, 30, 200), (180, 60, 30), (40, 220, 240))[k % 3]
        cv2.rectangle(frame, (x, y - bh + 1), (x + bw - 1, y), shirt, -1)
        if k % 4 == 1:
            cv2.rectangle(frame, (x, y - bh // 3), (x + bw - 1, y), (235, 235, 235), -1)   # white shorts: pale
    # Arms out: a body 3 px wide with a 2 px bar across 12 px fills about a third of its box, near the key's limit.
    for k, arm in enumerate((12, 11, 13)):
        fx, fy = _project(np.array([[40.0 + k * 9.0, 9.5]]), w, h)[0]
        x, y = int(fx), int(fy)
        cv2.rectangle(frame, (x, y - 19), (x + 2, y), (30, 30, 200), -1)
        cv2.rectangle(frame, (x - arm // 2 + 1, y - 17), (x - arm // 2 + arm, y - 16), (30, 30, 200), -1)


def _closeup(w: int, h: int) -> np.ndarray:
    """A close-up of the bench: hardly any grass, the key must not intervene."""
    ys, xs = np.mgrid[0:h, 0:w]
    frame = np.zeros((h, w, 3), np.uint8)
    frame[...] = (70, 60, 150)
    frame[(xs // 40 + ys // 30) % 2 == 0] = (160, 150, 140)
    frame[int(h * 0.8):] = (50, 130, 60)
    return frame


def _write_bits(path: Path, bits: np.ndarray) -> str:
    path.write_bytes(gzip.compress(np.ascontiguousarray(bits, np.uint8).tobytes(), mtime=0))
    return path.name


def _write_frame(path: Path, bgr: np.ndarray) -> str:
    path.write_bytes(gzip.compress(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB).tobytes(), mtime=0))
    return path.name


def build(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    cases = []
    # Player masks: 1280×720 is the preview's working size; 1920×1080 is the export's (other radii for lines and gaps).
    for w, h in ((1280, 720), (1920, 1080)):
        rng = np.random.default_rng(w)
        lines_px = np.round(_project(playermask.PITCH_LINES, w, h), 6) + 0.0
        before = _grass(w, h, rng)
        _lines(before)
        boxes_before = _people(before, (0.0, 0.0))
        after = _grass(w, h, rng)
        _lines(after)
        boxes_after = _people(after, (0.35, 0.2))
        fit = (0, 0, w, h)
        name = f"giocatori_{w}"
        previous = playermask.player_pixels(before, boxes_before, fit, pitch=PITCH) > 0
        frame_file = _write_frame(out / f"{name}.rgb.gz", after)
        lines_file = f"linee_{w}.json.gz"
        (out / lines_file).write_bytes(gzip.compress(json.dumps(lines_px.tolist()).encode(), mtime=0))
        common = {"kind": "players", "w": w, "h": h, "frame": frame_file, "boxes": boxes_after,
                  "pitch": PITCH.tolist(), "lines": lines_file}
        mask = playermask.player_pixels(after, boxes_after, fit, pitch=PITCH) > 0
        cases.append({**common, "name": name, "previous": None, "expected": {"mask": _write_bits(out / f"{name}.mask.gz", mask)}})
        # The colour rule: what was player in the frame before stays down to KEEP_DISTANCE.
        prev_file = _write_bits(out / f"{name}_prima.prev.gz", previous)
        kept = playermask.player_pixels(after, boxes_after, fit, pitch=PITCH, previous=previous.astype(np.float32)) > 0
        cases.append({**common, "name": f"{name}_con_prima", "previous": prev_file,
                      "expected": {"mask": _write_bits(out / f"{name}_con_prima.mask.gz", kept)}})
        # Without the calibration: the white lines are not left out.
        bare = playermask.player_pixels(after, boxes_after, fit) > 0
        cases.append({**common, "name": f"{name}_senza_campo", "pitch": None, "lines": None, "previous": None,
                      "expected": {"mask": _write_bits(out / f"{name}_senza_campo.mask.gz", bare)}})
    # Chroma key of the pitch, on the key's working size.
    w, h = pitchkey.WORK_WIDTH, pitchkey.WORK_HEIGHT
    frame = _grass(w, h, np.random.default_rng(7))
    _lines(frame)
    boxes = _people(frame, (0.0, 0.0))
    _distant(frame)
    frame_file = _write_frame(out / "campo_960.rgb.gz", frame)
    for name, pitch in (("campo_960_calibrato", PITCH), ("campo_960_senza_calibrazione", None)):
        field, foreground = pitchkey.key(frame, pitch)
        cases.append({"kind": "key", "name": name, "w": w, "h": h, "frame": frame_file, "boxes": boxes,
                      "pitch": None if pitch is None else pitch.tolist(),
                      "expected": {"field": _write_bits(out / f"{name}.field.gz", field),
                                   "foreground": _write_bits(out / f"{name}.fg.gz", foreground)}})
    closeup = _write_frame(out / "primo_piano_960.rgb.gz", _closeup(w, h))
    assert pitchkey.key(_closeup(w, h)) is None
    cases.append({"kind": "key", "name": "primo_piano_960", "w": w, "h": h, "frame": closeup, "boxes": [], "pitch": None,
                  "expected": {"none": True}})
    (out / "casi.json").write_text(json.dumps({"version": 1, "cases": cases}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def _content(path: Path) -> bytes:
    """What a file holds: compressed files compare by content, as another zlib may compress the same bytes differently."""
    data = path.read_bytes()
    return gzip.decompress(data) if path.suffix == ".gz" else data


def main() -> None:
    if sys.argv[1:] == ["scrivi"]:
        build(OUT)
        print(f"Scritti in {OUT}")
        return
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        build(Path(tmp))
        stale = [p.name for p in sorted(Path(tmp).iterdir()) if not (OUT / p.name).is_file() or _content(OUT / p.name) != _content(p)]
    print("Aggiornati" if not stale else f"Da rifare con «scrivi»: {', '.join(stale)}")
    sys.exit(1 if stale else 0)


if __name__ == "__main__":
    main()
