"""scripts/sposta-cartella.py (docs/RINOMINA.md §4) on a fake ~/Desktop/MatchMind: two projects, videos inside
and outside the folder, a video already missing, an export."""
import datetime as dt
import importlib.util
import json
import sqlite3
from pathlib import Path

import pytest

from trama_match import db as dbmod

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "sposta-cartella.py"
spec = importlib.util.spec_from_file_location("sposta_cartella", SCRIPT)
sc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sc)  # type: ignore[union-attr]
TODAY = dt.date(2026, 11, 23)


def _project(root: Path, pid: str, videos: list[tuple[str, str]], export: str | None = None) -> Path:
    path = root / "Dati" / "progetti" / pid / "project.db"
    path.parent.mkdir(parents=True)
    conn = dbmod.connect(path)
    for i, (video, proxy) in enumerate(videos):
        conn.execute("INSERT INTO video(id, path, proxy_path, created_at) VALUES (?, ?, ?, 'now')", (f"v{i}", video, proxy))
    if export:
        conn.execute(
            "INSERT INTO export_job(id, name, mode, folder, outputs, plan, created_at) VALUES ('e1', 'x', 'one', ?, ?, '{}', 'now')",
            (export, json.dumps([export + "/clip 1.mp4"])),
        )
    conn.commit()
    conn.close()
    return path


@pytest.fixture
def desk(tmp_path: Path):
    root = tmp_path / "Desktop" / "MatchMind"
    (root / "Video").mkdir(parents=True)
    (root / "Programma" / "engine" / ".venv").mkdir(parents=True)
    (root / "Programma" / "engine" / ".venv" / ".installed").touch()
    outside = tmp_path / "Esterno" / "b.mp4"
    outside.parent.mkdir()
    outside.write_bytes(b"b")
    inside = root / "Video" / "a.mp4"
    inside.write_bytes(b"a")
    (root / "Video" / "a.proxy.mp4").write_bytes(b"p")
    missing = str(root / "Video" / "sparito.mp4")
    a = _project(root, "a", [(str(inside), str(root / "Video" / "a.proxy.mp4")), (missing, "")], export=str(root / "Export"))
    b = _project(root, "b", [(str(outside), "")])
    (root / "Dati" / "sportscode.json").write_text(json.dumps({"ultimo": str(root / "Video")}))
    # A report keeps its PDF and pictures beside the JSON: binary, never read as text (22/11, sul Mac).
    report = root / "Dati" / "report" / "r1"
    report.mkdir(parents=True)
    (report / "report.json").write_text(json.dumps({"video": str(inside)}))
    (report / "report.pdf").write_bytes(b"%PDF-1.4\n%\x93\x8c\x8b\x9e ReportLab")
    return {"root": root, "target": root.with_name("TramaMatch"), "a": a, "b": b, "outside": str(outside), "missing": missing}


def _videos(db: Path) -> list[tuple[str, str]]:
    conn = sqlite3.connect(db)
    try:
        return conn.execute("SELECT path, proxy_path FROM video ORDER BY id").fetchall()
    finally:
        conn.close()


def test_dry_run_writes_nothing(desk):
    p = sc.plan(desk["root"])
    assert p["gare"] == 2 and p["dentro"] == 3 and p["fuori"] == 1
    assert p["mancanti"] == [desk["missing"]]
    assert p["percorsi"] >= 5
    assert desk["root"].exists() and not desk["target"].exists()
    assert not list(desk["root"].parent.glob("Dati-copia-*.zip"))


def test_move_rewrites_only_paths_inside(desk):
    root, target = desk["root"], desk["target"]
    zpath = sc.move(root, target, TODAY, say=lambda _: None)
    assert zpath.name == "Dati-copia-2026-11-23.zip" and zpath.exists()
    assert not root.exists() and target.is_dir()
    a = _videos(target / "Dati" / "progetti" / "a" / "project.db")
    assert a[0] == (str(target / "Video" / "a.mp4"), str(target / "Video" / "a.proxy.mp4"))
    assert Path(a[0][0]).exists() and Path(a[0][1]).exists()
    # The video missing before is still missing, now under the new name (the same problem as before).
    assert a[1][0] == str(target / "Video" / "sparito.mp4")
    assert _videos(target / "Dati" / "progetti" / "b" / "project.db") == [(desk["outside"], "")]
    conn = sqlite3.connect(target / "Dati" / "progetti" / "a" / "project.db")
    folder, outputs = conn.execute("SELECT folder, outputs FROM export_job").fetchone()
    conn.close()
    assert folder == str(target / "Export") and json.loads(outputs) == [str(target / "Export" / "clip 1.mp4")]
    assert json.loads((target / "Dati" / "sportscode.json").read_text()) == {"ultimo": str(target / "Video")}
    assert not (target / "Programma" / "engine" / ".venv" / ".installed").exists()
    report = target / "Dati" / "report" / "r1"
    assert json.loads((report / "report.json").read_text()) == {"video": str(target / "Video" / "a.mp4")}
    assert (report / "report.pdf").read_bytes().startswith(b"%PDF-1.4\n%\x93")


def test_undo_puts_everything_back(desk):
    root, target = desk["root"], desk["target"]
    before = {k: _videos(desk[k]) for k in ("a", "b")}
    sc.move(root, target, TODAY, say=lambda _: None)
    assert sc.undo(root, target) == root
    assert root.is_dir() and not target.exists()
    assert {k: _videos(desk[k]) for k in ("a", "b")} == before
    assert json.loads((root / "Dati" / "sportscode.json").read_text()) == {"ultimo": str(root / "Video")}


def test_a_video_that_would_not_open_rolls_back(desk, monkeypatch):
    root, target = desk["root"], desk["target"]
    before = _videos(desk["a"])
    monkeypatch.setattr(sc, "rewrite", lambda db, olds, new: 0)  # paths left pointing at the old folder
    with pytest.raises(sc.Stop, match="com'era"):
        sc.move(root, target, TODAY, say=lambda _: None)
    assert root.is_dir() and not target.exists()
    assert _videos(desk["a"]) == before


def test_stops_when_the_target_exists_or_the_app_is_open(desk, monkeypatch):
    desk["target"].mkdir()
    with pytest.raises(sc.Stop, match="Esiste già"):
        sc.move(desk["root"], desk["target"], TODAY)
    desk["target"].rmdir()
    monkeypatch.setattr(sc, "engine_running", lambda port: True)
    with pytest.raises(sc.Stop, match="aperto"):
        sc.move(desk["root"], desk["target"], TODAY, port=8765)
    assert not list(desk["root"].parent.glob("Dati-copia-*.zip"))


def test_locate_finds_the_folder_from_the_script(tmp_path):
    here = tmp_path / "MatchMind" / "Programma" / "scripts" / "sposta-cartella.py"
    assert sc.locate(here) == (tmp_path / "MatchMind", tmp_path / "TramaMatch")


def test_an_unexpected_error_rolls_back_too(desk, monkeypatch):
    root, target = desk["root"], desk["target"]
    before = _videos(desk["a"])

    def boom(*_):
        raise UnicodeDecodeError("utf-8", b"\x93", 0, 1, "invalid start byte")

    monkeypatch.setattr(sc, "rewrite_json", boom)
    with pytest.raises(sc.Stop, match="imprevisto.*com'era"):
        sc.move(root, target, TODAY, say=lambda _: None)
    assert root.is_dir() and not target.exists()
    assert _videos(desk["a"]) == before
