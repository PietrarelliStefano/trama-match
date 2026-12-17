"""«Annulla» on an export, the step it is at, the bar by cost, and the destination folder checked before starting."""

from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

from conftest import wait_for
from trama_match import media, render
from trama_match.api.app import export_folder_problem
from trama_match.jobs import JobRunner
from trama_match.store import ProjectStore

SMALL = render.Output(width=320, height=180, quality="media")


def _project_with_video(client, media_dir: Path):
    project = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()
    video = client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4"), "part": "1T"}).json()
    return project, video


@pytest.fixture()
def slow_second(monkeypatch):
    """The second item of an export becomes a real ffmpeg that would run for a minute: what «Annulla» has to stop."""
    started = threading.Event()
    original = render.render_segment

    def slow(item, out, dest, workdir, progress=None):
        if dest.name.startswith("seg_001") or dest.name.startswith("02 "):
            started.set()
            code, _ = media.run_streaming(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-re", "-f", "lavfi",
                                           "-i", "testsrc2=size=320x180:rate=25:duration=60", "-progress", "pipe:1", str(dest)],
                                          lambda _line: progress and progress(0.1))
            assert code == 0
            return dest
        return original(item, out, dest, workdir, progress)

    monkeypatch.setattr(render, "render_segment", slow)
    return started


def _body(video_id: str, folder: Path, mode: str) -> dict:
    item = {"kind": "clip", "video_id": video_id, "src_in": 0, "src_out": 1, "name": "azione"}
    return {"name": "Montaggio", "mode": mode, "folder": str(folder), "output": {"width": 320, "height": 180, "quality": "media"},
            "items": [item, {**item, "src_in": 1, "src_out": 2}]}


@pytest.mark.parametrize("mode", ["clips", "sequence"])
def test_cancelled_export_leaves_no_files(client, media_dir: Path, tmp_path: Path, slow_second, mode: str):
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/exports"
    folder = tmp_path / "Export"
    job = client.post(base, json=_body(video["id"], folder, mode)).json()
    assert job["step"] == ""
    assert slow_second.wait(30)
    running = client.get(base).json()[0]
    assert running["status"] == "running" and running["step"] == "Clip 2 di 2"
    # In clips mode the first clip is already in the folder with its name: it goes too.
    assert mode == "sequence" or (folder / "01 azione.mp4").is_file()

    res = client.post(f"{base}/{job['id']}/cancel")
    assert res.status_code == 200
    done = wait_for(lambda: (j := client.get(base).json()[0])["status"] == "cancelled" and j, timeout=10)
    assert done["outputs"] == [] and done["error"] == "" and done["step"] == "" and done["finished_at"]
    assert not folder.exists()  # made by this export, and empty again
    workdir = client.app.state.store.cache_dir(project["id"]) / "export" / job["id"]
    wait_for(lambda: not workdir.exists(), timeout=5)
    # Over: it cannot be cancelled twice, and it can be taken off the list.
    assert client.post(f"{base}/{job['id']}/cancel").status_code == 409
    assert client.delete(f"{base}/{job['id']}").status_code == 204


@pytest.mark.parametrize("mode", ["clips", "sequence"])
def test_final_state_is_written_with_nothing_left_running(client, media_dir: Path, tmp_path: Path, slow_second, monkeypatch, mode: str):
    """When «cancelled» (or done, or error) reaches the database the runner already holds no step and no token for it:
    whoever reads the job as over never sees «Clip 2 di 2» next to it, nor an export that can still be cancelled."""
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/exports"
    store, runner = client.app.state.store, client.app.state.jobs
    seen: list[tuple[str, bool]] = []
    original = store.set_export_state

    def recording(project_id, export_id, **state):
        original(project_id, export_id, **state)
        if state["status"] in ("done", "error", "cancelled"):
            key = (project_id, export_id)
            seen.append((state["status"], key in runner._exports or key in runner._export_steps))

    monkeypatch.setattr(store, "set_export_state", recording)
    job = client.post(base, json=_body(video["id"], tmp_path / "Export", mode)).json()
    assert slow_second.wait(30)
    assert client.post(f"{base}/{job['id']}/cancel").status_code == 200
    wait_for(lambda: seen, timeout=10)
    assert seen == [("cancelled", False)]
    assert client.get(base).json()[0]["step"] == ""


