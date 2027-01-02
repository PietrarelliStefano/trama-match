from __future__ import annotations

import base64
import gzip
import json
import subprocess
import zlib
from pathlib import Path

import pytest

from conftest import wait_for
from trama_match import render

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


def test_many_layers_and_cards(tmp_path: Path, source: Path):
    """Layers per frame stay in a single input; gaps between them are transparent; cards need no video."""
    work = tmp_path / "work"
    work.mkdir()
    layer = work / "g.png"
    layer.write_bytes(red_png())
    overlays = [render.Overlay(0.0 + k * 0.04, 0.04 + k * 0.04, layer) for k in range(12)]  # up to 0.48 s
    overlays.append(render.Overlay(0.8, 1.0, layer))
    items = [
        render.Item(kind="card", source=None, has_audio=False, duration=0.5),
        clip(source, 0.0, 1.2, overlays=overlays),
    ]
    [out] = render.run_export("Mosso", "sequence", items, SMALL, tmp_path / "out", work)
    assert duration(out) == pytest.approx(1.7, abs=0.1)
    assert pixel(out, 0.2, 5, 5)[0] < 60  # card background
    assert pixel(out, 0.7, 160, 90)[0] > 200  # first stretch of layers
    assert pixel(out, 1.15, 160, 90)[0] < 200 or pixel(out, 1.15, 160, 90)[1] > 40  # the gap
    assert pixel(out, 1.4, 160, 90)[0] > 200  # second stretch
    assert pixel(out, 1.65, 160, 90)[1] > 40 or pixel(out, 1.65, 160, 90)[0] < 200  # gone at the end


def test_graphics_under_the_players_leave_them_in_front(tmp_path: Path, source: Path):
    """With no analysis they simply lie on the picture; a person in the analysis stays visible."""
    work = tmp_path / "work"
    work.mkdir()
    layer = work / "u.png"
    layer.write_bytes(red_png())
    analysis = tmp_path / "a.json.gz"
    box = [7, 0, 0, 0.25, 0.25, 0.75, 0.75, None]
    with gzip.open(analysis, "wt", encoding="utf-8") as f:
        json.dump({"samples": [{"t": 0.0, "objs": [box]}, {"t": 2.0, "objs": [box]}]}, f)
    plain = clip(source, 0.0, 0.5)
    under = clip(source, 0.0, 0.5, under=[render.Overlay(0.0, 0.5, layer)])
    [a] = render.run_export("Senza", "clips", [under], SMALL, tmp_path / "a", tmp_path / "wa")
    assert pixel(a, 0.2, 160, 90)[0] > 200
    work.mkdir(exist_ok=True)
    layer.write_bytes(red_png())
    under.analysis = analysis
    [b] = render.run_export("Con", "clips", [under], SMALL, tmp_path / "b", work)
    assert duration(b) == pytest.approx(0.5, abs=0.1)
    # Outside the box the graphic is there as before.
    assert pixel(b, 0.2, 10, 10)[0] > 200
    assert plain.under == []


def test_external_clip_stays_out_of_the_match_but_can_be_exported(client, media_dir: Path, tmp_path: Path):
    project = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()
    pid = project["id"]
    clip_video = client.post(f"/api/projects/{pid}/videos", json={"path": str(media_dir / "partita.mp4"), "part": "CLIP"}).json()
    read = client.get(f"/api/projects/{pid}").json()
    assert read["videos"] == [] and read["video_count"] == 0
    assert [v["id"] for v in read["clips"]] == [clip_video["id"]]
    body = {"name": "x", "mode": "sequence", "folder": str(tmp_path / "out"), "output": {"width": 320, "height": 180, "quality": "media"},
            "items": [{"kind": "clip", "video_id": clip_video["id"], "src_in": 0, "src_out": 1}]}
    job = client.post(f"/api/projects/{pid}/exports", json=body).json()
    wait_for(lambda: client.get(f"/api/projects/{pid}/exports").json()[0]["status"] in ("done", "error"), 60)
    finished = client.get(f"/api/projects/{pid}/exports").json()[0]
    assert finished["id"] == job["id"] and finished["status"] == "done"


