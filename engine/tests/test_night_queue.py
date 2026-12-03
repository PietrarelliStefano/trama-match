"""F7: the night queue of several matches (night_queue.py, `docs/PROGETTAZIONE.md` §3.0ter)."""

from __future__ import annotations

import base64
import json
import shutil
import threading
from pathlib import Path

import pytest
from conftest import wait_for
from fastapi.testclient import TestClient
from test_export import red_png

from trama_match import night_queue
from trama_match.api.app import create_app
from trama_match.config import Settings
from trama_match.jobs import JobRunner

REAL_KEEPAWAKE = night_queue.Keepawake   # the autouse fixture below replaces it in every test


@pytest.fixture()
def fake_analysis(monkeypatch):
    """Pre-analyses without models: each records its turn; a video named `rotto` fails."""
    order: list[str] = []
    gate: dict[str, threading.Event] = {}

    def run(self, project_id, video_id):
        try:
            video = self.store.get_video(project_id, video_id)
            order.append(video["file_name"])
            if video["file_name"] in gate:
                gate[video["file_name"]].wait(10)
            self.store.set_analysis_state(project_id, video_id, status="running", progress=0.5)
            if video["file_name"].startswith("rotto"):
                self.store.set_analysis_state(project_id, video_id, status="error", error="Calibrazione impossibile")
            else:
                self.store.set_analysis_state(project_id, video_id, status="done", progress=1, stats={}, team_map={})
        finally:
            with self._lock:
                self._analyses.discard((project_id, video_id))

    monkeypatch.setattr(JobRunner, "_run_analysis", run)
    monkeypatch.setattr(JobRunner, "models_installed", lambda self: True)
    return {"order": order, "gate": gate}


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    """No real `caffeinate`; autouse so it is in place before the app is created."""
    calls = []

    class Fake:
        active = False

        def start(self):
            calls.append("start")
            Fake.active = True

        def stop(self):
            if Fake.active:
                calls.append("stop")
            Fake.active = False

    monkeypatch.setattr(night_queue, "Keepawake", Fake)
    return calls


def _match(client, media_dir: Path, tmp_path: Path, name: str, file: str = "partita.mp4") -> tuple[str, str]:
    path = tmp_path / "video" / f"{name}{Path(file).suffix}"
    path.parent.mkdir(exist_ok=True)
    shutil.copy(media_dir / file, path)
    pid = client.post("/api/projects", json={"home_name": name, "away_name": "Ospite"}).json()["id"]
    vid = client.post(f"/api/projects/{pid}/videos", json={"path": str(path)}).json()["id"]
    return pid, vid


def _add(client, pid: str, kind: str, target: str) -> dict:
    r = client.post("/api/queue/items", json={"project_id": pid, "kind": kind, "target": target})
    assert r.status_code == 201, r.text
    return r.json()


def _finished(client) -> dict:
    return wait_for(lambda: (s := client.get("/api/queue").json())["run"]["state"] == "idle" and s, 60)


