"""F7: the night queue (night_queue.py, jobs.JobRunner, `docs/PROGETTAZIONE.md` §3.0c), with a fake pre-analysis."""

from __future__ import annotations

import errno
import json
import shutil
import threading
import time
from pathlib import Path

import pytest
from conftest import wait_for

from trama_match import jobs, media
from trama_match.night_queue import Caffeinate, NightQueue
from trama_match.store import ProjectStore


class FakeAnalysis:
    """Stands for models + pipeline: records the order, can be held, can fail."""

    def __init__(self, store: ProjectStore):
        self.store = store
        self.order: list[str] = []
        self.hold: dict[str, threading.Event] = {}
        self.fail: dict[str, Exception] = {}

    def __call__(self, project_id, video, source, progress):
        name = self.store.get_project(project_id, with_videos=False)["home_name"]
        self.order.append(name)
        self.store.set_analysis_state(project_id, video["id"], status="running", progress=0)
        gate = self.hold.get(name)
        while gate is not None and not gate.is_set():
            progress(0.5)   # where a closing or a removal stops it
            time.sleep(0.02)
        if name in self.fail:
            raise self.fail[name]
        path = self.store.analysis_path(project_id, video["id"])
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"{}")
        self.store.set_analysis_state(project_id, video["id"], status="done", progress=1)


@pytest.fixture()
def store(tmp_path: Path) -> ProjectStore:
    return ProjectStore(tmp_path / "progetti")


def _match(store: ProjectStore, name: str, path: Path) -> tuple[str, str]:
    project = store.create_project({"home_name": name, "away_name": "Ospite"})
    video = store.add_video(project["id"], path, "1T", media.probe(path))
    return project["id"], video["id"]


def _runner(store: ProjectStore, home: Path, fake: FakeAnalysis, caffeinate: list[str] | None = None) -> jobs.JobRunner:
    runner = jobs.JobRunner(store, home)
    runner._analyze = fake
    runner.caffeinate = Caffeinate(caffeinate or [])
    return runner


def _three(store, media_dir):
    return [_match(store, name, media_dir / "partita.mp4") for name in ("Uno", "Due", "Tre")]


def _summary(runner) -> dict:
    return wait_for(lambda: runner.queue.snapshot()["summary"])