def test_cancel_keeps_what_was_in_the_folder(client, media_dir: Path, tmp_path: Path, slow_second):
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/exports"
    folder = tmp_path / "Export"
    folder.mkdir()
    (folder / "vecchio.mp4").write_bytes(b"x")
    job = client.post(base, json=_body(video["id"], folder, "clips")).json()
    assert slow_second.wait(30)
    assert client.post(f"{base}/{job['id']}/cancel").status_code == 200
    wait_for(lambda: client.get(base).json()[0]["status"] == "cancelled", timeout=10)
    assert [p.name for p in folder.iterdir()] == ["vecchio.mp4"]


def test_cancel_an_export_still_in_the_queue(tmp_path: Path, media_dir: Path):
    store = ProjectStore(tmp_path / "progetti")
    project = store.create_project({"home_name": "A", "away_name": "B"})
    path = media_dir / "partita.mp4"
    video = store.add_video(project["id"], path, "1T", media.probe(path))
    runner = JobRunner(store, tmp_path)
    release = threading.Event()
    runner._submit(release.wait)  # the one worker is busy with something else
    plan = {"name": "M", "mode": "sequence", "output": {"width": 320, "height": 180},
            "items": [{"kind": "clip", "video_id": video["id"], "src_in": 0, "src_out": 1}]}
    job = store.create_export(project["id"], "M", "sequence", str(tmp_path / "out"), plan)
    runner.enqueue_export(project["id"], job["id"])
    assert runner.cancel_export(project["id"], job["id"])
    release.set()
    wait_for(lambda: store.get_export(project["id"], job["id"])["status"] == "cancelled", timeout=10)
    assert not (tmp_path / "out").exists()
    assert not runner.cancel_export(project["id"], job["id"])  # no longer queued or running
    runner.shutdown()


