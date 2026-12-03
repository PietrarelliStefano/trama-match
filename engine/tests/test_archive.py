"""F8: export and import of a whole match (archive.py, `docs/PROGETTAZIONE.md` §3.0bis)."""

from __future__ import annotations

import gzip
import json
import shutil
import sqlite3
import zipfile
from pathlib import Path

import pytest

from trama_match import archive, db


def _match_with_work(client, media_dir: Path, tmp_path: Path) -> dict:
    """A match with a video, tags and proposals, a montage, a pre-analysis and a report that uses it."""
    video_path = tmp_path / "video" / "gara.mp4"
    video_path.parent.mkdir()
    shutil.copy(media_dir / "partita.mp4", video_path)
    project = client.post("/api/projects", json={"home_name": "Frosinone", "away_name": "Sassuolo",
                                                 "competition": "Serie A"}).json()
    pid = project["id"]
    video = client.post(f"/api/projects/{pid}/videos", json={"path": str(video_path), "part": "ALTRO"}).json()
    client.patch(f"/api/projects/{pid}/videos/{video['id']}", json={"kickoff_offset": 0.4})
    events = [
        {"id": "t1", "video_id": video["id"], "kind": "moment", "moment": "costruzione", "owner": "home",
         "start": 0.2, "end": 1.4, "labels": {"esito": "tiro"}, "note": "bella"},
        {"id": "p1", "video_id": video["id"], "kind": "moment", "moment": "pressing", "owner": "away",
         "start": 1.4, "end": 1.9, "origin": "ai", "status": "proposed", "ai_score": 0.7, "ai_reason": "regola",
         "ai_original": {"start": 1.3, "end": 1.9}},
    ]
    assert client.post(f"/api/projects/{pid}/events/batch", json={"upsert": events, "delete": []}).status_code == 200
    doc = {"version": 1, "items": [{"id": "c1", "kind": "clip", "video_id": video["id"], "in": 0.2, "out": 1.4}]}
    client.post(f"/api/projects/{pid}/sequences", json={"name": "Costruzione", "doc": doc})
    store = client.app.state.store
    analysis = store.analysis_path(pid, video["id"])
    analysis.parent.mkdir(parents=True, exist_ok=True)
    analysis.write_bytes(gzip.compress(json.dumps({"samples": [[0.0, []]], "fps": 5}).encode()))
    store.start_analysis(pid, video["id"])
    store.set_analysis_state(pid, video["id"], status="done", progress=1, stats={"samples": 1}, team_map={"0": "home"})
    report = client.post("/api/reports", json={"name": "Report Frosinone", "team": "Frosinone",
                                               "matches": [{"project_id": pid, "label": "andata"},
                                                           {"project_id": "altragara", "label": "altra"}]}).json()
    return {"id": pid, "video": video, "video_path": video_path, "report": report}


def _export(client, pid: str, folder: Path) -> Path:
    folder.mkdir(exist_ok=True)
    r = client.post(f"/api/projects/{pid}/archive", json={"folder": str(folder)})
    assert r.status_code == 200, r.text
    return Path(r.json()["path"])


def _import(client, path: Path):
    return client.post("/api/projects/import-archive", json={"path": str(path)})


def _strip(rows: list[dict], *keys: str) -> list[dict]:
    return [{k: v for k, v in row.items() if k not in keys} for row in rows]