def test_three_matches_in_order_one_failure_does_not_stop_the_others(client, media_dir, tmp_path, fake_analysis, no_sleep):
    a = _match(client, media_dir, tmp_path, "uno")
    b = _match(client, media_dir, tmp_path, "rotto")
    c = _match(client, media_dir, tmp_path, "tre")
    d = _match(client, media_dir, tmp_path, "sparito")
    (tmp_path / "video" / "sparito.mp4").unlink()   # the file is gone: skipped and said
    for pid, vid in (c, a, b, d):
        _add(client, pid, "analysis", vid)
    state = client.get("/api/queue").json()
    # Ordered as the analyst wants: uno, rotto, sparito, tre.
    ids = {i["label"]: i["id"] for i in state["items"]}
    r = client.put("/api/queue/order", json={"ids": [ids["uno.mp4"], ids["rotto.mp4"], ids["sparito.mp4"], ids["tre.mp4"]]})
    assert r.status_code == 200
    assert client.post("/api/queue/start").status_code == 200
    done = _finished(client)
    assert fake_analysis["order"] == ["uno.mp4", "rotto.mp4", "tre.mp4"]
    status = {i["label"]: (i["status"], i["error"]) for i in done["items"]}
    assert status == {"uno.mp4": ("done", ""), "rotto.mp4": ("error", "Calibrazione impossibile"),
                      "sparito.mp4": ("skipped", f"Video non trovato: {tmp_path / 'video' / 'sparito.mp4'}"),
                      "tre.mp4": ("done", "")}
    summary = done["summary"]
    assert (summary["done"], summary["error"], summary["skipped"], summary["waiting"]) == (2, 1, 1, 0)
    assert summary["started_at"] and summary["finished_at"] and summary["seconds"] is not None
    assert all(i["seconds"] is not None for i in done["items"] if i["status"] != "skipped" or i["started_at"])
    assert {i["project_name"] for i in done["items"]} == {"uno – Ospite", "rotto – Ospite", "tre – Ospite", "sparito – Ospite"}
    assert client.app.state.store.get_analysis(c[0], c[1])["status"] == "done"   # the state stays in the match
    assert no_sleep == ["start", "stop"]   # the Mac stays awake only while the queue works
    assert done["run"]["seen"] is False
    assert client.post("/api/queue/seen").json()["run"]["seen"] is True
    assert client.post("/api/queue/clear").json()["items"] == []


def test_models_missing_keeps_the_analysis_in_the_queue(client, media_dir, tmp_path, fake_analysis, no_sleep, monkeypatch):
    monkeypatch.setattr(JobRunner, "models_installed", lambda self: False)
    a = _match(client, media_dir, tmp_path, "uno")
    p = _match(client, media_dir, tmp_path, "vecchio", "vecchio.avi")
    _add(client, *a[:1], "analysis", a[1])
    _add(client, p[0], "proxy", p[1])
    client.post("/api/queue/start")
    done = _finished(client)
    by_kind = {i["kind"]: i for i in done["items"]}
    assert by_kind["analysis"]["status"] == "waiting" and "Modelli AI non installati" in by_kind["analysis"]["note"]
    assert by_kind["proxy"]["status"] == "done"
    assert client.app.state.store.get_video(p[0], p[1])["proxy_status"] == "done"
    assert done["summary"]["waiting"] == 1 and done["summary"]["done"] == 1


def test_add_twice_is_once_and_bad_requests_are_refused(client, media_dir, tmp_path, no_sleep):
    pid, vid = _match(client, media_dir, tmp_path, "uno")
    _add(client, pid, "analysis", vid)
    _add(client, pid, "analysis", vid)
    assert len(client.get("/api/queue").json()["items"]) == 1
    assert client.post("/api/queue/items", json={"project_id": pid, "kind": "proxy", "target": vid}).status_code == 409   # plays already
    assert client.post("/api/queue/items", json={"project_id": pid, "kind": "analysis", "target": "nessuno"}).status_code == 404
    assert client.post("/api/queue/items", json={"project_id": "nessuna", "kind": "analysis", "target": vid}).status_code == 404
    assert client.put("/api/queue/order", json={"ids": []}).status_code == 409
    item = client.get("/api/queue").json()["items"][0]
    assert client.delete(f"/api/queue/items/{item['id']}").json()["items"] == []
    assert client.post("/api/queue/start").status_code == 409   # empty


