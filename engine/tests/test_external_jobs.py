"""Imports of outside data as background jobs, streaming of Metrica tracking, the StatsBomb sample.

Fixtures in fixtures/external/ are excerpts of open data: Metrica Sports sample game 3
(github.com/metrica-sports/sample-data: metadata and 400 lines of tracking, across the
change of player set and the start of the 2nd half) and StatsBomb open data, Euro 2024
final (github.com/statsbomb/open-data: lineups and 286 events).
Network tests run only with TRAMA_MATCH_NETWORK_TESTS=1.
"""

from __future__ import annotations

import gzip
import json
import os
import threading
from pathlib import Path

import pytest

from conftest import wait_for
from trama_match import media
from trama_match.external import convert, imports, samples
from trama_match.external import load as L
from trama_match.external.importer import import_match
from trama_match.jobs import JobRunner
from trama_match.store import ProjectStore

FIX = Path(__file__).parent / "fixtures" / "external"
METRICA = {"metadata": FIX / "metrica_metadata.xml", "tracking": FIX / "metrica_tracking.txt"}
STATSBOMB = {"events": FIX / "statsbomb_events.json", "lineup": FIX / "statsbomb_lineup.json"}
network = pytest.mark.skipif(os.environ.get("TRAMA_MATCH_NETWORK_TESTS") != "1", reason="serve Internet (TRAMA_MATCH_NETWORK_TESTS=1)")


def _project(tmp_path: Path, media_dir: Path, second_half: float = 5.0):
    store = ProjectStore(tmp_path / "progetti")
    project = store.create_project({"home_name": "A", "away_name": "B"})
    path = media_dir / "partita.mp4"
    video = store.add_video(project["id"], path, "ALTRO", media.probe(path))
    store.update_video(project["id"], video["id"], {"kickoff_offset": 1.0, "second_half": second_half})
    return store, project["id"], video["id"]


# -- reading ---------------------------------------------------------------------------------------

def test_metrica_tracking_is_streamed_like_kloppy_reads_it():
    streamed = L.load("metrica_epts", METRICA)
    tracking, _ = L._read("metrica_epts", METRICA)          # kloppy's own loader, whole
    _, ids, _, _ = L._players(tracking.metadata)
    whole = L._frames(tracking, ids)
    assert len(streamed.frames) == len(whole) == 80 and {f.period for f in whole} == {1, 2}
    for a, b in zip(streamed.frames, whole):
        assert (a.period, a.t) == (b.period, b.t)
        assert sorted(p[0] for p in a.players) == sorted(p[0] for p in b.players)
        for (_, ax, ay), (_, bx, by) in zip(sorted(a.players), sorted(b.players)):
            assert abs(ax - bx) <= 0.011 and abs(ay - by) <= 0.011
    # Turned so that the home team attacks right in the 1st half (its keeper on the left), then changes ends.
    keeper = next(t for t, p in streamed.players.items() if p.team == "home" and p.keeper)
    x1 = next(x for track, x, _ in streamed.frames[0].players if track == keeper)
    x2 = next(x for track, x, _ in streamed.frames[-1].players if track == keeper)
    assert x1 < 30 and x2 > 75
    assert streamed.period_lengths[1] == pytest.approx(2786.4) and not any(p.starter for p in streamed.players.values())


def test_reading_reports_progress_and_can_be_stopped():
    seen: list[float] = []
    L.load("metrica_epts", METRICA, progress=seen.append)
    assert seen[-1] == 1.0 and seen == sorted(seen)

    def stop(value: float) -> None:
        raise imports.ImportCancelled()

    with pytest.raises(imports.ImportCancelled):
        L.load("metrica_epts", METRICA, progress=stop)


def test_statsbomb_events_with_names_and_numbers():
    m = L.load("statsbomb", STATSBOMB)
    assert (m.home_name, m.away_name, m.frames) == ("Spain", "England", [])
    codes = {e.code for e in m.events}
    assert {"tiro", "gol", "calcio_inizio"} <= codes
    goals = [e for e in m.events if e.code == "gol"]
    assert [(e.period, e.team) for e in goals] == [(2, "home"), (2, "away"), (2, "home")]
    # 2nd half: Spain attacks left, so its goals are near x = 0.
    assert goals[0].x < 20 and goals[1].x > 85
    assert sum(p.starter for p in m.players.values()) == 22
    assert set(m.period_lengths) == {1, 2}
    assert {p.name for p in m.players.values()} >= {"Álvaro Morata", "Joselu", "Unai Simón"}   # as they are known


# -- writing ---------------------------------------------------------------------------------------

