"""F6: vertical and square export. The window is cut after the graphics, then the banner goes on the cut video."""

from __future__ import annotations

import subprocess
import zlib
from pathlib import Path

import pytest

from trama_match import render

# A 320×180 composition cut to 9:16 (180×320): the window is 102 px wide.
TALL = render.Output(width=320, height=180, fps=25, quality="media", crop_width=180, crop_height=320)
SQUARE = render.Output(width=320, height=180, fps=25, quality="media", crop_width=180, crop_height=180)


@pytest.fixture(scope="module")
def ramp(tmp_path_factory) -> Path:
    """2 s at 25 fps grey, where the brightness of a pixel says its column (luma, kept whole by 4:2:0)."""
    path = tmp_path_factory.mktemp("ramp") / "ramp.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "nullsrc=s=320x180:d=2:r=25,format=yuv444p,geq=lum='X*255/W':cb=128:cr=128",
                    "-c:v", "libx264", "-crf", "8", "-pix_fmt", "yuv444p", str(path)], check=True)
    _, _, raw = frame(path, 0.2)
    _SOURCE_ROW[:] = [raw[(90 * 320 + x) * 3] for x in range(320)]
    return path


def frame(path: Path, t: float) -> tuple[int, int, bytes]:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True).stdout.strip().split(",")
    w, h = int(out[0]), int(out[1])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t}", "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return w, h, raw


def red_at(path: Path, t: float, x: int, y: int) -> int:
    w, _, raw = frame(path, t)
    return raw[(y * w + x) * 3]


_SOURCE_ROW: list[int] = []


def column(red: int) -> float:
    """The source column a red value comes from, read on the source itself (colour conversions shift the values a little)."""
    best = min(range(320), key=lambda x: abs(_SOURCE_ROW[x] - red))
    return float(best)