def test_queued_export_waits_for_the_queue_then_runs(client, media_dir, tmp_path, no_sleep):
    pid, vid = _match(client, media_dir, tmp_path, "uno")
    body = {"name": "Notte", "mode": "sequence", "folder": str(tmp_path / "Export"), "queue": True,
            "output": {"width": 320, "height": 180, "quality": "media"},
            "items": [{"kind": "clip", "video_id": vid, "src_in": 0, "src_out": 1,
                       "overlays": [{"start": 0, "end": 0.5, "file": "g1.png"}]}],
            "files": {"g1.png": base64.b64encode(red_png()).decode()}}
    job = client.post(f"/api/projects/{pid}/exports", json=body).json()
    assert job["status"] == "queued"
    state = client.get("/api/queue").json()
    assert [(i["kind"], i["label"]) for i in state["items"]] == [("export", "Notte")]
    assert not (tmp_path / "Export").exists() or not list((tmp_path / "Export").iterdir())
    client.post("/api/queue/start")
    _finished(client)
    done = client.get(f"/api/projects/{pid}/exports").json()[0]
    assert done["status"] == "done", done["error"]
    assert Path(done["outputs"][0]).is_file()


def test_cancelling_a_queued_export_takes_it_out(client, media_dir, tmp_path, no_sleep):
    pid, vid = _match(client, media_dir, tmp_path, "uno")
    body = {"name": "Notte", "mode": "sequence", "folder": str(tmp_path / "Export"), "queue": True,
            "output": {"width": 320, "height": 180}, "items": [{"kind": "clip", "video_id": vid, "src_in": 0, "src_out": 1}]}
    job = client.post(f"/api/projects/{pid}/exports", json=body).json()
    r = client.post(f"/api/projects/{pid}/exports/{job['id']}/cancel")
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert client.get("/api/queue").json()["items"] == []


def test_disk_almost_full_stops_the_queue(client, media_dir, tmp_path, fake_analysis, no_sleep):
    pid, vid = _match(client, media_dir, tmp_path, "uno")
    _add(client, pid, "analysis", vid)
    client.app.state.jobs.queue._free = lambda path: 10
    client.post("/api/queue/start")
    done = _finished(client)
    assert fake_analysis["order"] == []
    assert done["items"][0]["status"] == "waiting"
    assert "Spazio su disco" in done["summary"]["stopped"]


def test_stop_lets_the_current_job_finish_and_starts_nothing_else(client, media_dir, tmp_path, fake_analysis, no_sleep):
    a = _match(client, media_dir, tmp_path, "uno")
    b = _match(client, media_dir, tmp_path, "due")
    gate = fake_analysis["gate"]["uno.mp4"] = threading.Event()
    _add(client, a[0], "analysis", a[1])
    _add(client, b[0], "analysis", b[1])
    client.post("/api/queue/start")
    wait_for(lambda: fake_analysis["order"] == ["uno.mp4"])
    assert client.post("/api/queue/stop").json()["run"]["state"] == "stopping"
    gate.set()
    done = _finished(client)
    assert fake_analysis["order"] == ["uno.mp4"]
    assert [i["status"] for i in done["items"]] == ["done", "waiting"]
    assert done["summary"]["stopped"] == "Fermata dall'analista."


def test_closing_halfway_starts_again_from_the_interrupted_job(tmp_path, media_dir, fake_analysis, no_sleep):
    settings = Settings(home=tmp_path / "home", host="127.0.0.1", port=0, static_dir=None)
    with TestClient(create_app(settings)) as client:
        a = _match(client, media_dir, tmp_path, "uno")
        b = _match(client, media_dir, tmp_path, "due")
        _add(client, a[0], "analysis", a[1])
        _add(client, b[0], "analysis", b[1])
    # As if Trama Match had been closed while «uno» was running.
    path = settings.home / night_queue.FILE
    data = json.loads(path.read_text())
    data["items"][0].update(status="running", started_at="2026-12-03T23:00:00+00:00")
    data["run"] = {"state": "running", "started_at": "2026-12-03T23:00:00+00:00", "finished_at": None, "seen": False, "stopped": ""}
    path.write_text(json.dumps(data))
    store_path = settings.home / "progetti" / a[0] / "project.db"
    import sqlite3
    with sqlite3.connect(store_path) as conn:
        conn.execute("INSERT INTO analysis(video_id, status, progress, error, created_at) VALUES(?, 'running', 0.4, '', 'x')", (a[1],))
    with TestClient(create_app(settings)) as client:
        done = _finished(client)
        assert fake_analysis["order"] == ["uno.mp4", "due.mp4"]   # once each, in the queue's order
        assert [i["status"] for i in done["items"]] == ["done", "done"]
        assert done["items"][0]["note"] == ""