def _rgb(path: Path, x: int, y: int) -> tuple[int, int, int]:
    import cv2
    image = cv2.imread(str(path))
    b, g, r = image[y, x]
    return int(r), int(g), int(b)


def test_still_is_the_first_frame_of_the_freeze(tmp_path: Path, source: Path):
    """F10a: the PNG has the freeze's picture and graphics, exactly as the first frame of the same freeze as a video."""
    import cv2
    import numpy as np
    work = tmp_path / "work"
    work.mkdir()
    (work / "g.png").write_bytes(red_png())
    freeze = render.Item(kind="freeze", source=source, has_audio=True, at=1.0, duration=0.5,
                         overlays=[render.Overlay(0.0, 0.5, work / "g.png")])
    [png] = render.run_export("Montaggio – fermo 1", "still", [freeze], SMALL, tmp_path / "out", work)
    assert png.name == "Montaggio – fermo 1.png"
    assert not (tmp_path / "work").exists()
    assert list((tmp_path / "out").iterdir()) == [png]
    image = cv2.imread(str(png))
    assert image.shape == (180, 320, 3)
    assert _rgb(png, 160, 90)[0] > 200

    # Without graphics: the same picture as the video segment's first frame.
    plain = render.Item(kind="freeze", source=source, has_audio=True, at=1.0, duration=0.5)
    [still] = render.run_export("Senza", "still", [plain], SMALL, tmp_path / "out", tmp_path / "w2")
    [video] = render.run_export("Senza", "clips", [plain], SMALL, tmp_path / "vid", tmp_path / "w3")
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(video), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                         capture_output=True, check=True).stdout
    first = np.frombuffer(raw, np.uint8).reshape(180, 320, 3).astype(int)
    # The video is encoded with loss: close, not identical.
    assert np.abs(cv2.imread(str(still)).astype(int) - first).mean() < 6


def test_still_in_a_vertical_montage_is_cut(tmp_path: Path, source: Path):
    out = render.Output(width=320, height=180, fps=25, quality="media", crop_width=100, crop_height=180)
    plain = render.Item(kind="freeze", source=source, has_audio=True, at=0.5, duration=0.5, crop=[0.5])
    [png] = render.run_export("Verticale", "still", [plain], out, tmp_path / "out", tmp_path / "work")
    import cv2
    assert cv2.imread(str(png)).shape == (180, 100, 3)


def test_still_needs_one_freeze(tmp_path: Path, source: Path):
    with pytest.raises(render.MediaError):
        render.run_export("x", "still", [clip(source, 0, 1)], SMALL, tmp_path / "out", tmp_path / "work")
    freeze = render.Item(kind="freeze", source=source, has_audio=True, at=1.0, duration=0.5)
    with pytest.raises(render.MediaError):
        render.run_export("x", "still", [freeze, freeze], SMALL, tmp_path / "out", tmp_path / "work")


def test_still_export_job(client, media_dir: Path, tmp_path: Path):
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/exports"
    freeze = {"kind": "freeze", "video_id": video["id"], "at": 1.0, "duration": 3}
    body = {"name": "Montaggio – fermo 1", "mode": "still", "folder": str(tmp_path / "Export"),
            "output": {"width": 320, "height": 180, "quality": "media"}, "items": [freeze]}
    assert client.post(base, json={**body, "items": [freeze, freeze]}).status_code == 422
    assert client.post(base, json={**body, "items": [{**freeze, "kind": "clip", "src_in": 0, "src_out": 1}]}).status_code == 422
    client.post(base, json=body)
    done = wait_for(lambda: (j := client.get(base).json()[0])["status"] in {"done", "error"} and j, timeout=60)
    assert done["status"] == "done", done["error"]
    assert done["outputs"] == [str(tmp_path / "Export" / "Montaggio – fermo 1.png")]
    res = client.get(f"{base}/{done['id']}/file/0")
    assert res.status_code == 200 and res.headers["content-type"] == "image/png"
    assert res.content.startswith(b"\x89PNG")


