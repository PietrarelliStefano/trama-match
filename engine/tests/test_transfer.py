"""F8: export and import of a whole match (transfer.py, `docs/PROGETTAZIONE.md` §3.0b) and «Trova il file…»."""

from __future__ import annotations

import gzip
import json
import shutil
import sqlite3
import zipfile
from pathlib import Path

import pytest
from conftest import _make_video

from trama_match import transfer
from trama_match.reports import ReportStore
from trama_match.store import ProjectStore

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


@pytest.fixture(scope="module")
def other_video(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return _make_video(tmp_path_factory.mktemp("altro") / "altro.mp4", "-c:v", "libx264", "-pix_fmt", "yuv420p", seconds=6)


def _home(client) -> Path:
    return Path(client.get("/api/health").json()["home"])


def _seed(client, tmp_path: Path, media_dir: Path) -> dict:
    """A match with two videos, tags, a proposal, a montage, a finished pre-analysis and one halfway, a report, a logo."""
    home = _home(client)
    videos = tmp_path / "Video"
    videos.mkdir()
    for name in ("primo.mp4", "secondo.mp4"):
        shutil.copy(media_dir / "partita.mp4", videos / name)
    (home / "cache" / "loghi").mkdir(parents=True, exist_ok=True)
    (home / "cache" / "loghi" / "espn-101.png").write_bytes(PNG)
    (home / "cache" / "loghi" / "espn-202.png").write_bytes(PNG)
    project = client.post("/api/projects", json={"home_name": "Roma", "away_name": "Lazio", "match_date": "2026-11-30"}).json()
    pid = project["id"]
    first = client.post(f"/api/projects/{pid}/videos", json={"path": str(videos / "primo.mp4"), "part": "1T"}).json()
    second = client.post(f"/api/projects/{pid}/videos", json={"path": str(videos / "secondo.mp4"), "part": "2T"}).json()
    client.patch(f"/api/projects/{pid}/videos/{first['id']}", json={"kickoff_offset": 0.5})
    store = ProjectStore(home / "progetti")
    store.update_project(pid, {"home_logo": "espn-101.png"})   # as the ESPN import leaves it
    store.apply_events(pid, [
        {"id": "e1", "video_id": first["id"], "kind": "moment", "moment": "possesso", "owner": "home",
         "start": 0.2, "end": 1.4, "status": "confirmed", "note": "Uscita bassa"},
        {"id": "e2", "video_id": second["id"], "kind": "moment", "moment": "possesso", "owner": "away",
         "start": 0.1, "end": 0.9, "origin": "ai", "status": "proposed", "ai_score": 0.7, "ai_reason": "pressione"},
    ], [])
    store.create_sequence(pid, "Montaggio", {"version": 1, "items": [{"id": "i1", "video_id": first["id"], "start": 0, "end": 1}]})
    store.start_analysis(pid, first["id"])
    path = store.analysis_path(pid, first["id"])
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        json.dump({"version": 1, "samples": [{"t": 0.0, "objects": []}]}, fh)
    store.set_analysis_state(pid, first["id"], status="done", progress=1)
    store.start_analysis(pid, second["id"])   # still running when the match is exported: it does not come along
    report = ReportStore(home).save(None, {"name": "Roma", "team": "Roma", "logo": "espn-202.png",
                                           "matches": [{"project_id": pid}, {"project_id": "altragara1"}]})
    return {"pid": pid, "home": home, "videos": videos, "first": first, "second": second, "report": report, "store": store}


JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


def test_report_moments_travel_with_the_match(client, tmp_path, media_dir):
    """F10b: the pictures of a report's key moments go in the file and come back with the report."""
    seed = _seed(client, tmp_path, media_dir)
    home, pid, report = seed["home"], seed["pid"], seed["report"]
    reports = ReportStore(home)
    reports.put_file(report["id"], "moment-m1-fermo.jpg", JPEG)
    reports.put_file(report["id"], "moment-m1-campo.jpg", JPEG + b"campo")
    reports.add_moment(report["id"], {"id": "m1", "project_id": pid, "video_id": seed["first"]["id"], "t": 1.0, "title": "Costruzione bassa",
                                      "still": "moment-m1-fermo.jpg", "field": "moment-m1-campo.jpg"})
    path = _export(client, pid, tmp_path / "Esportate")
    with zipfile.ZipFile(path) as zf:
        assert sorted(n for n in zf.namelist() if "moment" in n) == ["report/1/moment-m1-campo.jpg", "report/1/moment-m1-fermo.jpg"]
    res = client.post("/api/projects/import", json={"path": str(path)})
    assert res.status_code == 201, res.text
    new_pid = res.json()["project"]["id"]
    copy = next(r for r in reports.list() if r["id"] != report["id"])
    doc = reports.get(copy["id"])
    assert [m["id"] for m in doc["moments"]] == ["m1"]
    assert doc["moments"][0]["project_id"] == new_pid
    assert reports.file_path(copy["id"], "moment-m1-campo.jpg").read_bytes() == JPEG + b"campo"


def test_report_clips_travel_with_the_match(client, tmp_path, media_dir):
    """R2: the explanations and pictures of the clips of a montage come back with the report, linked to the new match."""
    seed = _seed(client, tmp_path, media_dir)
    home, pid, report = seed["home"], seed["pid"], seed["report"]
    reports = ReportStore(home)
    reports.save(report["id"], {**reports.get(report["id"]), "clip_links": [{"project_id": pid, "sequence_id": "abc123"}]})
    reports.set_clip_note(report["id"], "abc123:item1", "Perché la costruzione funziona", "Cosa fare")
    reports.set_clip_image(report["id"], "abc123:item1", JPEG + b"clip")
    name = reports.get(report["id"])["clip_images"]["abc123:item1"]
    path = _export(client, pid, tmp_path / "Esportate")
    with zipfile.ZipFile(path) as zf:
        assert f"report/1/{name}" in zf.namelist()
    res = client.post("/api/projects/import", json={"path": str(path)})
    assert res.status_code == 201, res.text
    new_pid = res.json()["project"]["id"]
    copy = reports.get(next(r for r in reports.list() if r["id"] != report["id"])["id"])
    assert copy["clip_links"] == [{"project_id": new_pid, "sequence_id": "abc123"}]
    assert copy["clip_notes"]["abc123:item1"]["explanation"] == "Perché la costruzione funziona"
    assert reports.file_path(copy["id"], name).read_bytes() == JPEG + b"clip"


def _export(client, pid: str, folder: Path) -> Path:
    res = client.post(f"/api/projects/{pid}/export", json={"folder": str(folder)})
    assert res.status_code == 200, res.text
    return Path(res.json()["path"])


def test_round_trip_and_find_the_file(client, tmp_path, media_dir, other_video):
    seed = _seed(client, tmp_path, media_dir)
    pid, home, store = seed["pid"], seed["home"], seed["store"]
    out = tmp_path / "Scrivania"
    out.mkdir()
    archive = _export(client, pid, out)
    assert archive.name == "Gara Roma–Lazio 30-11-2026.zip"
    assert not list(out.glob("*.part.zip"))
    with zipfile.ZipFile(archive) as zf:
        names = set(zf.namelist())
    assert names == {"manifest.json", "project.db", f"cache/analysis/{seed['first']['id']}.json.gz",
                     "report/1/report.json", "loghi/espn-101.png", "loghi/espn-202.png"}
    assert _export(client, pid, out).name == "Gara Roma–Lazio 30-11-2026 (2).zip"   # never over an existing file

    # Another computer: the videos are somewhere else, the logos are not there.
    moved = tmp_path / "Spostati"
    seed["videos"].rename(moved)
    shutil.rmtree(home / "cache" / "loghi")
    res = client.post("/api/projects/import", json={"path": str(archive)})
    assert res.status_code == 201, res.text
    body = res.json()
    copy = body["project"]
    assert copy["id"] != pid
    assert copy["name"] == "Roma – Lazio (copia)"   # the original is still in the list
    assert body["reports"] == 1 and body["missing_videos"] == 2
    assert [v["id"] for v in copy["videos"]] == [seed["first"]["id"], seed["second"]["id"]]
    assert all(v["missing"] for v in copy["videos"])
    assert copy["videos"][0]["kickoff_offset"] == 0.5
    assert copy["home_logo"] == "espn-101.png"
    assert (home / "cache" / "loghi" / "espn-101.png").read_bytes() == PNG

    def plain(events):
        return sorted(({k: v for k, v in e.items()} for e in events), key=lambda e: e["id"])
    assert plain(store.list_events(copy["id"])) == plain(store.list_events(pid))
    assert [s["doc"] for s in store.list_sequences(copy["id"])] == [s["doc"] for s in store.list_sequences(pid)]
    assert store.get_analysis(copy["id"], seed["first"]["id"]) == store.get_analysis(pid, seed["first"]["id"])
    assert store.get_analysis(copy["id"], seed["second"]["id"]) is None
    reports = ReportStore(home)
    docs = [reports.get(r["id"]) for r in reports.list()]
    assert len(docs) == 2
    new = next(d for d in docs if d["id"] != seed["report"]["id"])
    assert [m["project_id"] for m in new["matches"]] == [copy["id"], "altragara1"]
    listed = {p["id"]: p for p in client.get("/api/projects").json()}
    assert listed[copy["id"]]["work"]["reports"] == 1 and listed[pid]["work"]["reports"] == 1

    # «Trova il file…»: a video of another length is refused, the right one brings its sibling along.
    first_id = seed["first"]["id"]
    wrong = client.post(f"/api/projects/{copy['id']}/videos/{first_id}/relink", json={"path": str(other_video)})
    assert wrong.status_code == 422
    assert "dura 0:06, quello della gara 0:02" in wrong.json()["detail"]
    found = client.post(f"/api/projects/{copy['id']}/videos/{first_id}/relink", json={"path": str(moved / "primo.mp4")})
    assert found.status_code == 200, found.text
    assert [v["id"] for v in found.json()["relinked"]] == [first_id, seed["second"]["id"]]
    again = client.get(f"/api/projects/{copy['id']}").json()
    assert not any(v["missing"] for v in again["videos"])
    assert again["videos"][0]["kickoff_offset"] == 0.5
    assert len(store.list_events(copy["id"])) == 2   # everything still attached


def test_name_without_date_and_odd_characters():
    assert transfer.archive_name({"home_name": "A/C: Milan", "away_name": "Inter", "match_date": ""}) == "Gara A C Milan–Inter.zip"


def test_export_folder_problems(client, tmp_path):
    pid = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()["id"]
    res = client.post(f"/api/projects/{pid}/export", json={"folder": str(tmp_path / "manca" / "anche")})
    assert res.status_code == 422 and "non esiste" in res.json()["detail"]
    assert client.post(f"/api/projects/{pid}/export", json={"folder": "relativa"}).status_code == 422


def test_match_without_videos_round_trip(client, tmp_path):
    pid = client.post("/api/projects", json={"home_name": "Solo", "away_name": "Nomi"}).json()["id"]
    archive = _export(client, pid, tmp_path)
    client.delete(f"/api/projects/{pid}")
    res = client.post("/api/projects/import", json={"path": str(archive)})
    assert res.status_code == 201
    assert res.json()["project"]["name"] == "Solo – Nomi"   # no copy left: the same name
    assert res.json()["missing_videos"] == 0


# -- tampered archives: refused, nothing left on disk --------------------------------------------


@pytest.fixture()
def good(client, tmp_path) -> tuple[Path, Path]:
    pid = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()["id"]
    return _export(client, pid, tmp_path), _home(client)


def _rebuild(src: Path, dst: Path, *, drop=(), add=(), replace=None) -> Path:
    replace = replace or {}
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w") as zout:
        for info in zin.infolist():
            if info.filename in drop:
                continue
            zout.writestr(info.filename, replace.get(info.filename, zin.read(info.filename)), zipfile.ZIP_DEFLATED)
        for item in add:
            if isinstance(item, zipfile.ZipInfo):
                zout.writestr(item, b"bersaglio")
            else:
                zout.writestr(item[0], item[1], zipfile.ZIP_DEFLATED)
    return dst


def _manifest(src: Path, **changes) -> bytes:
    with zipfile.ZipFile(src) as zf:
        data = json.loads(zf.read("manifest.json"))
    data.update(changes)
    return json.dumps(data).encode()


def _link() -> zipfile.ZipInfo:
    info = zipfile.ZipInfo("loghi/espn-7.png")
    info.external_attr = (0o120777 << 16)
    return info


def _newer_db(src: Path, tmp_path: Path) -> bytes:
    with zipfile.ZipFile(src) as zf:
        (tmp_path / "db").write_bytes(zf.read("project.db"))
    with sqlite3.connect(tmp_path / "db") as conn:
        conn.execute("UPDATE meta SET value='999' WHERE key='schema_version'")
    conn.close()
    return (tmp_path / "db").read_bytes()


CASES = {
    "nome fuori elenco": (lambda src, tmp: {"add": [("altro.txt", b"x")]}, "file inatteso"),
    "risalita": (lambda src, tmp: {"add": [("../fuori.json", b"x")]}, "percorso non ammesso"),
    "percorso assoluto": (lambda src, tmp: {"add": [("/etc/fuori.json", b"x")]}, "percorso non ammesso"),
    "collegamento": (lambda src, tmp: {"add": [_link()]}, "collegamento"),
    "formato più nuovo": (lambda src, tmp: {"replace": {"manifest.json": _manifest(src, version=99)}}, "più recente"),
    "schema più nuovo nel manifest": (lambda src, tmp: {"replace": {"manifest.json": _manifest(src, schema_version=999)}}, "più recente"),
    "schema più nuovo nel database": (lambda src, tmp: {"replace": {"project.db": _newer_db(src, tmp)}}, "più recente"),
    "database rovinato": (lambda src, tmp: {"replace": {"project.db": b"SQLite format 3\x00" + b"\x13" * 4000}}, "rovinato"),
    "non è una gara": (lambda src, tmp: {"replace": {"manifest.json": b'{"format": "altro"}'}}, "non è una gara"),
    "senza database": (lambda src, tmp: {"drop": ["project.db"]}, "non è una gara"),
    "pre-analisi senza gara": (lambda src, tmp: {"add": [("cache/analysis/abc123.json.gz", gzip.compress(b"{}"))]}, "pre-analisi"),
    "logo che non è un'immagine": (lambda src, tmp: {"add": [("loghi/espn-9.png", b"<svg/>")]}, "PNG"),
    "immagine di un momento che non è un JPEG": (lambda src, tmp: {"add": [("report/1/moment-ab1-fermo.jpg", b"<svg/>")]}, "non è valida"),
    "immagine di un report con un nome fuori elenco": (lambda src, tmp: {"add": [("report/1/moment-ab1-altro.jpg", JPEG)]}, "file inatteso"),
    "immagine fuori dalla cartella del report": (lambda src, tmp: {"add": [("report/moment-ab1-fermo.jpg", JPEG)]}, "file inatteso"),
    "immagine di una clip che non è un JPEG": (lambda src, tmp: {"add": [("report/1/clip-0123456789ab.jpg", b"<svg/>")]}, "non è valida"),
    "immagine di una clip con un nome fuori elenco": (lambda src, tmp: {"add": [("report/1/clip-0123.jpg", JPEG)]}, "file inatteso"),
}


@pytest.mark.parametrize("case", list(CASES))
def test_tampered_archive_is_refused(client, good, tmp_path, case):
    src, home = good
    make, message = CASES[case]
    bad = _rebuild(src, tmp_path / "manomesso.zip", **make(src, tmp_path))
    before = sorted(p.name for p in (home / "progetti").iterdir())
    res = client.post("/api/projects/import", json={"path": str(bad)})
    assert res.status_code == 422, res.text
    assert message in res.json()["detail"]
    assert sorted(p.name for p in (home / "progetti").iterdir()) == before
    assert not [p for p in home.iterdir() if p.name.startswith(".importa-")]


def test_too_big_once_unpacked(client, good, tmp_path, monkeypatch):
    src, home = good
    monkeypatch.setattr(transfer, "MAX_TOTAL", 1000)
    res = client.post("/api/projects/import", json={"path": str(src)})
    assert res.status_code == 422 and "troppo grande" in res.json()["detail"]
    assert not [p for p in home.iterdir() if p.name.startswith(".importa-")]


def test_compression_bomb(client, good, tmp_path):
    src, _ = good
    bomb = _rebuild(src, tmp_path / "bomba.zip", add=[("report/1/report.json", b" " * (8 * 1024 * 1024))])
    res = client.post("/api/projects/import", json={"path": str(bomb)})
    assert res.status_code == 422 and "sospetto" in res.json()["detail"]


def test_not_a_zip(client, tmp_path):
    (tmp_path / "finto.zip").write_text("ciao")
    res = client.post("/api/projects/import", json={"path": str(tmp_path / "finto.zip")})
    assert res.status_code == 422 and "non è una gara" in res.json()["detail"]
    assert client.post("/api/projects/import", json={"path": str(tmp_path / "manca.zip")}).status_code == 422
