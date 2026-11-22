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
    whole = client.patch(f"{base}/{video['id']}", json={"part": "ALTRO", "second_half": 2950.0}).json()
    assert whole["second_half"] == 2950.0 and whole["kickoff_offset"] == 12.5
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


def test_project_analysis_team(client):
    project = _create(client)
    assert project["analysis_team"] == ""
    updated = client.patch(f"/api/projects/{project['id']}", json={"analysis_team": "away"}).json()
    assert updated["analysis_team"] == "away"
    assert client.patch(f"/api/projects/{project['id']}", json={"analysis_team": "x"}).status_code == 422


def test_rosters(client):
    project = _create(client)
    url = f"/api/projects/{project['id']}/players"
    home = [{"number": 1, "name": "Carnesecchi", "role": "P", "starter": True},
            {"number": 10, "name": "De Ketelaere", "role": "A", "starter": False}]
    saved = client.put(f"{url}/home", json={"players": home}).json()
    assert [p["name"] for p in saved] == ["Carnesecchi", "De Ketelaere"]
    assert saved[0]["starter"] is True
    client.put(f"{url}/away", json={"players": [{"number": 9, "name": "Castro"}]})
    # Replacing one team leaves the other untouched.
    saved = client.put(f"{url}/home", json={"players": home[:1]}).json()
    assert sorted(p["name"] for p in saved) == ["Carnesecchi", "Castro"]
    assert client.put(f"{url}/home", json={"players": [{"name": ""}]}).status_code == 422


def _event(video_id, **extra):
    return {"id": "e1", "video_id": video_id, "kind": "moment", "moment": "possesso",
            "owner": "home", "attack_phase": "costruzione_bassa", "start": 10.0, "end": 18.5, **extra}


def test_events_batch_upsert_and_delete(client, media_dir: Path):
    project = _create(client)
    base = f"/api/projects/{project['id']}"
    video = client.post(f"{base}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    batch = {"upsert": [
        _event(video["id"], labels={"esito": "palla_persa", "flag": ["chiave"]}),
        {"id": "e2", "video_id": video["id"], "kind": "event", "code": "tiro", "owner": "away",
         "at": 20.0, "start": 12.0, "end": 23.0, "players": ["p9"]},
    ]}
    assert client.post(f"{base}/events/batch", json=batch).json() == {"upserted": 2, "deleted": 0}
    events = client.get(f"{base}/events", params={"video_id": video["id"]}).json()
    assert [e["id"] for e in events] == ["e1", "e2"]
    assert events[0]["labels"] == {"esito": "palla_persa", "flag": ["chiave"]}
    assert events[1]["players"] == ["p9"] and events[1]["at"] == 20.0

    # Upsert replaces, delete removes, in the same step.
    step = {"upsert": [_event(video["id"], end=25.0, defense_phase="pressing_alto")], "delete": ["e2"]}
    client.post(f"{base}/events/batch", json=step)
    events = client.get(f"{base}/events").json()
    assert len(events) == 1 and events[0]["end"] == 25.0 and events[0]["defense_phase"] == "pressing_alto"
    assert events[0]["labels"] == {}
    assert events[0]["ai_score"] is None and events[0]["ai_reason"] == ""

    # AI proposals keep how reliable they are and why.
    original = {"moment": "transizione", "owner": "home", "attack_phase": "contropiede", "start": 10.0, "end": 18.0}
    ai = _event(video["id"], id="ai1", origin="ai", status="proposed", ai_score=0.72, ai_reason="Possesso dal recupero",
                ai_original=original)
    client.post(f"{base}/events/batch", json={"upsert": [ai]})
    got = next(e for e in client.get(f"{base}/events").json() if e["id"] == "ai1")
    assert (got["origin"], got["status"], got["ai_score"], got["ai_reason"]) == ("ai", "proposed", 0.72, "Possesso dal recupero")
    assert got["ai_original"] == original
    assert events[0]["ai_original"] is None


