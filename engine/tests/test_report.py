from __future__ import annotations

import base64
import json
import stat
import sys
import types

import cv2
import numpy as np

from trama_match import claude


def _png(green: int = 130) -> str:
    img = np.zeros((60, 100, 3), np.uint8)
    img[:] = (60, green, 60)
    ok, buf = cv2.imencode(".png", img)
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode()


def test_report_crud_and_pdf(client):
    doc = client.post("/api/reports", json={"name": "Napoli - ultime 5", "team": "Napoli", "matches": []}).json()
    rid = doc["id"]
    assert client.get("/api/reports").json()[0]["id"] == rid
    doc["notes"] = "Attenzione alle palle inattive."
    assert client.put(f"/api/reports/{rid}", json=doc).json()["notes"].startswith("Attenzione")
    blocks = [
        {"type": "title", "text": "Napoli", "subtitle": "Ultime 5 partite · Serie A 2026/27"},
        {"type": "heading", "text": "Sintesi"},
        {"type": "paragraph", "text": "Squadra di possesso, pressing alto (PPDA 7,5) → recupera alto ≥ 3 volte."},
        {"type": "bullets", "items": ["Uno", "Due"]},
        {"type": "table", "columns": ["Data", "Avversario", "Ris."], "rows": [["04/10", "Lecce", "3-1 V"]]},
        {"type": "images", "items": [{"src": _png(), "caption": "FP"}, {"src": _png(90), "caption": "FNP"}]},
        {"type": "pagebreak"},
        {"type": "note", "text": "Fonti: football-data.co.uk"},
    ]
    r = client.post(f"/api/reports/{rid}/pdf", json={"blocks": blocks, "title": "Report Napoli", "file_name": "Report Napoli.pdf"})
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf"
    assert r.content.startswith(b"%PDF") and "Report%20Napoli.pdf" in r.headers["content-disposition"]
    assert r.content.count(b"/Subtype /Image") == 2
    assert client.delete(f"/api/reports/{rid}").status_code == 204
    assert client.get(f"/api/reports/{rid}").status_code == 404
    assert client.get("/api/reports/../etc").status_code == 404


def test_claude_key_is_private(client, tmp_path):
    assert client.get("/api/settings/claude").json()["configured"] is False
    assert client.put("/api/settings/claude", json={"api_key": "not-a-key"}).status_code == 422
    key = "sk-ant-api03-" + "a" * 40 + "WXYZ"
    out = client.put("/api/settings/claude", json={"api_key": key}).json()
    assert {k: out[k] for k in ("configured", "hint", "model", "storage")} == {
        "configured": True, "hint": "…WXYZ", "model": "claude-opus-5-5", "storage": "file"}
    assert "Portachiavi" in out["warning"]   # tests run without the Keychain (conftest): the key is in the file
    path = tmp_path / "home" / "segreti.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert key not in json.dumps(client.get("/api/settings/claude").json())
    assert client.delete("/api/settings/claude").json()["configured"] is False


