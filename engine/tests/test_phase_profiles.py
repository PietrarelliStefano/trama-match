"""Profiles of the rules of the phases (Dati/fasi.json) and the rules of a single match (project.rules_*)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from trama_match import db
from trama_match.api.app import create_app
from trama_match.config import Settings
from trama_match.phase_profiles import RulesError, normalize, validate


@pytest.fixture()
def home(tmp_path: Path) -> Path:
    return tmp_path / "home"


@pytest.fixture()
def client(home: Path):
    with TestClient(create_app(Settings(home=home, host="127.0.0.1", port=0, static_dir=None))) as test_client:
        yield test_client


def two_profiles() -> dict:
    return {
        "version": 2,
        "default": "serie-c",
        "profiles": [
            {"id": "predefinito", "name": "Predefinito", "values": {"lineLowM": 30}},
            {"id": "serie-c", "name": "Serie C", "values": {"lineHighM": 50, "fillLabels": False}},
        ],
    }


STARTERS = [{"id": "professionisti", "name": "Professionisti", "values": {}},
            {"id": "femminile", "name": "Femminile", "values": {}},
            {"id": "dilettanti", "name": "Dilettanti", "values": {}}]


def stored(doc: dict) -> dict:
    """What a saved set of profiles reads back as: the starting profiles were added already."""
    return {**doc, "starters": 1}


def test_old_flat_file_becomes_one_profile_and_is_rewritten(client, home: Path):
    (home / "fasi.json").write_text(json.dumps({"lineLowM": 31, "minScore": 0.6}), encoding="utf-8")
    doc = client.get("/api/settings/phase-profiles").json()
    assert doc == {"version": 2, "default": "predefinito",
                   "profiles": [{"id": "predefinito", "name": "Predefinito", "values": {"lineLowM": 31, "minScore": 0.6}}, *STARTERS],
                   "starters": 1}
    assert json.loads((home / "fasi.json").read_text(encoding="utf-8")) == doc   # migrated on the first read
    # The first route still answers with the default profile's differences, for an older interface still open.
    assert client.get("/api/settings/phases").json() == {"lineLowM": 31, "minScore": 0.6}


def test_without_a_file_there_is_the_default_and_the_starting_profiles(client):
    assert client.get("/api/settings/phase-profiles").json() == {
        "version": 2, "default": "predefinito", "profiles": [{"id": "predefinito", "name": "Predefinito", "values": {}}, *STARTERS],
        "starters": 1}


def test_starting_profiles_come_once_and_a_deleted_one_never_comes_back(client, home: Path):
    first = client.get("/api/settings/phase-profiles").json()
    assert [p["id"] for p in first["profiles"]] == ["predefinito", "professionisti", "femminile", "dilettanti"]
    first["profiles"] = [p for p in first["profiles"] if p["id"] != "femminile"]
    first["profiles"][1]["name"] = "Serie B"
    assert client.put("/api/settings/phase-profiles", json=first).status_code == 200
    again = client.get("/api/settings/phase-profiles").json()
    assert [p["name"] for p in again["profiles"]] == ["Predefinito", "Serie B", "Dilettanti"]
    assert again["starters"] == 1


def test_a_profile_with_a_starting_name_is_kept_as_it_is(client, home: Path):
    home.mkdir(parents=True, exist_ok=True)
    (home / "fasi.json").write_text(json.dumps({"version": 2, "default": "mio", "profiles": [
        {"id": "mio", "name": "femminile", "values": {"lineLowM": 28}}]}), encoding="utf-8")
    doc = client.get("/api/settings/phase-profiles").json()
    assert doc["profiles"] == [{"id": "mio", "name": "femminile", "values": {"lineLowM": 28}}, STARTERS[0], STARTERS[2]]
    assert json.loads((home / "fasi.json").read_text(encoding="utf-8"))["starters"] == 1


def test_profiles_round_trip_and_old_route_writes_the_default_profile(client, home: Path):
    doc = two_profiles()
    assert client.put("/api/settings/phase-profiles", json=doc).json() == stored(doc)
    assert client.get("/api/settings/phase-profiles").json() == stored(doc)
    assert client.get("/api/settings/phases").json() == {"lineHighM": 50, "fillLabels": False}
    assert client.put("/api/settings/phases", json={"lineHighM": 52}).json() == {"lineHighM": 52}
    saved = client.get("/api/settings/phase-profiles").json()
    assert saved["profiles"][1]["values"] == {"lineHighM": 52}
    assert saved["profiles"][0]["values"] == {"lineLowM": 30}                 # the other profile is untouched
    assert client.put("/api/settings/phases", json={"lineLowM": "alto"}).status_code == 422


@pytest.mark.parametrize("change, message", [
    (lambda d: d.update(default="nessuno"), "predefinito non esiste"),
    (lambda d: d["profiles"][1].update(name="predefinito"), "stesso nome"),
    (lambda d: d["profiles"][1].update(id="predefinito"), "stesso identificativo"),
    (lambda d: d["profiles"][0].update(values={"lineLowM": {"a": 1}}), "numeri"),
    (lambda d: d["profiles"][0].update(name="  "), "nome"),
    (lambda d: d["profiles"][0].update(id="Con Spazi"), "identificativo"),
    (lambda d: d.update(profiles=[]), "almeno un profilo"),
])
def test_bad_profiles_are_refused_and_change_nothing(client, change, message):
    assert client.put("/api/settings/phase-profiles", json=two_profiles()).status_code == 200
    bad = two_profiles()
    change(bad)
    answer = client.put("/api/settings/phase-profiles", json=bad)
    assert answer.status_code == 422 and message in answer.json()["detail"]
    assert client.get("/api/settings/phase-profiles").json() == stored(two_profiles())
    with pytest.raises(RulesError):
        validate(bad)


def test_a_damaged_file_is_read_as_far_as_it_goes():
    doc, old = normalize({"default": "x", "profiles": [{"id": "a", "name": "A", "values": {"k": "no"}}, "rotto",
                                                       {"id": "a", "name": "Doppio"}, {"id": "b", "name": "B", "values": {"k": 1}}]})
    assert not old
    assert doc == {"version": 2, "default": "a", "profiles": [{"id": "a", "name": "A", "values": {}},
                                                              {"id": "b", "name": "B", "values": {"k": 1}}]}
    assert normalize("rotto")[0]["profiles"] == [{"id": "predefinito", "name": "Predefinito", "values": {}}]


def test_profile_saved_into_a_folder_never_overwrites(client, tmp_path: Path):
    folder = tmp_path / "uscita"
    folder.mkdir()
    content = {"format": "matchmind-regole-fasi", "version": 1, "name": "Serie C", "values": {"lineLowM": 30}}
    first = client.post("/api/settings/phase-profiles/file", json={"folder": str(folder), "file_name": "Serie C: casa.json", "content": content})
    assert first.status_code == 200 and Path(first.json()["path"]).name == "Serie C casa.json"
    second = client.post("/api/settings/phase-profiles/file", json={"folder": str(folder), "file_name": "Serie C: casa.json", "content": content})
    assert Path(second.json()["path"]).name == "Serie C casa (2).json"
    assert json.loads(Path(second.json()["path"]).read_text(encoding="utf-8")) == content
    missing = client.post("/api/settings/phase-profiles/file", json={"folder": str(folder / "no"), "file_name": "x", "content": {}})
    assert missing.status_code == 404


def test_match_rules_are_stored_in_the_project(client):
    project = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()
    assert project["rules_profile"] == "" and project["rules_overrides"] == ""
    url = f"/api/projects/{project['id']}"
    got = client.patch(url, json={"rules_profile": "serie-c", "rules_overrides": {"lineLowM": 26, "fillLabels": False, "minScore": 0.55}}).json()
    assert got["rules_profile"] == "serie-c"
    assert json.loads(got["rules_overrides"]) == {"lineLowM": 26, "fillLabels": False, "minScore": 0.55}
    # Another change leaves the rules alone; an empty object takes the match back to its profile.
    assert json.loads(client.patch(url, json={"venue": "Stadio"}).json()["rules_overrides"])["lineLowM"] == 26
    assert client.patch(url, json={"rules_overrides": {}}).json()["rules_overrides"] == ""
    assert client.patch(url, json={"rules_profile": ""}).json()["rules_profile"] == ""
    assert client.patch(url, json={"rules_overrides": {"lineLowM": "basso"}}).status_code == 422
    assert client.patch(url, json={"rules_overrides": {f"k{i}": 1 for i in range(61)}}).status_code == 422
    assert client.patch(url, json={"rules_profile": "Con Spazi"}).status_code == 422


def test_migration_keeps_existing_projects(tmp_path: Path):
    path = tmp_path / "project.db"
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    for index in range(11):
        conn.executescript("BEGIN;\n" + db.MIGRATIONS[index] + "\n;\nCOMMIT;")
    conn.execute("INSERT INTO meta(key, value) VALUES('schema_version', '11')")
    conn.execute("INSERT INTO project(id, name, home_name, away_name, created_at, updated_at) VALUES('p1', 'Vecchia', 'A', 'B', 'x', 'x')")
    conn.commit()
    conn.close()
    db.forget_migrated()
    with db.opened(path) as c:
        row = c.execute("SELECT name, rules_profile, rules_overrides FROM project").fetchone()
        assert tuple(row) == ("Vecchia", "", "")
        assert db.current_version(c) == db.SCHEMA_VERSION
