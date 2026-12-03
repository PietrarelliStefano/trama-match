"""`scripts/eval/decisions_dump.py`: the analyst's decisions read out of a match file (F8 zip), notes never copied."""

from __future__ import annotations

import importlib.util
import json
import shutil
import zipfile
from pathlib import Path

import pytest

from trama_match import transfer
from trama_match.reports import ReportStore
from trama_match.store import ProjectStore

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("decisions_dump", ROOT / "scripts" / "eval" / "decisions_dump.py")
decisions_dump = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(decisions_dump)


def _proposal(id_: str, video_id: str, t0: float, t1: float, **after) -> dict:
    """An AI proposal made at t0–t1, then changed by `after` (the analyst's decision)."""
    original = {"kind": "moment", "moment": "transizione", "owner": "home", "attack_phase": "contropiede",
                "defense_phase": "", "code": "", "start": t0, "end": t1}
    return {"id": id_, "video_id": video_id, "kind": "moment", "moment": "transizione", "owner": "home",
            "attack_phase": "contropiede", "start": t0, "end": t1, "origin": "ai", "status": "proposed",
            "ai_score": 0.6, "ai_reason": "recupero alto", "ai_original": original, **after}


@pytest.fixture()
def match_zip(client, tmp_path: Path, media_dir: Path) -> Path:
    """A match with an AI proposal decided in every way, a tag by hand with a note, exported as the analyst does."""
    home = Path(client.get("/api/health").json()["home"])
    video = tmp_path / "partita.mp4"
    shutil.copy(media_dir / "partita.mp4", video)
    pid = client.post("/api/projects", json={"home_name": "Roma", "away_name": "Lazio"}).json()["id"]
    vid = client.post(f"/api/projects/{pid}/videos", json={"path": str(video), "part": "1T"}).json()["id"]
    store = ProjectStore(home / "progetti")
    store.update_project(pid, {"analysis_team": "away"})
    store.apply_events(pid, [
        _proposal("giusta", vid, 10, 18, status="confirmed", start=11),
        _proposal("tempi", vid, 40, 48, status="confirmed", end=55),
        _proposal("cambiata", vid, 60, 68, status="confirmed", attack_phase="consolidamento"),
        _proposal("scartata", vid, 80, 88, status="rejected"),
        _proposal("attesa", vid, 100, 108),
        {"id": "mano", "video_id": vid, "kind": "moment", "moment": "transizione", "owner": "home",
         "attack_phase": "contropiede", "start": 200, "end": 208, "status": "confirmed",
         "note": "Rossi perde palla", "players": ["9"], "labels": {"esito": "tiro"}},
    ], [])
    out = tmp_path / "uscita"
    return transfer.export_project(store, ReportStore(home / "report"), home / "cache" / "loghi", pid, out)


def test_reads_the_decisions_and_nothing_personal(match_zip: Path):
    doc = decisions_dump.dump(match_zip)
    assert doc["match"]["home_name"] == "Roma" and doc["match"]["analysis_team"] == "away"
    assert [v["part"] for v in doc["videos"]] == ["1T"]
    by_id = {e["id"]: e for e in doc["events"]}
    assert set(by_id) == {"giusta", "tempi", "cambiata", "scartata", "attesa", "mano"}
    assert by_id["giusta"]["start"] == 11 and by_id["giusta"]["ai_original"]["start"] == 10
    assert by_id["cambiata"]["attack_phase"] == "consolidamento"
    assert by_id["cambiata"]["ai_original"]["attack_phase"] == "contropiede"
    assert by_id["scartata"]["status"] == "rejected" and by_id["mano"]["origin"] == "manual"
    text = json.dumps(doc, ensure_ascii=False)
    assert "Rossi" not in text and "recupero alto" not in text and "tiro" not in text
    assert all(e["note"] == "" and e["players"] == [] and e["labels"] == {} for e in doc["events"])


def test_the_zip_is_only_read(match_zip: Path):
    before = match_zip.read_bytes()
    neighbours = sorted(p.name for p in match_zip.parent.iterdir())
    decisions_dump.dump(match_zip)
    assert match_zip.read_bytes() == before
    assert sorted(p.name for p in match_zip.parent.iterdir()) == neighbours


def test_refuses_what_is_not_a_match(tmp_path: Path, capsys):
    other = tmp_path / "altro.zip"
    with zipfile.ZipFile(other, "w") as zf:
        zf.writestr("manifest.json", json.dumps({"format": "altro"}))
        zf.writestr("project.db", b"")
    with pytest.raises(decisions_dump.DumpError, match="Non è il file di una gara"):
        decisions_dump.dump(other)
    (tmp_path / "rotto.zip").write_bytes(b"non zip")
    assert decisions_dump.main([str(tmp_path / "rotto.zip")]) == 2
    assert "non si apre come archivio zip" in capsys.readouterr().err
