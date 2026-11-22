"""Work status of each project in the match list (`store.list_projects` → `work`)."""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

from trama_match import media
from trama_match.reports import ReportStore
from trama_match.store import EMPTY_WORK, ProjectStore, _work_summary


def _event(video_id: str, n: int, status: str) -> dict:
    return {"id": f"e{n}", "video_id": video_id, "kind": "moment", "moment": "possesso", "owner": "home",
            "start": n * 10.0, "end": n * 10.0 + 5, "status": status, "origin": "manual" if status == "confirmed" else "ai"}


def _work(store: ProjectStore, project_id: str) -> dict:
    return next(p for p in store.list_projects() if p["id"] == project_id)["work"]


def test_new_project_has_nothing_done(tmp_path: Path):
    store = ProjectStore(tmp_path / "progetti")
    project = store.create_project({"home_name": "A", "away_name": "B"})
    assert _work(store, project["id"]) == EMPTY_WORK
    assert "work" not in store.get_project(project["id"])   # only the list pays for it


def test_work_counts_tags_proposals_analysis_montages_exports_and_reports(tmp_path: Path, media_dir: Path):
    home = tmp_path / "home"
    store = ProjectStore(home / "progetti")
    pid = store.create_project({"home_name": "A", "away_name": "B"})["id"]
    other = store.create_project({"home_name": "C", "away_name": "D"})["id"]
    info = media.probe(media_dir / "partita.mp4")
    first = store.add_video(pid, media_dir / "partita.mp4", "1T", info)["id"]
    second = store.add_video(pid, media_dir / "partita.mp4", "2T", info)["id"]
    clip = store.add_video(pid, media_dir / "partita.mp4", "CLIP", info)["id"]   # not part of the match
    store.apply_events(pid, [_event(first, 1, "confirmed"), _event(first, 2, "confirmed"),
                             _event(second, 3, "proposed")], [])

    work = _work(store, pid)
    assert (work["tags"], work["proposals"], work["videos"]) == (2, 1, 2)
    assert work["analysis"] == "none" and work["analysis_progress"] == 0

    store.start_analysis(pid, first)
    store.set_analysis_state(pid, first, status="running", progress=0.5)
    work = _work(store, pid)
    assert work["analysis"] == "running" and work["analysis_progress"] == 0.25

    store.set_analysis_state(pid, first, status="done", progress=1)
    work = _work(store, pid)
    assert work["analysis"] == "partial" and (work["analysed"], work["analysis_progress"]) == (1, 0.5)

    store.start_analysis(pid, second)
    store.set_analysis_state(pid, second, status="error", error="boom")
    assert _work(store, pid)["analysis"] == "partial"
    store.start_analysis(pid, clip)          # an external clip never makes the match "in progress"
    assert _work(store, pid)["analysis"] == "partial"
    store.set_analysis_state(pid, second, status="done", progress=1)
    work = _work(store, pid)
    assert work["analysis"] == "done" and work["analysis_progress"] == 1

    store.create_sequence(pid, "Montaggio")
    export = store.create_export(pid, "Montaggio", "single", str(tmp_path), {})
    assert _work(store, pid)["exports"] == 0     # not finished yet
    store.set_export_state(pid, export["id"], status="done", progress=1, outputs=["a.mp4"])
    work = _work(store, pid)
    assert (work["sequences"], work["exports"], work["reports"]) == (1, 1, 0)

    reports = ReportStore(home)
    doc = reports.save(None, {"name": "A", "matches": [{"project_id": pid}, {"project_id": None}, {"opponent": "X"}]})
    reports.save(None, {"name": "B", "matches": [{"project_id": pid}, {"project_id": other}]})
    (reports.root / "rotto").mkdir()
    (reports.root / "rotto" / "report.json").write_text("{non json", encoding="utf-8")
    assert _work(store, pid)["reports"] == 2 and _work(store, other)["reports"] == 1
    reports.delete(doc["id"])
    assert _work(store, pid)["reports"] == 1
    assert _work(store, other)["tags"] == 0


def test_error_only_analysis_and_database_without_tables(tmp_path: Path, media_dir: Path):
    store = ProjectStore(tmp_path / "progetti")
    pid = store.create_project({"home_name": "A", "away_name": "B"})["id"]
    video = store.add_video(pid, media_dir / "partita.mp4", "ALTRO", media.probe(media_dir / "partita.mp4"))["id"]
    store.start_analysis(pid, video)
    store.set_analysis_state(pid, video, status="error", error="boom")
    assert _work(store, pid)["analysis"] == "error"

    bare = sqlite3.connect(":memory:")
    bare.row_factory = sqlite3.Row
    bare.execute("CREATE TABLE event (status TEXT)")
    assert _work_summary(bare) == EMPTY_WORK


def test_listing_thirty_projects_stays_fast(tmp_path: Path, media_dir: Path):
    home = tmp_path / "home"
    store = ProjectStore(home / "progetti")
    info = media.probe(media_dir / "partita.mp4")
    for n in range(30):
        pid = store.create_project({"home_name": f"A{n}", "away_name": "B"})["id"]
        video = store.add_video(pid, media_dir / "partita.mp4", "ALTRO", info)["id"]
        store.apply_events(pid, [_event(video, i, "confirmed" if i % 3 else "proposed") for i in range(400)], [])
    for n in range(10):
        ReportStore(home).save(None, {"name": str(n), "matches": [{"project_id": pid}]})
    store.list_projects()
    started = time.perf_counter()
    listed = store.list_projects()
    elapsed = time.perf_counter() - started
    assert len(listed) == 30 and listed[0]["work"]["tags"] > 0
    assert json.dumps(listed)            # plain JSON for the API
    assert elapsed < 1.0, f"{elapsed:.3f} s"