def test_round_trip_keeps_tags_proposals_montages_and_reports(client, media_dir, tmp_path):
    match = _match_with_work(client, media_dir, tmp_path)
    pid = match["id"]
    zip_path = _export(client, pid, tmp_path / "out")
    assert zip_path.name == "Gara - Frosinone – Sassuolo.zip"
    with zipfile.ZipFile(zip_path) as zf:
        names = set(zf.namelist())
        manifest = json.loads(zf.read(archive.MANIFEST))
    assert names == {archive.MANIFEST, "project.db", f"cache/analysis/{match['video']['id']}.json.gz",
                     f"report/{match['report']['id']}.json"}
    assert manifest["schema_version"] == db.SCHEMA_VERSION and manifest["videos"] == [{"file_name": "gara.mp4", "part": "ALTRO"}]
    assert not any(n.endswith((".mp4", ".jpg")) for n in names)   # never the videos, nor the card picture

    r = _import(client, zip_path)
    assert r.status_code == 201, r.text
    body = r.json()
    new = body["project"]
    assert new["id"] != pid and body["analyses"] == 1 and body["reports"] == 1 and body["missing_videos"] == 0
    old = client.get(f"/api/projects/{pid}").json()
    for key in ("name", "home_name", "away_name", "competition"):
        assert new[key] == old[key]
    assert _strip(new["videos"], "proxy_status") == _strip(old["videos"], "proxy_status")
    assert _strip(client.get(f"/api/projects/{new['id']}/events").json(), "updated_at") == \
        _strip(client.get(f"/api/projects/{pid}/events").json(), "updated_at")
    assert _strip(client.get(f"/api/projects/{new['id']}/sequences").json(), "updated_at") == \
        _strip(client.get(f"/api/projects/{pid}/sequences").json(), "updated_at")
    store = client.app.state.store
    vid = match["video"]["id"]
    assert store.analysis_path(new["id"], vid).read_bytes() == store.analysis_path(pid, vid).read_bytes()
    assert store.get_analysis(new["id"], vid)["team_map"] == {"0": "home"}
    # The report is copied with a new id; its link follows the new match, the other match stays as it was.
    reports = client.get("/api/reports").json()
    assert len(reports) == 2
    copy = next(client.get(f"/api/reports/{r['id']}").json() for r in reports if r["id"] != match["report"]["id"])
    assert [m["project_id"] for m in copy["matches"]] == [new["id"], "altragara"]
    assert copy["name"] == "Report Frosinone"
    assert match["video_path"].is_file()   # the original video is never touched
    assert not list(store.root.glob(".import-*"))


def test_missing_video_is_linked_again_with_the_same_id(client, media_dir, tmp_path):
    match = _match_with_work(client, media_dir, tmp_path)
    zip_path = _export(client, match["id"], tmp_path / "out")
    moved = tmp_path / "altrove.mp4"
    match["video_path"].rename(moved)
    new = _import(client, zip_path).json()
    assert new["missing_videos"] == 1
    video = new["project"]["videos"][0]
    assert video["missing"] and not video["ready"]
    r = client.post(f"/api/projects/{new['project']['id']}/videos/{video['id']}/relink", json={"path": str(moved)})
    assert r.status_code == 200, r.text
    assert r.json()["id"] == video["id"] and r.json()["ready"] and not r.json()["missing"]
    events = client.get(f"/api/projects/{new['project']['id']}/events").json()
    assert {e["video_id"] for e in events} == {video["id"]}
    bad = client.post(f"/api/projects/{new['project']['id']}/videos/{video['id']}/relink",
                      json={"path": str(tmp_path / "nessuno.mp4")})
    assert bad.status_code == 422


def test_running_work_is_not_carried_over(client, media_dir, tmp_path):
    match = _match_with_work(client, media_dir, tmp_path)
    store = client.app.state.store
    store.start_analysis(match["id"], match["video"]["id"])   # pending, as if interrupted
    new = _import(client, _export(client, match["id"], tmp_path / "out")).json()["project"]
    state = store.get_analysis(new["id"], match["video"]["id"])
    assert state["status"] == "error" and "importata" in state["error"]


def test_export_into_missing_folder_is_refused(client, media_dir, tmp_path):
    match = _match_with_work(client, media_dir, tmp_path)
    r = client.post(f"/api/projects/{match['id']}/archive", json={"folder": str(tmp_path / "nessuna")})
    assert r.status_code == 422 and "cartella" in r.json()["detail"]


def test_second_export_does_not_overwrite(client, media_dir, tmp_path):
    match = _match_with_work(client, media_dir, tmp_path)
    first = _export(client, match["id"], tmp_path / "out")
    second = _export(client, match["id"], tmp_path / "out")
    assert first != second and first.is_file() and second.name.endswith("(2).zip")
    assert not list((tmp_path / "out").glob("*.part"))


