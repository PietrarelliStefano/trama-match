from __future__ import annotations

from pathlib import Path

from conftest import wait_for


def _create(client, **extra):
    body = {"home_name": "Casa", "away_name": "Ospite", **extra}
    res = client.post("/api/projects", json=body)
    assert res.status_code == 201, res.text
    return res.json()


def test_health(client):
    data = client.get("/api/health").json()
    assert data["ok"] and data["ffmpeg"]


def test_project_lifecycle(client):
    project = _create(client, competition="Serie A", match_date="2026-10-19")
    assert project["name"] == "Casa – Ospite"
    assert project["videos"] == []

    listed = client.get("/api/projects").json()
    assert [p["id"] for p in listed] == [project["id"]]

    updated = client.patch(f"/api/projects/{project['id']}", json={"venue": "Stadio Comunale"}).json()
    assert updated["venue"] == "Stadio Comunale"
    assert updated["competition"] == "Serie A"

    assert client.delete(f"/api/projects/{project['id']}").status_code == 204
    assert client.get(f"/api/projects/{project['id']}").status_code == 404
    assert client.get("/api/projects").json() == []


def test_unknown_or_unsafe_project_id(client):
    assert client.get("/api/projects/nonesiste").status_code == 404
    assert client.get("/api/projects/..%2F..").status_code == 404


def test_playable_video_streams_immediately(client, media_dir: Path):
    project = _create(client)
    res = client.post(f"/api/projects/{project['id']}/videos",
                      json={"path": str(media_dir / "partita.mp4"), "part": "1T"})
    assert res.status_code == 201, res.text
    video = res.json()
    assert video["playable"] and video["ready"]
    assert video["proxy_status"] == "none"
    assert video["video_codec"] == "h264"
    assert abs(video["duration"] - 2) < 0.2
    assert video["fps"] == 25

    url = f"/api/projects/{project['id']}/videos/{video['id']}/stream"
    full = client.get(url)
    assert full.status_code == 200
    ranged = client.get(url, headers={"Range": "bytes=0-99"})
    assert ranged.status_code == 206
    assert len(ranged.content) == 100

    project = client.get(f"/api/projects/{project['id']}").json()
    assert project["video_count"] == 1


def test_mkv_is_remuxed_in_background(client, media_dir: Path):
    project = _create(client)
    video = client.post(f"/api/projects/{project['id']}/videos",
                        json={"path": str(media_dir / "remux.mkv"), "part": "2T"}).json()
    assert not video["playable"]
    assert video["proxy_status"] in {"pending", "running", "done"}
    url = f"/api/projects/{project['id']}/videos/{video['id']}"

    done = wait_for(lambda: (v := client.get(f"/api/projects/{project['id']}").json()["videos"][0])
                    ["proxy_status"] == "done" and v)
    assert done["ready"]
    assert client.get(url + "/stream").status_code == 200


def test_avi_is_transcoded(client, media_dir: Path):
    project = _create(client)
    video = client.post(f"/api/projects/{project['id']}/videos",
                        json={"path": str(media_dir / "vecchio.avi")}).json()
    assert video["video_codec"] == "mpeg4"
    wait_for(lambda: client.get(f"/api/projects/{project['id']}").json()["videos"][0]
             ["proxy_status"] == "done")


def test_rejects_non_video_and_missing(client, media_dir: Path):
    project = _create(client)
    url = f"/api/projects/{project['id']}/videos"
    assert client.post(url, json={"path": str(media_dir / "note.txt")}).status_code == 422
    assert client.post(url, json={"path": str(media_dir / "assente.mp4")}).status_code == 422
    assert client.post(url, json={"path": str(media_dir / "partita.mp4"), "part": "X"}).status_code == 422


def test_update_and_delete_video(client, media_dir: Path):
    project = _create(client)
    base = f"/api/projects/{project['id']}/videos"
    video = client.post(base, json={"path": str(media_dir / "partita.mp4")}).json()
    patched = client.patch(f"{base}/{video['id']}", json={"part": "2T", "kickoff_offset": 12.5}).json()
    assert patched["part"] == "2T" and patched["kickoff_offset"] == 12.5
    assert client.delete(f"{base}/{video['id']}").status_code == 204
    assert client.get(f"/api/projects/{project['id']}").json()["videos"] == []
    # The original file is never touched.
    assert (media_dir / "partita.mp4").is_file()


def test_file_browser_lists_folders_and_videos_only(client, media_dir: Path):
    data = client.get("/api/fs", params={"path": str(media_dir)}).json()
    names = {e["name"] for e in data["entries"]}
    assert {"partita.mp4", "remux.mkv", "vecchio.avi"} <= names
    assert "note.txt" not in names
    assert data["parent"]
    assert client.get("/api/fs", params={"path": str(media_dir / "nope")}).status_code == 404