def test_streamed_documents_match_the_whole_ones(tmp_path: Path):
    from trama_match.vision import pipeline

    m = L.load("metrica_epts", METRICA)
    starts = {1: ("v", 2.0), 2: ("v", 2800.0)}
    whole = convert.analysis_documents(m, starts)["v"]
    out = convert.write_analysis(m, starts, lambda video: tmp_path / f"{video}.json.gz")
    with gzip.open(out["v"]["path"], "rt") as fh:
        assert json.load(fh) == json.loads(json.dumps(whole))
    assert out["v"]["stats"] == pipeline.summary(whole) and out["v"]["samples"] == 80


def test_a_stopped_write_leaves_no_file(tmp_path: Path):
    m = L.load("metrica_epts", METRICA)
    m.frames = m.frames * 20            # enough samples for a progress call

    def stop(value: float) -> None:
        raise imports.ImportCancelled()

    with pytest.raises(imports.ImportCancelled):
        convert.write_analysis(m, {1: ("v", 0.0), 2: ("v", 3000.0)}, lambda video: tmp_path / "v.json.gz", stop)
    assert not list(tmp_path.iterdir())


def test_the_same_import_twice_rewrites_its_tags(tmp_path: Path, media_dir: Path):
    store, pid, _ = _project(tmp_path, media_dir)
    m = L.load("statsbomb", STATSBOMB)
    first = import_match(store, pid, "statsbomb", {}, events="confirmed", match=m, seed="job1")
    again = import_match(store, pid, "statsbomb", {}, events="confirmed", match=m, seed="job1")
    assert first["tags"] == again["tags"] == len(store.list_events(pid)) > 0
    starters = [p for p in store.list_players(pid) if p["starter"]]
    assert len(starters) == 22
    # Positions and formations for the lineup graphic, as ESPN would give them.
    spain = {p["number"]: (p["pos"], p["role"]) for p in starters if p["team"] == "home"}
    assert spain[23] == ("G", "P") and spain[14] == ("CD-L", "D") and spain[7] == ("ST", "A")
    project = store.get_project(pid)
    assert (project["home_formation"], project["away_formation"]) == ("4-2-3-1", "4-2-3-1")


# -- the job ---------------------------------------------------------------------------------------

def test_import_job_through_the_api(client, media_dir: Path):
    pid = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()["id"]
    video = client.post(f"/api/projects/{pid}/videos", json={"path": str(media_dir / "partita.mp4"), "part": "ALTRO"}).json()
    body = {"provider": "metrica_epts", "files": {k: str(v) for k, v in METRICA.items()}, "events": "proposed"}
    # Without the kickoff mark it is refused before any job exists.
    refused = client.post(f"/api/projects/{pid}/external/import", json=body)
    assert refused.status_code == 422 and "calcio d'inizio" in refused.json()["detail"]
    assert client.get(f"/api/projects/{pid}/external/jobs").json() == []
    client.patch(f"/api/projects/{pid}/videos/{video['id']}", json={"kickoff_offset": 1.0, "second_half": 2800.0})
    res = client.post(f"/api/projects/{pid}/external/import", json=body)
    assert res.status_code == 202 and res.json()["status"] in ("pending", "running", "done")
    job_id = res.json()["id"]
    job = wait_for(lambda: (j := client.get(f"/api/projects/{pid}/external/jobs/{job_id}").json())["status"] == "done" and j)
    assert job["summary"]["samples"] == 80 and job["summary"]["videos"] == 1 and job["progress"] == 1
    assert job["label"] == "Metrica Sports (EPTS)" and job["finished_at"]
    analysis = client.get(f"/api/projects/{pid}/videos/{video['id']}/analysis").json()
    assert analysis["status"] == "done" and analysis["stats"]["samples"] == 80
    assert not list((Path(client.app.state.store.analysis_path(pid, video["id"])).parent).glob("*.tmp"))
    # Missing files: refused at once, in Italian.
    bad = client.post(f"/api/projects/{pid}/external/import", json={"provider": "metrica_epts", "files": {"metadata": "/non/esiste.xml"}})
    assert bad.status_code == 422 and "Mancano i file" in bad.json()["detail"]


def test_a_failing_import_reports_the_error(client, media_dir: Path, tmp_path: Path):
    pid = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()["id"]
    video = client.post(f"/api/projects/{pid}/videos", json={"path": str(media_dir / "partita.mp4"), "part": "ALTRO"}).json()
    client.patch(f"/api/projects/{pid}/videos/{video['id']}", json={"kickoff_offset": 1.0, "second_half": 2900.0})
    broken = tmp_path / "eventi.json"
    broken.write_text("non è json")
    body = {"provider": "statsbomb", "files": {"events": str(broken), "lineup": str(STATSBOMB["lineup"])}}
    job_id = client.post(f"/api/projects/{pid}/external/import", json=body).json()["id"]
    job = wait_for(lambda: (j := client.get(f"/api/projects/{pid}/external/jobs/{job_id}").json())["status"] == "error" and j)
    assert job["error"].startswith("I file non sono leggibili come dati StatsBomb")
    # «Riprova»: the same request as a new job (here with the file fixed).
    broken.write_text(STATSBOMB["events"].read_text())
    again = client.post(f"/api/projects/{pid}/external/jobs/{job_id}/retry").json()
    assert again["id"] != job_id and again["request"] == job["request"]
    done = wait_for(lambda: (j := client.get(f"/api/projects/{pid}/external/jobs/{again['id']}").json())["status"] == "done" and j)
    assert done["summary"]["tags"] > 0
    assert [j["id"] for j in client.get(f"/api/projects/{pid}/external/jobs").json()][:2] == [again["id"], job_id]


