"""F9: the picture on the match's card (poster.py, `docs/PROGETTAZIONE.md` §3.0)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import cv2
import pytest
from conftest import _make_video, wait_for

from trama_match import media, poster
from trama_match.store import ProjectStore


@pytest.fixture(scope="module")
def long_video(tmp_path_factory: pytest.TempPathFactory) -> Path:
    folder = tmp_path_factory.mktemp("poster")
    return _make_video(folder / "gara.mp4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", seconds=10)


@pytest.fixture()
def store(tmp_path: Path) -> ProjectStore:
    return ProjectStore(tmp_path / "progetti")


def _match(store: ProjectStore) -> str:
    return store.create_project({"home_name": "Casa", "away_name": "Ospite"})["id"]


def _add(store: ProjectStore, project_id: str, path: Path, part: str = "1T") -> dict:
    return store.add_video(project_id, path, part, media.probe(path))


def _record(store: ProjectStore, project_id: str) -> dict:
    return json.loads((store.cache_dir(project_id) / "poster.json").read_text())


def test_made_at_ten_percent_without_kickoff(store, long_video):
    project_id = _match(store)
    video = _add(store, project_id, long_video)
    assert poster.refresh(store, project_id) == "made"
    picture = poster.poster_path(store, project_id)
    image = cv2.imread(str(picture))
    assert image.shape[:2] == (360, 640)   # 640 px wide, 16:9 kept
    assert _record(store, project_id) == {"video_id": video["id"], "path": str(long_video), "at": 1.0}
    assert store.get_project(project_id)["poster"] == picture.stat().st_mtime_ns
    assert not list(store.cache_dir(project_id).glob("*.part.*"))
    assert long_video.is_file()   # the video is only read


def test_kickoff_moves_it_and_nothing_else_does(store, long_video):
    project_id = _match(store)
    video = _add(store, project_id, long_video)
    store.update_video(project_id, video["id"], {"kickoff_offset": 4.5})
    assert poster.refresh(store, project_id) == "made"
    assert _record(store, project_id)["at"] == 4.5
    assert poster.refresh(store, project_id) == "same"   # nothing changed: not made again
    store.update_video(project_id, video["id"], {"kickoff_offset": 6.0})
    assert poster.refresh(store, project_id) == "made"
    assert _record(store, project_id)["at"] == 6.0
    store.update_video(project_id, video["id"], {"kickoff_offset": 60.0})   # past the end
    assert poster.refresh(store, project_id) == "made"
    assert _record(store, project_id)["at"] == 1.0


def test_first_video_by_position_and_clips_do_not_count(store, long_video, media_dir):
    project_id = _match(store)
    clip = _add(store, project_id, media_dir / "partita.mp4", part="CLIP")
    first = _add(store, project_id, long_video, part="1T")
    second = _add(store, project_id, media_dir / "partita.mp4", part="2T")
    assert clip["position"] < first["position"]
    poster.refresh(store, project_id)
    assert _record(store, project_id)["video_id"] == first["id"]
    store.update_video(project_id, second["id"], {"position": -1})
    assert poster.refresh(store, project_id) == "made"
    assert _record(store, project_id)["video_id"] == second["id"]


def test_missing_video_keeps_the_last_picture(store, long_video, tmp_path):
    copy = tmp_path / "copia.mp4"
    shutil.copy(long_video, copy)
    project_id = _match(store)
    video = _add(store, project_id, copy)
    poster.refresh(store, project_id)
    before = poster.poster_path(store, project_id).read_bytes()
    copy.unlink()   # the disk was unplugged
    store.update_video(project_id, video["id"], {"kickoff_offset": 3.0})
    assert poster.refresh(store, project_id) == "kept"
    assert poster.poster_path(store, project_id).read_bytes() == before
    assert _record(store, project_id)["at"] == 1.0   # still what it was made from: tried again later
    shutil.copy(long_video, copy)
    assert poster.refresh(store, project_id) == "made"


def test_proxy_is_used_when_the_original_is_gone(store, long_video, tmp_path):
    copy = tmp_path / "copia.mp4"
    shutil.copy(long_video, copy)
    project_id = _match(store)
    video = _add(store, project_id, copy)
    proxy = tmp_path / "proxy.mp4"
    shutil.copy(long_video, proxy)
    store.set_proxy_state(project_id, video["id"], status="done", progress=1, path=str(proxy))
    copy.unlink()
    assert poster.refresh(store, project_id) == "made"


def test_no_videos_no_picture(store, long_video):
    project_id = _match(store)
    assert poster.refresh(store, project_id) == "same"
    assert store.get_project(project_id)["poster"] is None
    video = _add(store, project_id, long_video)
    poster.refresh(store, project_id)
    store.delete_video(project_id, video["id"])
    assert poster.refresh(store, project_id) == "removed"
    assert not poster.poster_path(store, project_id).exists()
    assert not (store.cache_dir(project_id) / "poster.json").exists()
    assert long_video.is_file()


def test_unreadable_video_fails_quietly(store, long_video, tmp_path):
    project_id = _match(store)
    broken = tmp_path / "rotto.mp4"
    shutil.copy(long_video, broken)
    _add(store, project_id, broken)
    broken.write_bytes(b"non e' piu' un video")
    assert poster.refresh(store, project_id) == "failed"
    assert not poster.poster_path(store, project_id).exists()
    assert not list(store.cache_dir(project_id).glob("*.part.*"))
    poster.refresh_quietly(store, project_id)   # no exception for the job runner


# -- through the API: the job runner keeps it up to date ------------------------------------------


def _picture(client, project_id: str):
    listed = {p["id"]: p for p in client.get("/api/projects").json()}
    return listed[project_id]["poster"]


def test_api_makes_and_remakes_the_picture(client, long_video):
    project = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()
    pid = project["id"]
    assert client.get(f"/api/projects/{pid}/poster").status_code == 404
    assert _picture(client, pid) is None

    video = client.post(f"/api/projects/{pid}/videos", json={"path": str(long_video), "part": "1T"}).json()
    first = wait_for(lambda: _picture(client, pid))
    res = client.get(f"/api/projects/{pid}/poster?v={first}")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/jpeg"
    assert res.content[:2] == b"\xff\xd8"

    client.patch(f"/api/projects/{pid}/videos/{video['id']}", json={"kickoff_offset": 5.0})
    second = wait_for(lambda: (v := _picture(client, pid)) != first and v)
    assert second != first

    client.delete(f"/api/projects/{pid}/videos/{video['id']}")
    wait_for(lambda: _picture(client, pid) is None)
    assert client.get(f"/api/projects/{pid}/poster").status_code == 404


def test_startup_gives_old_matches_their_picture(tmp_path, long_video):
    from fastapi.testclient import TestClient

    from trama_match.api.app import create_app
    from trama_match.config import Settings

    settings = Settings(home=tmp_path / "home", host="127.0.0.1", port=0, static_dir=None)
    store = ProjectStore(settings.projects_dir)
    project_id = _match(store)   # a match made before F9: video, no picture
    _add(store, project_id, long_video)
    with TestClient(create_app(settings)) as client:
        wait_for(lambda: _picture(client, project_id))
