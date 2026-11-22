"""The weights of the order of importance: one file per installation, like the rules of the phases."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from trama_match.api.app import create_app
from trama_match.config import Settings


@pytest.fixture()
def home(tmp_path: Path) -> Path:
    return tmp_path / "home"


@pytest.fixture()
def client(home: Path):
    with TestClient(create_app(Settings(home=home, host="127.0.0.1", port=0, static_dir=None))) as test_client:
        yield test_client


def test_ranking_weights_are_saved_per_installation(client, home: Path):
    assert client.get("/api/settings/ranking").json() == {}
    weights = {"outBox": 0.9, "windowS": 12, "useLearned": True, "learned_outcome": -1.25}
    assert client.put("/api/settings/ranking", json=weights).json() == weights
    assert client.get("/api/settings/ranking").json() == weights
    assert json.loads((home / "classifica.json").read_text(encoding="utf-8")) == weights
    assert client.put("/api/settings/ranking", json={"outBox": {"a": 1}}).status_code == 422
    assert client.put("/api/settings/ranking", json={"outBox": "alto"}).status_code == 422
    assert client.put("/api/settings/ranking", json={f"k{i}": i for i in range(61)}).status_code == 422
    assert client.get("/api/settings/ranking").json() == weights          # a refused save changes nothing
    assert client.put("/api/settings/ranking", json={}).json() == {}      # «Ripristina predefiniti»
    assert client.get("/api/settings/ranking").json() == {}
    assert client.get("/api/settings/phases").json() == {}                # the rules of the phases are another file


def test_a_broken_file_reads_as_the_defaults(client, home: Path):
    home.mkdir(parents=True, exist_ok=True)
    (home / "classifica.json").write_text("{non json", encoding="utf-8")
    assert client.get("/api/settings/ranking").json() == {}
    (home / "classifica.json").write_text("[1, 2]", encoding="utf-8")
    assert client.get("/api/settings/ranking").json() == {}
