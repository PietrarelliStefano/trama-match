"""Link to the Trama suite: nothing on the network unless linked, token never in a file, idempotent queue."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from trama_match import trama_link
from trama_match.trama_link import contract
from trama_match.trama_link.client import LinkError
from trama_match.trama_link.store import MemoryStore

ORG = "6f1c1b1e-0000-4000-8000-0000000000a0"
TEAM = "6f1c1b1e-0000-4000-8000-0000000000a1"
P1 = "6f1c1b1e-0000-4000-8000-0000000000a2"
VENDOR = Path(__file__).resolve().parents[2] / "vendor" / "trama"


class FakeSuite:
    """Stands for Supabase: records every call, can go offline, expires access tokens on demand."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, Any]] = []
        self.offline = False
        self.expire_next = False
        self.analyses: dict[str, Any] = {}
        self.boards: list[Any] = []

    def __call__(self, method: str, url: str, headers: dict[str, str], body: bytes | None):
        if self.offline:
            raise LinkError("Trama non è raggiungibile: controlla la connessione.", offline=True)
        data = json.loads(body) if body else None
        self.calls.append((method, url, data))
        if "/auth/v1/token" in url:
            if "grant_type=pkce" in url and data["auth_code"] != "codice-buono":
                return 400, {"error": "invalid_grant"}
            return 200, {"access_token": f"a{len(self.calls)}", "refresh_token": f"r{len(self.calls)}",
                         "user": {"id": "u1", "email": "mister@example.test"}}
        if self.expire_next:
            self.expire_next = False
            return 401, {"message": "JWT expired"}
        assert headers["authorization"].startswith("Bearer a")
        if url.endswith("/rpc/match_teams"):
            return 200, [{"team_id": TEAM, "org_id": ORG, "team_name": "U19", "org_name": "Società"}]
        if url.endswith("/rpc/match_model"):
            return 200, {"schema": "match-model/1", "org_id": ORG, "version": "v1", "tags": [], "teams": [],
                         "principles": [{"id": P1, "parent_id": None, "phase": "transition_neg", "name": "Riaggressione", "sort": 0}]}
        if url.endswith("/rpc/upsert_tag_mapping"):
            return 200, len(data["p_rows"])
        if "/rest/v1/boards" in url:
            assert headers.get("prefer") == "return=representation"
            self.boards.append(data)
            return 201, [{"id": "6f1c1b1e-0000-4000-8000-0000000000b0"}]
        if url.endswith("/rpc/submit_match_analysis"):
            payload = data["p_payload"]
            self.analyses[payload["client_id"]] = payload
            return 200, {"id": "6f1c1b1e-0000-4000-8000-0000000000ff", "findings": len(payload["findings"]), "rejected": []}
        return 404, {"message": "sconosciuta"}


@pytest.fixture()
def env(tmp_path: Path):
    suite = FakeSuite()
    tokens = MemoryStore()
    app = FastAPI()
    trama_link.register(app, tmp_path, tokens=tokens, transport=suite)
    with TestClient(app, base_url="http://127.0.0.1:8765") as client:
        yield client, suite, tokens, tmp_path


SUMMARY = {
    "event_id": None, "opponent": "Avversaria", "played_on": "2026-11-14", "competition": None,
    "score_for": 1, "score_against": 3, "analyzed_minutes": 90,
    "findings": [{"principle_id": P1, "outcome": "negative", "clip_count": 6, "total_seconds": 71, "minutes": [8, 23]}],
}


def link_up(client: TestClient) -> None:
    assert client.put("/api/trama/settings", json={"url": "https://x.supabase.co", "key": "pubblica"}).status_code == 200
    url = client.post("/api/trama/login").json()["url"]
    assert "code_challenge_method=s256" in url and "127.0.0.1%3A8765%2Fapi%2Ftrama%2Fcallback" in url
    state = url.split("stato%3D")[1].split("&")[0]
    assert "collegato" in client.get(f"/api/trama/callback?code=codice-buono&stato={state}").text
    teams = client.get("/api/trama/teams").json()
    assert client.put("/api/trama/team", json=teams[0]).json()["team_name"] == "U19"


def test_unlinked_engine_never_calls_the_network(env):
    client, suite, _tokens, _home = env
    assert client.get("/api/trama/status").json()["linked"] is False
    assert client.get("/api/trama/model").json() == {}
    assert client.get("/api/trama/suggest-event?played_on=2026-11-14").json() == []
    assert client.post("/api/trama/flush").json()["sent"] == []
    assert client.post("/api/trama/send", json={"project_id": "p", "summary": SUMMARY}).status_code == 409
    assert suite.calls == []


def test_sign_in_keeps_the_token_out_of_files_and_caches_the_model(env):
    client, suite, tokens, home = env
    link_up(client)
    status = client.get("/api/trama/status").json()
    assert status["linked"] and status["email"] == "mister@example.test" and status["principles"] == 1
    refresh = tokens.get()
    assert refresh
    on_disk = "".join(p.read_text(encoding="utf-8") for p in home.rglob("*") if p.is_file())
    assert refresh not in on_disk and "access_token" not in on_disk
    suite.offline = True                                   # offline: the cached model still answers
    assert client.get("/api/trama/model?refresh=1").json()["principles"][0]["name"] == "Riaggressione"
    # A used or foreign callback is refused.
    assert client.get("/api/trama/callback?code=codice-buono&stato=inventato").status_code == 400