# -- tampered archives ---------------------------------------------------------

def _rewrite(src: Path, dst: Path, *, drop=(), add=None, change=None) -> Path:
    """A copy of the archive with members removed, added or changed."""
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w") as zout:
        for info in zin.infolist():
            if info.filename in drop:
                continue
            data = zin.read(info)
            if change and info.filename in change:
                data = change[info.filename](data)
            zout.writestr(info.filename, data)
        for name, data in (add or {}).items():
            zout.writestr(name, data)
    return dst


@pytest.fixture()
def exported(client, media_dir, tmp_path) -> Path:
    match = _match_with_work(client, media_dir, tmp_path)
    return _export(client, match["id"], tmp_path / "out")


def _refused(client, path: Path, words: str) -> None:
    before = {p["id"] for p in client.get("/api/projects").json()}
    r = _import(client, path)
    assert r.status_code == 422, r.text
    assert words in r.json()["detail"]
    assert {p["id"] for p in client.get("/api/projects").json()} == before
    assert not list(client.app.state.store.root.glob(".import-*"))   # nothing left half-imported


def test_path_leaving_the_folder_is_refused(client, exported, tmp_path):
    for i, name in enumerate(("../fuori.txt", "/etc/passwd", "cache/analysis/../../x.json.gz", "cache\\analysis\\a.json.gz")):
        _refused(client, _rewrite(exported, tmp_path / f"m{i}.zip", add={name: b"x"}), "Archivio non valido")
    assert not (tmp_path / "home" / "fuori.txt").exists()


def test_unknown_member_is_refused(client, exported, tmp_path):
    _refused(client, _rewrite(exported, tmp_path / "m.zip", add={"cache/proxy/a.mp4": b"x"}), "che una gara esportata non ha")


def test_newer_archive_or_schema_is_refused(client, exported, tmp_path):
    def bump(key):
        def change(data: bytes) -> bytes:
            manifest = json.loads(data)
            manifest[key] += 1
            return json.dumps(manifest).encode()
        return change
    for key in ("version", "schema_version"):
        _refused(client, _rewrite(exported, tmp_path / f"{key}.zip", change={archive.MANIFEST: bump(key)}),
                 "versione più nuova")


def test_newer_database_with_old_manifest_is_refused(client, exported, tmp_path):
    def newer(data: bytes) -> bytes:
        path = tmp_path / "x.db"
        path.write_bytes(data)
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE meta SET value=? WHERE key='schema_version'", (str(db.SCHEMA_VERSION + 1),))
        return path.read_bytes()
    _refused(client, _rewrite(exported, tmp_path / "m.zip", change={"project.db": newer}), "più recente")


def test_database_with_trigger_is_refused(client, exported, tmp_path):
    def trigger(data: bytes) -> bytes:
        path = tmp_path / "t.db"
        path.write_bytes(data)
        with sqlite3.connect(path) as conn:
            conn.execute("CREATE TRIGGER t AFTER UPDATE ON project BEGIN DELETE FROM event; END")
        return path.read_bytes()
    _refused(client, _rewrite(exported, tmp_path / "m.zip", change={"project.db": trigger}), "oggetti")


def test_broken_or_foreign_files_are_refused(client, exported, tmp_path):
    _refused(client, _rewrite(exported, tmp_path / "a.zip", drop=(archive.MANIFEST,)), "manca")
    _refused(client, _rewrite(exported, tmp_path / "b.zip", change={"project.db": lambda d: b"non un database" * 100}),
             "database")
    _refused(client, _rewrite(exported, tmp_path / "c.zip", change={archive.MANIFEST: lambda d: b'{"format": "altro"}'}),
             "non è una gara")
    not_zip = tmp_path / "d.zip"
    not_zip.write_bytes(b"PK no")
    _refused(client, not_zip, "zip")


def test_size_is_capped_on_what_is_really_read(client, exported, tmp_path, monkeypatch):
    monkeypatch.setattr(archive, "MAX_UNPACKED_BYTES", 2048)
    _refused(client, exported, "troppo grande")
