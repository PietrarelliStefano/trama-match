"""File browser shortcuts, the work summary of one match, and the quiet FotMob failure (second UX block)."""

from __future__ import annotations

from pathlib import Path

from trama_match import fs


def test_the_video_folder_next_to_the_data_comes_first(tmp_path: Path):
    data = tmp_path / "MatchMind" / "Dati"
    videos = tmp_path / "MatchMind" / "Video"
    data.mkdir(parents=True)
    videos.mkdir()
    (videos / "gara.mp4").write_bytes(b"x")
    shortcuts = fs.shortcuts(data)
    assert shortcuts[0] == {"label": "Video", "path": str(videos.resolve())}
    # Without a path the browser opens there for a video, at home for a data file.
    assert fs.list_dir(None, "video", data)["path"] == str(videos.resolve())
    assert fs.list_dir(None, "data", data)["path"] == str(Path.home().resolve())
    assert [e["name"] for e in fs.list_dir(None, "video", data)["entries"]] == ["gara.mp4"]


def test_without_a_video_folder_the_shortcuts_are_the_usual_ones(tmp_path: Path):
    labels = [s["label"] for s in fs.shortcuts(tmp_path / "nowhere" / "Dati")]
    assert "Home" in labels and not any(label == "Video" for label in labels[1:])


def test_work_of_one_match_counts_kickoffs_and_players(client):
    project = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()
    url = f"/api/projects/{project['id']}"
    work = client.get(f"{url}/work").json()
    assert work["videos"] == 0 and work["kickoffs"] == 0 and work["players"] == 0 and work["analysis"] == "none"
    client.put(f"{url}/players/home", json={"players": [{"number": 1, "name": "Uno", "starter": True}]})
    assert client.get(f"{url}/work").json()["players"] == 1
    listed = next(p for p in client.get("/api/projects").json() if p["id"] == project["id"])
    assert listed["work"]["players"] == 1 and listed["work"]["kickoffs"] == 0