def test_summary_without_key_and_with_a_fake_client(client, monkeypatch):
    rid = client.post("/api/reports", json={"name": "x"}).json()["id"]
    r = client.post(f"/api/reports/{rid}/summary", json={"facts": {"squadra": "Napoli"}})
    assert r.status_code == 502 and "Chiave API" in r.json()["detail"]

    client.put("/api/settings/claude", json={"api_key": "sk-ant-api03-" + "b" * 40})
    sent = {}
    answer = {k: "testo" for k in claude.SECTIONS}

    class Stream:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get_final_message(self):
            text = types.SimpleNamespace(type="text", text=json.dumps(answer))
            usage = types.SimpleNamespace(input_tokens=1200, output_tokens=800)
            return types.SimpleNamespace(stop_reason="end_turn", content=[text], model="claude-opus-5-5", usage=usage)

    class Messages:
        def stream(self, **kwargs):
            sent.update(kwargs)
            return Stream()

    class Fake:
        class AuthenticationError(Exception): ...
        class PermissionDeniedError(Exception): ...
        class RateLimitError(Exception): ...
        class APIStatusError(Exception): ...
        class APIConnectionError(Exception): ...

        def __init__(self, api_key):
            sent["api_key"] = api_key
            self.beta = types.SimpleNamespace(messages=Messages())

    fake = types.ModuleType("anthropic")
    for name in ("AuthenticationError", "PermissionDeniedError", "RateLimitError", "APIStatusError", "APIConnectionError"):
        setattr(fake, name, getattr(Fake, name))
    fake.Anthropic = Fake
    monkeypatch.setitem(sys.modules, "anthropic", fake)
    out = client.post(f"/api/reports/{rid}/summary", json={"facts": {"squadra": "Napoli", "partite": 5}}).json()
    assert out["costruzione"] == "testo" and out["inattive_contro"] == "testo" and out["_usage"]["output_tokens"] == 800
    assert set(sent["output_config"]["format"]["schema"]["required"]) == set(claude.SECTIONS)
    assert sent["model"] == "claude-opus-5-5" and sent["fallbacks"] == "default"
    assert sent["output_config"]["format"]["type"] == "json_schema"
    assert "Napoli" in sent["messages"][0]["content"]
    # A7: one comment at a time, only that block in the schema and in the request.
    answer = {"overview": "Sistema fisso."}
    out = client.post(f"/api/reports/{rid}/summary", json={"facts": {"squadra": "Napoli"}, "only": ["overview"]}).json()
    assert out["overview"] == "Sistema fisso." and "rosa" not in out
    assert sent["output_config"]["format"]["schema"]["required"] == ["overview"]
    assert "rosa:" not in sent["messages"][0]["content"] and "overview:" in sent["messages"][0]["content"]
    bad = client.post(f"/api/reports/{rid}/summary", json={"facts": {}, "only": ["nessuno"]})
    assert bad.status_code == 422 and "sconosciuto" in bad.json()["detail"]


def test_report_list_tells_reports_apart_and_preview_pages(client):
    import pytest

    nxt = {"home": "Parma", "away": "AS Roma", "date": "2026-11-22", "matchday": 12, "stadium": "Tardini"}
    rid = client.post("/api/reports", json={"name": "AS Roma · Team Report", "team": "AS Roma", "matches": [{"date": "2026-11-07"}], "next": nxt}).json()["id"]
    item = next(r for r in client.get("/api/reports").json() if r["id"] == rid)
    assert item["next"] == {"home": "Parma", "away": "AS Roma", "date": "2026-11-22", "matchday": 12}
    assert item["matches"] == 1 and item["team"] == "AS Roma" and item["created_at"]

    pytest.importorskip("pypdfium2")
    assert client.get(f"/api/reports/{rid}/preview/1").status_code == 404      # nothing built yet
    blocks = [{"type": "section", "text": "1 - LA ROSA", "ref": "section:rosa"}, {"type": "comment", "text": "Bene.", "ref": "comment:rosa"},
              {"type": "pagebreak"}, {"type": "paragraph", "text": "Seconda pagina"}]
    info = client.post(f"/api/reports/{rid}/preview", json={"blocks": blocks, "title": "T"}).json()
    assert info["pages"] == 2 and info["version"]
    assert {m["ref"] for m in info["marks"]} == {"section:rosa", "comment:rosa"}
    page = client.get(f"/api/reports/{rid}/preview/2?width=400")
    assert page.status_code == 200 and page.headers["content-type"] == "image/png" and page.content[:4] == b"\x89PNG"
    assert client.get(f"/api/reports/{rid}/preview/3").status_code == 404
    assert client.post(f"/api/reports/{rid}/preview", json={"blocks": [{"type": "table", "columns": [], "rows": []}]}).status_code == 422
    assert client.post("/api/reports/nope/preview", json={"blocks": []}).status_code == 404
    # The preview file goes away with the report.
    assert client.delete(f"/api/reports/{rid}").status_code == 204


def test_placeholder_comment_is_drawn_grey_only_when_marked(tmp_path):
    """A7: the preview's empty comments ("placeholder") use their own style; a normal comment is unchanged."""
    from trama_match import report_pdf

    flows = report_pdf.flowables([{"type": "comment", "text": "Commento vuoto: clic per scriverlo", "placeholder": True},
                                  {"type": "comment", "text": "Pressa alto."}])
    assert [f.style.name for f in flows] == ["placeholder", "comment"]