def test_keepawake_runs_caffeinate_only_on_the_mac(monkeypatch):
    started = []

    class Proc:
        def terminate(self):
            started.append("terminate")

        def wait(self, timeout=None):
            return 0

    monkeypatch.setattr(night_queue.shutil, "which", lambda name: "/usr/bin/caffeinate")
    monkeypatch.setattr(night_queue.subprocess, "Popen", lambda args, **kw: started.append(args[:3]) or Proc())
    monkeypatch.setattr(night_queue.sys, "platform", "linux")
    awake = REAL_KEEPAWAKE()
    awake.start()
    assert started == [] and not awake.active
    monkeypatch.setattr(night_queue.sys, "platform", "darwin")
    awake.start()
    awake.start()   # once
    assert started == [["caffeinate", "-i", "-w"]] and awake.active
    awake.stop()
    assert started[-1] == "terminate" and not awake.active


def test_several_matches_at_once(client, media_dir, tmp_path, fake_analysis, no_sleep):
    """F7b, «Più gare…»: every pre-analysis still to do, in the chosen order; done and queued ones stay out."""
    uno = _match(client, media_dir, tmp_path, "uno")
    due = _match(client, media_dir, tmp_path, "due")
    tre = _match(client, media_dir, tmp_path, "tre")
    # «due» has a second video already analysed; «tre» has one whose file is gone.
    copy = tmp_path / "video" / "fatto.mp4"
    shutil.copy(media_dir / "partita.mp4", copy)
    done_vid = client.post(f"/api/projects/{due[0]}/videos", json={"path": str(copy), "part": "2T"}).json()["id"]
    store = client.app.state.store
    store.start_analysis(due[0], done_vid)
    store.set_analysis_state(due[0], done_vid, status="done", progress=1)
    gone = tmp_path / "video" / "sparito.mp4"
    shutil.copy(media_dir / "partita.mp4", gone)
    client.post(f"/api/projects/{tre[0]}/videos", json={"path": str(gone), "part": "2T"})
    gone.unlink()
    _add(client, uno[0], "analysis", uno[1])   # already in the queue from the single choice

    candidates = {c["project_id"]: c for c in client.get("/api/queue/candidates").json()}
    assert uno[0] not in candidates
    assert candidates[due[0]]["videos"] == 1 and candidates[due[0]]["missing"] == 0
    assert candidates[tre[0]]["videos"] == 2 and candidates[tre[0]]["missing"] == 1
    assert candidates[tre[0]]["seconds"] > 0

    state = client.post("/api/queue/batch", json={"project_ids": [tre[0], uno[0], due[0], tre[0]]})
    assert state.status_code == 201, state.text
    items = [(i["project_id"], i["target"]) for i in state.json()["items"]]
    assert items[0] == uno
    assert [p for p, _ in items[1:]] == [tre[0], tre[0], due[0]]   # the chosen order, uno not twice
    assert (due[0], done_vid) not in items
    assert client.get("/api/queue/candidates").json() == []
    assert client.post("/api/queue/batch", json={"project_ids": ["nessuna"]}).status_code == 404
    assert client.post("/api/queue/batch", json={"project_ids": []}).status_code == 422


def test_several_matches_need_the_models(client, media_dir, tmp_path, no_sleep):
    pid, _ = _match(client, media_dir, tmp_path, "uno")
    res = client.post("/api/queue/batch", json={"project_ids": [pid]})
    assert res.status_code == 409 and "Modelli AI" in res.json()["detail"]