def test_order_kept_and_reordered_while_working(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.hold["Uno"] = threading.Event()
    runner = _runner(store, tmp_path, fake)
    try:
        matches = _three(store, media_dir)
        for project_id, video_id in matches:
            assert runner.enqueue_analysis(project_id, video_id)
        assert runner.enqueue_analysis(*matches[0]) is False   # already in
        wait_for(lambda: fake.order == ["Uno"])
        assert [runner.queue_position(*m) for m in matches] == [1, 2, 3]
        ids = [i["id"] for i in runner.queue.snapshot()["items"]]
        runner.reorder_queue([ids[2], ids[1]])   # «In cima» the third while the first works
        assert [runner.queue_position(*m) for m in matches] == [1, 3, 2]
        fake.hold["Uno"].set()
        summary = _summary(runner)
        assert fake.order == ["Uno", "Tre", "Due"]
        assert [i["project_name"].split(" ")[0] for i in summary["items"]] == ["Uno", "Tre", "Due"]
        assert all(i["status"] == "done" and i["duration_s"] is not None for i in summary["items"])
        assert summary["seen"] is False and summary["started_at"] <= summary["finished_at"]
        assert runner.queue.snapshot()["items"] == []
    finally:
        runner.shutdown()


def test_failure_does_not_stop_the_others_and_missing_video_is_skipped(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.fail["Due"] = RuntimeError("Il modello si è fermato")
    runner = _runner(store, tmp_path, fake)
    runner.pause_queue()
    try:
        matches = _three(store, media_dir)
        copy = tmp_path / "staccato.mp4"
        shutil.copy(media_dir / "partita.mp4", copy)
        detached = _match(store, "Quattro", copy)
        copy.unlink()   # the disk was unplugged
        for m in [*matches, detached]:
            runner.enqueue_analysis(*m)
        assert fake.order == []   # paused: nothing starts
        runner.start_queue()
        summary = _summary(runner)
        assert fake.order == ["Uno", "Due", "Tre"]
        result = {i["project_name"].split(" ")[0]: (i["status"], i["reason"]) for i in summary["items"]}
        assert result["Uno"] == ("done", "") and result["Tre"] == ("done", "")
        assert result["Due"] == ("failed", "Il modello si è fermato")
        assert result["Quattro"][0] == "skipped" and "Video non trovato" in result["Quattro"][1]
        assert store.get_analysis(*matches[1])["status"] == "error"
        assert summary["items"][0]["part"] == "1° tempo" and summary["items"][0]["video_name"] == "partita.mp4"
    finally:
        runner.shutdown()


def test_models_missing_pause_and_keep_the_job(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.fail["Uno"] = jobs.ModelsMissing("Modelli AI non installati: esegui scripts/install-ai.sh")
    runner = _runner(store, tmp_path, fake)
    try:
        first, second = _three(store, media_dir)[:2]
        runner.enqueue_analysis(*first)
        runner.enqueue_analysis(*second)
        wait_for(lambda: runner.queue.snapshot()["paused"])
        snap = runner.queue.snapshot()
        assert "Modelli AI" in snap["pause_reason"] and len(snap["items"]) == 2 and snap["running"] is None
        assert store.get_analysis(*first)["status"] == "pending"
        del fake.fail["Uno"]   # models installed
        runner.start_queue()
        _summary(runner)
        assert fake.order == ["Uno", "Uno", "Due"]
    finally:
        runner.shutdown()


def test_disk_full_pauses(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.fail["Uno"] = OSError(errno.ENOSPC, "No space left on device")
    runner = _runner(store, tmp_path, fake)
    try:
        first, second = _three(store, media_dir)[:2]
        runner.enqueue_analysis(*first)
        runner.enqueue_analysis(*second)
        wait_for(lambda: runner.queue.snapshot()["paused"])
        assert runner.queue.snapshot()["pause_reason"] == jobs.DISK_FULL
        assert fake.order == ["Uno"]
        assert store.get_analysis(*first)["error"] == jobs.DISK_FULL
    finally:
        runner.shutdown()


def test_closing_halfway_resumes_from_the_interrupted_job(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.hold["Due"] = threading.Event()
    runner = _runner(store, tmp_path, fake)
    matches = _three(store, media_dir)
    for m in matches:
        runner.enqueue_analysis(*m)
    try:
        wait_for(lambda: fake.order == ["Uno", "Due"])
    finally:
        runner.shutdown()   # Trama Match closes while «Due» works
    saved = json.loads((tmp_path / "coda.json").read_text())
    assert [i["video_id"] for i in saved["items"]] == [matches[1][1], matches[2][1]]
    assert store.get_analysis(*matches[1])["status"] == "running"

    fake2 = FakeAnalysis(store)
    again = _runner(store, tmp_path, fake2)
    try:
        again.resume()
        summary = _summary(again)
        assert fake2.order == ["Due", "Tre"]
        # The run that started before the closing goes on: Uno is in the same summary.
        assert [i["project_name"].split(" ")[0] for i in summary["items"]] == ["Uno", "Due", "Tre"]
    finally:
        again.shutdown()


def test_pending_from_before_the_queue_are_added(store, tmp_path, media_dir):
    matches = _three(store, media_dir)
    for m in matches[:2]:
        store.start_analysis(*m)   # an older version left them pending, no coda.json
    fake = FakeAnalysis(store)
    runner = _runner(store, tmp_path, fake)
    try:
        runner.resume()
        _summary(runner)
        assert sorted(fake.order) == ["Due", "Uno"]
    finally:
        runner.shutdown()


def test_unreadable_file_starts_empty(tmp_path):
    (tmp_path / "coda.json").write_text("{ non è json")
    queue = NightQueue(tmp_path)
    assert queue.snapshot()["items"] == []


def test_removing_puts_the_analysis_back(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.hold["Uno"] = threading.Event()
    runner = _runner(store, tmp_path, fake)
    try:
        first, second, third = _three(store, media_dir)
        # «Tre» had a finished pre-analysis: redoing it and taking it out leaves it done.
        path = store.analysis_path(*third)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"{}")
        store.start_analysis(*third)
        store.set_analysis_state(*third, status="done", progress=1)
        for m in (first, second, third):
            runner.enqueue_analysis(*m)
        wait_for(lambda: fake.order == ["Uno"])
        items = {i["video_id"]: i["id"] for i in runner.queue.snapshot()["items"]}
        assert runner.remove_from_queue(items[second[1]])
        assert store.get_analysis(*second) is None
        assert runner.remove_from_queue(items[third[1]])
        assert store.get_analysis(*third)["status"] == "done"
        assert runner.remove_from_queue(items[first[1]])   # the running one: stopped
        wait_for(lambda: store.get_analysis(*first) is None)
        assert runner.remove_from_queue("niente") is False
        wait_for(lambda: runner.queue.snapshot()["running"] is None)
        assert runner.queue.snapshot()["summary"] is None   # nothing was done: no summary
    finally:
        runner.shutdown()


def test_caffeinate_while_working(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.hold["Uno"] = threading.Event()
    runner = _runner(store, tmp_path, fake, caffeinate=["sleep", "60"])
    try:
        first = _three(store, media_dir)[0]
        runner.pause_queue()
        runner.enqueue_analysis(*first)
        assert not runner.caffeinate.active   # paused: the Mac may sleep
        runner.start_queue()
        wait_for(lambda: fake.order == ["Uno"])
        assert runner.caffeinate.active
        fake.hold["Uno"].set()
        _summary(runner)
        wait_for(lambda: not runner.caffeinate.active)
    finally:
        runner.shutdown()
    assert not runner.caffeinate.active


def test_match_deleted_leaves_the_queue(store, tmp_path, media_dir):
    fake = FakeAnalysis(store)
    fake.hold["Uno"] = threading.Event()
    runner = _runner(store, tmp_path, fake)
    try:
        first, second = _three(store, media_dir)[:2]
        runner.enqueue_analysis(*first)
        runner.enqueue_analysis(*second)
        wait_for(lambda: fake.order == ["Uno"])
        store.delete_project(second[0])
        runner._prune_queue()
        assert len(runner.queue.snapshot()["items"]) == 1
        fake.hold["Uno"].set()
        _summary(runner)
        assert fake.order == ["Uno"]
    finally:
        runner.shutdown()


# -- through the API ---------------------------------------------------------------------------------------------


def test_api_queue(client, media_dir):
    project = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()
    client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4"), "part": "1T"})
    queue = client.get("/api/queue").json()
    assert queue["items"] == [] and queue["paused"] is False and queue["summary"] is None
    candidates = client.get("/api/queue/candidates").json()
    assert [(c["project_id"], c["videos"]) for c in candidates] == [(project["id"], 1)]
    res = client.post("/api/queue/items", json={"project_ids": [project["id"]]})
    assert res.status_code == 409 and "Modelli AI" in res.json()["detail"]   # no models in the tests
    assert client.post("/api/queue/pause").json()["paused"] is True
    assert client.post("/api/queue/start").json()["paused"] is False
    assert client.delete("/api/queue/items/niente").status_code == 404
    assert client.put("/api/queue/order", json={"ids": []}).status_code == 200
    assert client.post("/api/queue/summary/seen").status_code == 204
    assert client.delete("/api/queue/summary").status_code == 204
