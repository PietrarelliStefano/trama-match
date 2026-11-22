"""Importing outside tracking and event data (trama_match/external)."""

import gzip
import json
from pathlib import Path

import pytest

from trama_match.external import convert
from trama_match.external.importer import import_match
from trama_match.external.model import ExtEvent, ExtFrame, ExtMatch, ExtPlayer
from trama_match.store import ProjectStore


def _match() -> ExtMatch:
    players = {1: ExtPlayer(1, "home", "Portiere A", 1, True), 2: ExtPlayer(2, "home", "Punta A", 9, False),
               3: ExtPlayer(3, "away", "Difensore B", 4, False)}
    frames = [ExtFrame(period, t, (50.0 + t, 34.0), [(1, 5.0, 34.0), (2, 50.0 + t, 34.0), (3, 60.0, 30.0)])
              for period in (1, 2) for t in (0.0, 0.2, 0.4)]
    events = [
        ExtEvent(1, 0.2, "tiro", "home", {"tiro_esito": "in_porta"}, player=2, x=90.0, y=34.0),
        ExtEvent(1, 0.2, "gol", "home", player=2),
        ExtEvent(1, 0.3, "corner", "away"),
        ExtEvent(2, 0.4, "rimessa_laterale", "home"),
    ]
    return ExtMatch("Prova", "A", "B", players, frames, events)


def test_periods_are_placed_by_the_kickoff_marks():
    whole = [{"id": "v", "part": "ALTRO", "kickoff_offset": 3.0, "second_half": 2950.0}]
    assert convert.period_starts(whole, {1, 2}) == {1: ("v", 3.0), 2: ("v", 2950.0)}
    split = [{"id": "a", "part": "1T", "kickoff_offset": 5.0}, {"id": "b", "part": "2T", "kickoff_offset": 2.0}]
    assert convert.period_starts(split, {1, 2}) == {1: ("a", 5.0), 2: ("b", 2.0)}
    with pytest.raises(convert.SyncError, match="2° tempo"):
        convert.period_starts([{"id": "v", "part": "ALTRO", "kickoff_offset": 3.0, "second_half": None}], {1, 2})


def test_tracking_becomes_an_analysis_document_and_events_become_tags():
    m = _match()
    starts = {1: ("v", 10.0), 2: ("v", 3000.0)}
    doc = convert.analysis_documents(m, starts)["v"]
    assert [s["t"] for s in doc["samples"]] == [10.0, 10.2, 10.4, 3000.0, 3000.2, 3000.4]
    first = doc["samples"][0]
    assert first["cut"] and doc["samples"][3]["cut"] and not doc["samples"][1]["cut"]
    assert first["objs"][0] == [1, 1, 0, 0, 0, 0, 0, [5.0, 34.0]]       # the home keeper
    assert first["objs"][2][2] == 1 and first["ball"][3] == [50.0, 34.0]
    tags = convert.tags(m, starts, "proposed", {2: "p9"})
    shot = next(t for t in tags if t["code"] == "tiro")
    assert (shot["kind"], shot["owner"], shot["at"], shot["start"], shot["players"]) == ("event", "home", 10.2, 2.2, ["p9"])
    assert shot["labels"] == {"tiro_esito": "in_porta"} and shot["origin"] == "import" and shot["status"] == "proposed"
    corner = next(t for t in tags if t["attack_phase"] == "corner")
    assert (corner["kind"], corner["moment"], corner["owner"]) == ("moment", "palla_inattiva", "away")
    assert next(t for t in tags if t["attack_phase"] == "rimessa_laterale")["start"] == 2999.4


def test_import_into_a_project(tmp_path: Path, media_dir: Path):
    from trama_match import media

    store = ProjectStore(tmp_path / "progetti")
    project = store.create_project({"home_name": "A", "away_name": "B"})
    path = media_dir / "partita.mp4"
    video = store.add_video(project["id"], path, "ALTRO", media.probe(path))
    with pytest.raises(convert.SyncError):
        import_match(store, project["id"], "prova", {}, match=_match())
    store.update_video(project["id"], video["id"], {"kickoff_offset": 1.0, "second_half": 5.0})
    out = import_match(store, project["id"], "prova", {}, match=_match())
    assert out | {"source": "Prova"} == {"source": "Prova", "home": "A", "away": "B", "videos": 1, "samples": 6, "tags": 4, "players": 3}
    analysis = store.get_analysis(project["id"], video["id"])
    assert analysis["status"] == "done" and analysis["team_map"]["home_attacks"] == "right"
    with gzip.open(store.analysis_path(project["id"], video["id"]), "rt") as fh:
        assert len(json.load(fh)["samples"]) == 6
    events = store.list_events(project["id"])
    assert {e["origin"] for e in events} == {"import"} and len(events) == 4
    assert next(e for e in events if e["code"] == "tiro")["players"]            # linked to the roster
    # A second import replaces the items still to be reviewed instead of doubling them.
    import_match(store, project["id"], "prova", {}, match=_match())
    assert len(store.list_events(project["id"])) == 4
