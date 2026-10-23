from __future__ import annotations

import base64
import json
import subprocess
import zlib
from pathlib import Path

import pytest

from conftest import wait_for
from matchmind import render

SMALL = render.Output(width=320, height=180, fps=25, quality="media")


def duration(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True).stdout
    return float(json.loads(out)["format"]["duration"])


def pixel(path: Path, t: float, x: int, y: int) -> tuple[int, int, int]:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{t}", "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True).stdout
    i = (y * 320 + x) * 3
    return raw[i], raw[i + 1], raw[i + 2]


def red_png(width=320, height=180) -> bytes:
    """A fully opaque red PNG, written by hand to avoid image libraries."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(kind + data).to_bytes(4, "big")
    row = b"\x00" + b"\xff\x00\x00\xff" * width
    ihdr = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([8, 6, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b"")


@pytest.fixture()
def source(media_dir: Path) -> Path:
    return media_dir / "partita.mp4"  # 2 s, 25 fps, with audio


def clip(source: Path, a: float, b: float, **extra) -> render.Item:
    return render.Item(kind="clip", source=source, has_audio=True, src_in=a, src_out=b, **extra)


def test_sequence_with_cuts_freeze_and_slow_motion(tmp_path: Path, source: Path):
    items = [
        clip(source, 0.0, 1.0, name="A"),
        render.Item(kind="freeze", source=source, has_audio=True, at=1.0, duration=0.5),
        clip(source, 1.0, 1.4, speed=0.5),  # 0.4 s → 0.8 s
    ]
    progress: list[float] = []
    [out] = render.run_export("Prova", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work", progress.append)
    assert out.name == "Prova.mp4"
    assert duration(out) == pytest.approx(2.3, abs=0.1)
    assert progress[-1] == 1.0
    assert not (tmp_path / "work").exists()


def test_dissolve_overlaps_clips(tmp_path: Path, source: Path):
    items = [clip(source, 0.0, 1.0), clip(source, 1.0, 2.0, transition="dissolve", transition_duration=0.4)]
    [out] = render.run_export("Dissolvenza", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work")
    assert duration(out) == pytest.approx(1.6, abs=0.1)
    assert render.sequence_length(items) == pytest.approx(1.6)


def test_cuts_then_dissolve(tmp_path: Path, source: Path):
    items = [
        clip(source, 0.0, 0.6),
        render.Item(kind="freeze", source=source, has_audio=True, at=0.6, duration=0.5),
        clip(source, 0.6, 1.2),
        clip(source, 1.2, 2.0, transition="dissolve", transition_duration=0.3),
    ]
    [out] = render.run_export("Misto", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work")
    assert duration(out) == pytest.approx(0.6 + 0.5 + 0.6 + 0.8 - 0.3, abs=0.1)


def test_graphics_are_burnt_in_their_time_window(tmp_path: Path, source: Path):
    layer = tmp_path / "work" / "g1.png"
    layer.parent.mkdir(parents=True)
    layer.write_bytes(red_png())
    items = [clip(source, 0.0, 1.0, overlays=[render.Overlay(0.0, 0.5, layer)])]
    [out] = render.run_export("Grafica", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work")
    r, g, b = pixel(out, 0.2, 160, 90)
    assert r > 200 and g < 60 and b < 60
    r, g, b = pixel(out, 0.8, 160, 90)
    assert not (r > 200 and g < 60 and b < 60)


def test_clips_mode_writes_one_file_per_item(tmp_path: Path, source: Path):
    items = [clip(source, 0.0, 0.6, name="Transizione negativa 12'"), clip(source, 1.0, 1.5, name="Tiro/subito")]
    outs = render.run_export("x", "clips", items, SMALL, tmp_path / "out", tmp_path / "work")
    assert [p.name for p in outs] == ["01 Transizione negativa 12'.mp4", "02 Tiro subito.mp4"]
    assert duration(outs[1]) == pytest.approx(0.5, abs=0.1)


def test_existing_files_are_not_overwritten(tmp_path: Path, source: Path):
    folder = tmp_path / "out"
    folder.mkdir()
    (folder / "Prova.mp4").write_bytes(b"old")
    [out] = render.run_export("Prova", "sequence", [clip(source, 0, 0.5)], SMALL, folder, tmp_path / "work")
    assert out.name == "Prova (2).mp4"
    assert (folder / "Prova.mp4").read_bytes() == b"old"


def test_atempo_chain():
    assert render._atempo(0.25) == "atempo=0.5,atempo=0.500000"
    assert render._atempo(1) == "atempo=1.000000"


# -- API ----------------------------------------------------------------------


def _project_with_video(client, media_dir: Path):
    project = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()
    video = client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    return project, video


def test_sequences_crud(client, media_dir: Path):
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/sequences"
    seq = client.post(base, json={"name": "Fase difensiva"}).json()
    assert seq["doc"] == {"version": 1, "items": []}
    doc = {"version": 1, "items": [{"id": "i1", "kind": "clip", "video_id": video["id"], "src_in": 0, "src_out": 1}]}
    updated = client.put(f"{base}/{seq['id']}", json={"doc": doc}).json()
    assert updated["doc"] == doc and updated["name"] == "Fase difensiva"
    assert client.put(f"{base}/{seq['id']}", json={"name": "Transizioni"}).json()["doc"] == doc
    assert [s["name"] for s in client.get(base).json()] == ["Transizioni"]
    assert client.delete(f"{base}/{seq['id']}").status_code == 204
    assert client.get(base).json() == []


def test_export_job(client, media_dir: Path, tmp_path: Path):
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/exports"
    body = {
        "name": "Montaggio", "mode": "sequence", "folder": str(tmp_path / "Export"),
        "output": {"width": 320, "height": 180, "quality": "media"},
        "items": [
            {"kind": "clip", "video_id": video["id"], "src_in": 0, "src_out": 1, "overlays": [{"start": 0, "end": 0.5, "file": "g1.png"}]},
            {"kind": "freeze", "video_id": video["id"], "at": 1.2, "duration": 0.5, "transition": "dissolve", "transition_duration": 0.2},
        ],
        "files": {"g1.png": base64.b64encode(red_png()).decode()},
    }
    job = client.post(base, json=body).json()
    assert job["status"] in {"pending", "running", "done"}
    done = wait_for(lambda: (j := client.get(base).json()[0])["status"] in {"done", "error"} and j, timeout=60)
    assert done["status"] == "done", done["error"]
    assert done["outputs"] == [str(tmp_path / "Export" / "Montaggio.mp4")]
    assert duration(Path(done["outputs"][0])) == pytest.approx(1.3, abs=0.1)
    res = client.get(f"{base}/{job['id']}/file/0")
    assert res.status_code == 200 and len(res.content) > 1000
    assert client.delete(f"{base}/{job['id']}").status_code == 204
    assert Path(done["outputs"][0]).is_file()  # the file stays


def test_export_validation(client, media_dir: Path):
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/exports"
    item = {"kind": "clip", "video_id": video["id"], "src_in": 0, "src_out": 1}
    missing = {"name": "x", "mode": "clips", "items": [{**item, "overlays": [{"start": 0, "end": 1, "file": "g.png"}]}]}
    assert client.post(base, json=missing).status_code == 422
    reversed_ = {"name": "x", "mode": "clips", "items": [{**item, "src_in": 2, "src_out": 1}]}
    assert client.post(base, json=reversed_).status_code == 422
    bad_name = {"name": "x", "mode": "clips", "items": [item], "files": {"../evil.png": "AA=="}}
    assert client.post(base, json=bad_name).status_code == 422
    assert client.post(base, json={"name": "x", "mode": "clips", "items": []}).status_code == 422
    folder = client.get(f"/api/projects/{project['id']}/export-folder").json()["folder"]
    assert folder.endswith("Casa – Ospite")


def test_failed_export_leaves_no_file(tmp_path: Path, media_dir: Path):
    broken = tmp_path / "rotto.mp4"
    broken.write_bytes(b"not a video")
    items = [render.Item(kind="clip", source=broken, has_audio=False, src_in=0, src_out=1)]
    with pytest.raises(Exception):
        render.run_export("Rotto", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work")
    with pytest.raises(Exception):
        render.run_export("Rotto", "clips", items, SMALL, tmp_path / "out", tmp_path / "work")
    assert list((tmp_path / "out").iterdir()) == []