def test_steps_and_bar(tmp_path: Path, media_dir: Path):
    source = media_dir / "partita.mp4"
    items = [render.Item(kind="clip", source=source, has_audio=True, src_in=0, src_out=1),
             render.Item(kind="freeze", source=source, has_audio=True, at=1.0, duration=0.5),
             render.Item(kind="card", source=None, has_audio=False, duration=0.5)]
    steps: list[str] = []
    values: list[float] = []
    render.run_export("Prova", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work", values.append, steps.append)
    assert steps == ["Clip 1 di 3", "Clip 2 di 3", "Clip 3 di 3", "Unisco"]
    assert values == sorted(values) and values[-1] == 1.0
    # Joining by copy is a moment: nearly all of the bar is gone before it, by frames (25 + 13 + 13 of 51).
    before_join = max(v for v in values if v < 0.999)
    assert before_join > 0.95
    clip_end = 25 / (51 + render.join_cost(items, 25))
    assert any(abs(v - clip_end) < 0.02 for v in values)


def test_costs():
    plain = render.Item(kind="clip", source=Path("a.mp4"), has_audio=False, src_in=0, src_out=2)
    under = render.Item(kind="clip", source=Path("a.mp4"), has_audio=False, src_in=0, src_out=2,
                        under=[render.Overlay(0, 1, Path("u.png"))])
    card = render.Item(kind="card", source=None, has_audio=False, duration=2, under=[render.Overlay(0, 1, Path("u.png"))])
    assert render.item_cost(plain, 25) == 50
    # The graphic is under the players for 1 s of 2: those 25 frames are masked, all 50 pass through twice.
    assert render.under_frames(under, 25) == 25
    assert render.item_cost(under, 25) == 50 * (1 + render.PASS_COST) + 25 * render.UNDER_COST
    assert render.item_cost(card, 25) == 50  # nothing lies under the players of a card
    assert render.join_cost([plain], 25) == 0
    assert render.join_cost([plain, plain], 25) == pytest.approx(100 * render.COPY_COST)
    fading = render.Item(kind="clip", source=Path("a.mp4"), has_audio=False, src_in=0, src_out=2, transition="dissolve", transition_duration=0.4)
    assert render.join_cost([plain, fading], 25) == pytest.approx(90 * render.XFADE_COST)


def test_destination_folder_is_checked_before_starting(client, media_dir: Path, tmp_path: Path):
    project, video = _project_with_video(client, media_dir)
    pid = project["id"]
    missing = tmp_path / "non" / "esiste" / "Export"
    res = client.get(f"/api/projects/{pid}/export-folder/check", params={"folder": str(missing)})
    assert res.status_code == 422 and "non esiste" in res.json()["detail"] and "Errno" not in res.json()["detail"]
    # The export itself refuses in the same words, and leaves no job in the list.
    refused = client.post(f"/api/projects/{pid}/exports", json=_body(video["id"], missing, "clips"))
    assert refused.status_code == 422 and "non esiste" in refused.json()["detail"]
    assert client.get(f"/api/projects/{pid}/exports").json() == []
    assert not missing.parent.exists()

    a_file = tmp_path / "file.txt"
    a_file.write_text("x")
    assert "è un file" in client.get(f"/api/projects/{pid}/export-folder/check", params={"folder": str(a_file)}).json()["detail"]
    relative = client.get(f"/api/projects/{pid}/export-folder/check", params={"folder": "Video/Export"})
    assert relative.status_code == 422 and "percorso completo" in relative.json()["detail"]
    # A new folder inside one that exists is fine, and so is the folder MatchMind proposes, however deep.
    assert client.get(f"/api/projects/{pid}/export-folder/check", params={"folder": str(tmp_path / "Nuova")}).json() == {"folder": str(tmp_path / "Nuova")}
    default = client.get(f"/api/projects/{pid}/export-folder").json()["folder"]
    assert client.get(f"/api/projects/{pid}/export-folder/check", params={"folder": ""}).json() == {"folder": default}
    assert not (tmp_path / "Nuova").exists()  # asking creates nothing


def test_folder_that_cannot_be_written(tmp_path: Path, monkeypatch):
    locked = tmp_path / "chiusa"
    locked.mkdir()
    monkeypatch.setattr("os.access", lambda path, mode: Path(path) != locked)
    assert "Non si può scrivere" in export_folder_problem(locked, tmp_path / "x")
    assert "Non si può creare" in export_folder_problem(locked / "Nuova", tmp_path / "x")
    assert export_folder_problem(tmp_path / "ok", tmp_path / "x") == ""


def test_exports_of_every_match_for_the_job_centre(client, tmp_path: Path):
    """A1: GET /api/exports lists what is not over in every match, plus what ended recently, with the match."""
    store = client.app.state.store
    a = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()
    b = client.post("/api/projects", json={"home_name": "Roma", "away_name": "Lazio"}).json()
    running = store.create_export(a["id"], "Uscite", "sequence", str(tmp_path / "out"), {})
    store.set_export_state(a["id"], running["id"], status="running", progress=0.4)
    queued = store.create_export(a["id"], "Notte", "clips", str(tmp_path / "out"), {})
    store.set_export_state(a["id"], queued["id"], status="queued")
    done = store.create_export(b["id"], "Fatto", "sequence", str(tmp_path / "out"), {})
    store.set_export_state(b["id"], done["id"], status="done", progress=1)
    old = store.create_export(b["id"], "Vecchio", "sequence", str(tmp_path / "out"), {})
    store.set_export_state(b["id"], old["id"], status="done", progress=1)
    with store._closing(b["id"]) as conn, conn:
        conn.execute("UPDATE export_job SET finished_at='2026-01-01T00:00:00+00:00' WHERE id=?", (old["id"],))
    # A broken match does not hide the others.
    broken = store.root / "rotta"
    broken.mkdir()
    (broken / "project.db").write_bytes(b"not a database")

    listed = client.get("/api/exports").json()
    by_id = {e["id"]: e for e in listed}
    assert set(by_id) == {running["id"], queued["id"], done["id"]}
    assert by_id[running["id"]]["project_id"] == a["id"]
    assert by_id[running["id"]]["project_name"] == a["name"]
    assert by_id[done["id"]]["project_name"] == b["name"]
    assert "plan" not in by_id[done["id"]]
    ten_minutes_ago = datetime.fromtimestamp(time.time() - 600, timezone.utc).isoformat(timespec="seconds")
    with store._closing(b["id"]) as conn, conn:
        conn.execute("UPDATE export_job SET finished_at=? WHERE id=?", (ten_minutes_ago, done["id"]))
    assert {e["id"] for e in client.get("/api/exports", params={"recent_s": 60}).json()} == {running["id"], queued["id"]}
    assert client.get("/api/exports", params={"recent_s": -1}).status_code == 422