def test_still_for_a_report_becomes_a_moment(client, media_dir: Path, tmp_path: Path):
    """F10b: the freeze goes to the report as a JPEG, with its moment; nothing in the export folder."""
    project, video = _project_with_video(client, media_dir)
    rid = client.post("/api/reports", json={"name": "R", "team": "Casa"}).json()["id"]
    base = f"/api/projects/{project['id']}/exports"
    moment = {"id": "k1", "project_id": project["id"], "video_id": video["id"], "t": 1.0, "title": "Pressing alto",
              "still": "moment-k1-fermo.jpg", "field": None, "date": "2026-12-20"}
    freeze = {"kind": "freeze", "video_id": video["id"], "at": 1.0, "duration": 0.04}
    body = {"name": "Momento per «R»", "mode": "still", "output": {"width": 320, "height": 180, "quality": "media"},
            "items": [freeze], "report": {"report_id": rid, "moment": moment}}
    assert client.post(base, json={**body, "mode": "clips"}).status_code == 422
    assert client.post(base, json={**body, "report": {"report_id": "nessuno", "moment": moment}}).status_code == 422
    assert client.post(base, json={**body, "report": {"report_id": rid, "moment": {**moment, "id": "../x"}}}).status_code == 422
    assert client.post(base, json=body).status_code == 202
    done = wait_for(lambda: (j := client.get(base).json()[0])["status"] in {"done", "error"} and j, timeout=60)
    assert done["status"] == "done", done["error"]
    assert done["outputs"] == []
    report = client.get(f"/api/reports/{rid}").json()
    assert [m["id"] for m in report["moments"]] == ["k1"]
    picture = client.get(f"/api/reports/{rid}/files/moment-k1-fermo.jpg")
    assert picture.status_code == 200 and picture.content.startswith(b"\xff\xd8\xff")
    import cv2
    import numpy as np
    assert cv2.imdecode(np.frombuffer(picture.content, np.uint8), cv2.IMREAD_COLOR).shape == (180, 320, 3)
    # Its work folders are gone.
    home = Path(client.get("/api/health").json()["home"])
    work = home / "progetti" / project["id"] / "cache" / "export"
    assert not (work.exists() and list(work.iterdir()))


def test_still_for_a_report_clip_becomes_its_picture(client, media_dir: Path, tmp_path: Path):
    """R2: the freeze of a clip of a montage goes to the report as the clip's picture, in place of the one it had."""
    from trama_match.reports import clip_file
    project, video = _project_with_video(client, media_dir)
    rid = client.post("/api/reports", json={"name": "R", "team": "Casa"}).json()["id"]
    base = f"/api/projects/{project['id']}/exports"
    freeze = {"kind": "freeze", "video_id": video["id"], "at": 1.0, "duration": 0.04}
    body = {"name": "Clip per «R»", "mode": "still", "output": {"width": 320, "height": 180, "quality": "media"},
            "items": [freeze], "report": {"report_id": rid, "clip": "s1:i1"}}
    moment = {"id": "k1", "still": "moment-k1-fermo.jpg"}
    assert client.post(base, json={**body, "report": {"report_id": rid, "clip": "s1:i1", "moment": moment}}).status_code == 422
    assert client.post(base, json={**body, "report": {"report_id": rid}}).status_code == 422
    assert client.post(base, json={**body, "report": {"report_id": rid, "clip": "../x"}}).status_code == 422
    for _ in range(2):
        assert client.post(base, json=body).status_code == 202
        done = wait_for(lambda: (j := client.get(base).json()[0])["status"] in {"done", "error"} and j, timeout=60)
        assert done["status"] == "done", done["error"]
    report = client.get(f"/api/reports/{rid}").json()
    assert report["clip_images"] == {"s1:i1": clip_file("s1:i1")} and report["moments"] == []
    picture = client.get(f"/api/reports/{rid}/files/{clip_file('s1:i1')}")
    assert picture.status_code == 200 and picture.content.startswith(b"\xff\xd8\xff")