def test_summary_is_validated_queued_offline_and_sent_once(env):
    client, suite, _tokens, home = env
    link_up(client)
    bad = {**SUMMARY, "players": ["Nome Cognome"]}
    assert client.post("/api/trama/send", json={"project_id": "p1", "summary": bad}).status_code == 422
    suite.offline = True
    queued = client.post("/api/trama/send", json={"project_id": "p1", "summary": SUMMARY}).json()
    assert queued["state"] == "queued" and client.get("/api/trama/sent/p1").json()["state"] == "queued"
    suite.offline = False
    suite.expire_next = True                               # an expired access token is refreshed and the call retried
    assert client.post("/api/trama/flush").json()["sent"]
    assert client.get("/api/trama/sent/p1").json()["state"] == "sent"
    again = client.post("/api/trama/send", json={"project_id": "p1", "summary": {**SUMMARY, "score_for": 2}}).json()
    assert again["state"] == "sent" and len(suite.analyses) == 1          # same client_id: replaced, not doubled
    sent = next(iter(suite.analyses.values()))
    assert sent["score_for"] == 2 and sent["team_id"] == TEAM and set(sent) == set(contract.FIELDS)
    assert not list((home / "trama" / "coda").glob("*.json"))


def test_mapping_is_kept_locally_and_synced_when_linked(env):
    client, suite, _tokens, _home = env
    mapping = {"mo:transizione:riaggressione:o": {"principle_id": P1, "outcome": "negative"}}
    assert client.put("/api/trama/mapping", json=mapping).json() == {"mapping": mapping, "synced": False}
    assert client.put("/api/trama/mapping", json={"x": {"principle_id": P1, "outcome": "boh"}}).status_code == 422
    link_up(client)
    assert client.put("/api/trama/mapping", json=mapping).json()["synced"] is True
    rows = [c for c in suite.calls if c[1].endswith("/rpc/upsert_tag_mapping")][-1][2]["p_rows"]
    assert rows == [{"match_tag": "mo:transizione:riaggressione:o", "principle_id": P1, "default_outcome": "negative"}]
    client.post("/api/trama/logout")
    assert client.get("/api/trama/status").json()["linked"] is False


def test_contract_matches_the_vendored_schema():
    """`contract.py` and vendor/trama (generated by the suite) must list the same fields."""
    schema = json.loads((VENDOR / "match-analysis-1.schema.json").read_text(encoding="utf-8"))
    assert schema["additionalProperties"] is False
    assert set(schema["required"]) == set(contract.FIELDS) == set(schema["properties"])
    finding = schema["properties"]["findings"]["items"]
    assert set(finding["required"]) == set(contract.FINDING_FIELDS) and finding["additionalProperties"] is False
    assert tuple(finding["properties"]["outcome"]["enum"]) == contract.OUTCOMES
    ok = contract.validate({**SUMMARY, "schema": "match-analysis/1", "client_id": P1, "team_id": TEAM, "app_version": "1"})
    assert ok["findings"][0]["clip_count"] == 6
    with pytest.raises(contract.BadSummary):
        contract.validate({**ok, "analyzed_minutes": 0})


def test_vendored_files_were_not_edited_by_hand():
    import hashlib

    manifest = json.loads((VENDOR / "MANIFEST.json").read_text(encoding="utf-8"))
    for name, digest in manifest["files"].items():
        assert hashlib.sha256((VENDOR / name).read_bytes()).hexdigest() == digest, name


def test_board_from_a_match_is_saved_among_the_users_boards(env):
    """R6: a board/2 document reaches the user's boards (their own table, no names) and the link opens it in Trama."""
    api, suite, _tokens, _home = env
    board = {"schema": "board/2", "title": "x", "entities": [], "phases": []}
    assert api.post("/api/trama/board", json={"title": "Azione", "doc": board}).status_code == 409
    link_up(api)
    assert api.post("/api/trama/board", json={"title": "Azione", "doc": {"schema": "board/1"}}).status_code == 422
    r = api.post("/api/trama/board", json={"title": "Uscita al 12'", "doc": board})
    assert r.status_code == 200
    assert r.json()["url"] == "https://tramafootball.app/#/b/6f1c1b1e-0000-4000-8000-0000000000b0"
    sent = suite.boards[-1]
    assert sent["schema"] == "board/2" and sent["title"] == "Uscita al 12'" and sent["doc"]["title"] == "Uscita al 12'"


def test_an_old_app_address_saved_is_read_as_the_new_one(env):
    """The suite moved (mind-gilt.vercel.app → trama-football.vercel.app → tramafootball.app): a saved old address follows."""
    api, _suite, _tokens, home = env
    link_up(api)
    for old in ("https://mind-gilt.vercel.app", "https://trama-football.vercel.app/"):
        settings = json.loads((home / "trama.json").read_text(encoding="utf-8"))
        settings["app_url"] = old
        (home / "trama.json").write_text(json.dumps(settings), encoding="utf-8")
        assert api.get("/api/trama/status").json()["app_url"] == "https://tramafootball.app"