def _blocking_runner(store: ProjectStore, monkeypatch, gate: threading.Event, started: threading.Event):
    """A runner whose import waits on `gate`, calling the job's check while it waits."""
    real = imports.run

    def slow(store_, home, project_id, job_id, check):
        started.set()
        while not gate.wait(0.05):
            check()
        return real(store_, home, project_id, job_id, check)

    monkeypatch.setattr(imports, "run", slow)
    return JobRunner(store, store.root.parent)


def test_cancel_a_running_import(tmp_path: Path, media_dir: Path, monkeypatch):
    store, pid, _ = _project(tmp_path, media_dir)
    gate, started = threading.Event(), threading.Event()
    runner = _blocking_runner(store, monkeypatch, gate, started)
    job = imports.create(store, pid, "files", {"provider": "metrica_epts", "files": {k: str(v) for k, v in METRICA.items()}}, "x")
    runner.enqueue_import(pid, job["id"])
    assert started.wait(5)
    assert runner.cancel_import(pid, job["id"])
    done = wait_for(lambda: (j := imports.get(store, pid, job["id"]))["status"] == "cancelled" and j, timeout=5)
    assert done["error"] == "Importazione annullata." and store.list_events(pid) == []
    assert not runner.cancel_import(pid, job["id"])
    runner.shutdown()


def test_an_import_interrupted_by_closing_starts_again(tmp_path: Path, media_dir: Path, monkeypatch):
    store, pid, video_id = _project(tmp_path, media_dir, second_half=2800.0)
    gate, started = threading.Event(), threading.Event()
    runner = _blocking_runner(store, monkeypatch, gate, started)
    job = imports.create(store, pid, "files", {"provider": "metrica_epts", "files": {k: str(v) for k, v in METRICA.items()}}, "x")
    runner.enqueue_import(pid, job["id"])
    assert started.wait(5)
    runner.shutdown()
    assert imports.get(store, pid, job["id"])["status"] in ("pending", "running")   # left as it was, not an error
    assert imports.interrupted(store) == [(pid, job["id"])]
    gate.set()
    again = JobRunner(store, store.root.parent)
    again.resume()
    done = wait_for(lambda: (j := imports.get(store, pid, job["id"]))["status"] == "done" and j)
    assert done["summary"]["samples"] == 80 and store.get_analysis(pid, video_id)["status"] == "done"
    again.shutdown()


def test_sample_project_is_created_at_once_and_filled_by_the_job(client, monkeypatch):
    monkeypatch.setattr(samples, "download", lambda sample, home, progress=None: dict(STATSBOMB))
    res = client.post("/api/external/samples/statsbomb_euro2024")
    assert res.status_code == 201
    project, job = res.json()["project"], res.json()["job"]
    assert project["home_name"] == "Spagna" and job["kind"] == "sample"
    done = wait_for(lambda: (j := client.get(f"/api/projects/{project['id']}/external/jobs/{job['id']}").json())["status"] in ("done", "error") and j)
    assert done["status"] == "done", done["error"]
    assert done["summary"]["tags"] > 0 and done["summary"]["videos"] == 0
    full = client.get(f"/api/projects/{project['id']}").json()
    assert len(full["videos"]) == 1 and full["videos"][0]["second_half"] > 2700
    events = client.get(f"/api/projects/{project['id']}/events").json()
    assert events and {e["status"] for e in events} == {"confirmed"} and {e["origin"] for e in events} == {"import"}
    goals = [e for e in events if e["code"] == "gol"]
    assert len(goals) == 3 and all(e["players"] for e in goals)
    samples_list = client.get("/api/external/providers").json()["samples"]
    assert {s["id"] for s in samples_list} == {"metrica3", "statsbomb_euro2024"} and all(s["description"] for s in samples_list)


@network
@pytest.mark.parametrize("sample", ["statsbomb_euro2024", "metrica3"])
def test_sample_matches_from_the_internet(tmp_path: Path, sample: str):
    store = ProjectStore(tmp_path / "progetti")
    store.root.mkdir(parents=True, exist_ok=True)
    out = samples.create_sample_project(store, tmp_path, sample)
    assert out["summary"]["tags"] > 100
    if sample == "metrica3":
        assert out["summary"]["samples"] > 28000