def test_event_principles_and_outcome(client, media_dir: Path):
    """Principles of the suite and the outcome on one clip (v14): stored, returned, checked."""
    project = _create(client)
    base = f"/api/projects/{project['id']}"
    video = client.post(f"{base}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    client.post(f"{base}/events/batch", json={"upsert": [_event(video["id"])]})
    assert client.get(f"{base}/events").json()[0]["principles"] == []
    assert client.get(f"{base}/events").json()[0]["outcome"] == ""
    tagged = _event(video["id"], principles=["p-riaggressione"], outcome="negative")
    client.post(f"{base}/events/batch", json={"upsert": [tagged]})
    got = client.get(f"{base}/events").json()[0]
    assert (got["principles"], got["outcome"]) == (["p-riaggressione"], "negative")
    bad = client.post(f"{base}/events/batch", json={"upsert": [_event(video["id"], outcome="ottimo")]})
    assert bad.status_code == 422


def test_events_validation_and_cascade(client, media_dir: Path):
    project = _create(client)
    base = f"/api/projects/{project['id']}"
    video = client.post(f"{base}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    bad = {"upsert": [_event(video["id"], start=10, end=5)]}
    assert client.post(f"{base}/events/batch", json=bad).status_code == 422
    unknown = {"upsert": [_event("nope")]}
    assert client.post(f"{base}/events/batch", json=unknown).status_code == 404
    client.post(f"{base}/events/batch", json={"upsert": [_event(video["id"])]})
    client.delete(f"{base}/videos/{video['id']}")
    assert client.get(f"{base}/events").json() == []


def test_codebook_settings(client):
    assert client.get("/api/settings/codebook").json() == {}
    body = {"codes": {"tiro": {"name": "Conclusione", "key": "1"}}}
    assert client.put("/api/settings/codebook", json=body).json() == body
    assert client.get("/api/settings/codebook").json() == body


def test_roster_keeps_espn_position(client):
    project = _create(client)
    url = f"/api/projects/{project['id']}/players"
    home = [{"number": 2, "name": "Cittadini", "role": "D", "pos": "CD-L", "starter": True},
            {"number": 1, "name": "Palmisani", "role": "P", "pos": "G", "starter": True}]
    saved = client.put(f"{url}/home", json={"players": home}).json()
    assert {p["name"]: p["pos"] for p in saved} == {"Cittadini": "CD-L", "Palmisani": "G"}
    # Saving the list again (as the roster editor does) keeps the position.
    again = client.put(f"{url}/home", json={"players": saved}).json()
    assert {p["name"]: p["pos"] for p in again} == {"Cittadini": "CD-L", "Palmisani": "G"}


def test_front_mask_is_a_png_of_the_picture(client, media_dir: Path):
    project = _create(client)
    video = client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    url = f"/api/projects/{project['id']}/videos/{video['id']}/front-mask"
    got = client.get(url, params={"t": 0.5})
    assert got.status_code == 200 and got.headers["content-type"] == "image/png" and got.content[:4] == b"\x89PNG"
    assert client.get(url, params={"t": 500}).status_code == 404


def test_phase_rules_are_saved_per_installation(client):
    assert client.get("/api/settings/phases").json() == {}
    rules = {"lineLowM": 30, "lineHighM": 48, "minScore": 0.6, "fillLabels": False}
    assert client.put("/api/settings/phases", json=rules).json() == rules
    assert client.get("/api/settings/phases").json() == rules
    assert client.put("/api/settings/phases", json={"lineLowM": {"a": 1}}).status_code == 422
    assert client.put("/api/settings/phases", json={"lineLowM": "alto"}).status_code == 422
    assert client.get("/api/settings/phases").json() == rules          # a refused save changes nothing
    assert client.put("/api/settings/phases", json={}).json() == {}     # "ripristina": back to the defaults
    assert client.get("/api/settings/phases").json() == {}