def solid_png(width: int, height: int, rgba: bytes) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(kind + data).to_bytes(4, "big")
    row = b"\x00" + rgba * width
    ihdr = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([8, 6, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b"")


def clip(source: Path, a: float, b: float, **extra) -> render.Item:
    return render.Item(kind="clip", source=source, has_audio=False, src_in=a, src_out=b, **extra)


def test_window_size_and_edges():
    assert TALL.window == 102 and SQUARE.window == 180
    assert TALL.size == (180, 320) and render.Output().size == (1920, 1080)
    # 1080p: 608 px wide for 9:16 (as `windowPixels` in the interface), the whole height for 1:1.
    assert render.Output(crop_width=1080, crop_height=1920).window == 608
    assert render.Output(crop_width=1080, crop_height=1080).window == 1080
    # Out of the frame the window stops at the edge; a still window is one value.
    item = clip(Path("x"), 0, 1, crop=[0.0, 0.5, 1.0])
    assert render.crop_positions(item, TALL) == [0, 110, 218]
    assert render.crop_positions(clip(Path("x"), 0, 1, crop=[0.3, 0.3]), TALL) == [46]
    assert render.crop_positions(clip(Path("x"), 0, 1), TALL) == [110]


def test_fixed_window_shows_its_part_of_the_frame(tmp_path: Path, ramp: Path):
    [out] = render.run_export("Verticale", "clips", [clip(ramp, 0.0, 0.5, crop=[0.25])], TALL, tmp_path / "out", tmp_path / "work")
    w, h, _ = frame(out, 0.2)
    assert (w, h) == (180, 320)
    left = render.crop_positions(clip(ramp, 0, 1, crop=[0.25]), TALL)[0]
    # The left and right edges of the video are the window's edges, scaled to 180 px.
    assert column(red_at(out, 0.2, 2, 160)) == pytest.approx(left + 1, abs=3)
    assert column(red_at(out, 0.2, 177, 160)) == pytest.approx(left + 101, abs=3)


def test_window_jumps_at_a_change_of_shot_and_follows_frame_by_frame(tmp_path: Path, ramp: Path):
    # 25 frames: 12 on the left, then the window jumps to the right.
    crop = [0.25] * 12 + [0.75] * 13
    [out] = render.run_export("Salto", "clips", [clip(ramp, 0.0, 1.0, crop=crop)], TALL, tmp_path / "out", tmp_path / "work")
    lefts = render.crop_positions(clip(ramp, 0, 1, crop=crop), TALL)
    assert column(red_at(out, 0.2, 90, 160)) == pytest.approx(lefts[0] + 51, abs=3)
    assert column(red_at(out, 0.8, 90, 160)) == pytest.approx(lefts[-1] + 51, abs=3)
    # Frame 12 (0.48 s) is already on the right: the jump is not one frame late.
    assert column(red_at(out, 0.49, 90, 160)) == pytest.approx(lefts[-1] + 51, abs=3)


def test_banner_layer_goes_on_the_cut_video_and_cards_are_drawn_at_its_size(tmp_path: Path, ramp: Path):
    work = tmp_path / "work"
    work.mkdir()
    band = work / "p.png"
    band.write_bytes(solid_png(180, 180, b"\x00\x00\xff\xff"))   # blue, on the whole square
    graphic = work / "g.png"
    graphic.write_bytes(solid_png(320, 180, b"\x00\xff\x00\x80"))  # half green, on the whole frame
    items = [
        render.Item(kind="card", source=None, has_audio=False, duration=0.4),
        clip(ramp, 0.0, 0.6, crop=[0.5], post=[render.Overlay(0.0, 0.3, band)], overlays=[render.Overlay(0.0, 0.6, graphic)]),
    ]
    [out] = render.run_export("Quadrato", "sequence", items, SQUARE, tmp_path / "out", work)
    w, h, raw = frame(out, 0.2)
    assert (w, h) == (180, 180)
    assert raw[(90 * 180 + 90) * 3] < 40                       # the card's dark background
    w, h, raw = frame(out, 0.5)
    r, g, b = raw[(90 * 180 + 90) * 3:(90 * 180 + 90) * 3 + 3]
    assert b > 200 and r < 60                                     # the layer of the cut video, on top
    w, h, raw = frame(out, 0.85)
    r, g, b = raw[(90 * 180 + 90) * 3:(90 * 180 + 90) * 3 + 3]
    assert g > 150 and b < 160                                    # the graphic of the frame, cut with it


def test_a_16_9_export_is_rendered_as_before(tmp_path: Path, ramp: Path, monkeypatch):
    """No cut, no post layer: the same ffmpeg command as before F6."""
    commands: list[list[str]] = []
    real = render._run
    monkeypatch.setattr(render, "_run", lambda cmd, d, p: (commands.append(cmd), real(cmd, d, p))[1])
    out = render.Output(width=320, height=180, fps=25, quality="media")
    render.run_export("Orizzontale", "clips", [clip(ramp, 0.0, 0.4, crop=[0.25])], out, tmp_path / "out", tmp_path / "work")
    graph = commands[-1][commands[-1].index("-filter_complex") + 1]
    assert "crop" not in graph and "sendcmd" not in graph
    assert graph.startswith("[0:v]setpts=(PTS-STARTPTS)/1.000000,scale='round(iw*sar/2)*2':ih,setsar=1,scale=320:180")


def test_ball_path_and_output_checks(client, media_dir: Path):
    import gzip
    import json

    pid = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()["id"]
    video = client.post(f"/api/projects/{pid}/videos", json={"path": str(media_dir / "partita.mp4"), "part": "1T"}).json()
    url = f"/api/projects/{pid}/videos/{video['id']}/ball-path"
    assert client.get(url, params={"start": 0, "end": 1}).json() == {"available": False, "keys": [], "cuts": []}
    analysis = client.app.state.store.analysis_path(pid, video["id"])
    analysis.parent.mkdir(parents=True, exist_ok=True)
    samples = [
        {"t": 0.0, "objs": [], "ball": [0.2, 0.5, 0.9, None]},
        {"t": 0.4, "objs": [], "ball": [0.3, 0.5, 0.9, None]},
        {"t": 0.8, "objs": [], "cut": True, "ball": [0.8, 0.4, 0.9, None]},
        {"t": 1.2, "shot": "replay"},
        {"t": 3.0, "objs": [], "ball": [0.5, 0.5, 0.9, None]},
    ]
    with gzip.open(analysis, "wt", encoding="utf-8") as f:
        json.dump({"samples": samples}, f)
    body = client.get(url, params={"start": 0, "end": 1.5}).json()
    assert body["available"] and body["cuts"] == [0.8]
    assert body["keys"] == [{"t": 0.0, "x": 0.2}, {"t": 0.4, "x": 0.3}, {"t": 0.8, "x": 0.8}]
    assert client.get(url, params={"start": 1, "end": 1.01}).status_code == 422

    def export(output: dict, crop: list[float] | None = None):
        item = {"kind": "clip", "video_id": video["id"], "src_in": 0, "src_out": 1, **({"crop": crop} if crop is not None else {})}
        return client.post(f"/api/projects/{pid}/exports", json={"name": "x", "mode": "sequence", "output": output, "items": [item]})
    assert export({"crop_width": 1080}).status_code == 422                          # one side only
    assert export({"crop_width": 2160, "crop_height": 1080}).status_code == 422       # wider than the frame
    assert export({"crop_width": 1080, "crop_height": 1920}, [1.4]).status_code == 422  # window out of the frame


def test_golden_windows_match_the_interface():
    """tests/golden-crop/cases.json, written by app/src/editor/crop.test.ts: the export cuts the same pixels."""
    import json

    data = json.loads((Path(__file__).resolve().parents[2] / "tests" / "golden-crop" / "cases.json").read_text())
    sizes = {"9:16": lambda h: (h, render._even(h * 16 / 9)), "1:1": lambda h: (h, h)}
    for case in data["cases"]:
        h = case["height"]
        cw, ch = sizes[case["format"]](h)
        out = render.Output(width=render._even(h * 16 / 9), height=h, crop_width=cw, crop_height=ch)
        lefts = render.crop_positions(clip(Path("x"), 0, 1, crop=case["centres"]), out)
        expected = case["lefts"] if any(x != case["lefts"][0] for x in case["lefts"]) else case["lefts"][:1]
        assert lefts == expected, case["name"]
