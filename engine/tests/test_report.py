from __future__ import annotations

import base64
import json
import stat
import sys
import types

import cv2
import numpy as np

from matchmind import claude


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
    assert out == {"configured": True, "hint": "…WXYZ", "model": "claude-opus-5-5"}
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
    answer = {k: "testo" for k in claude.SECTIONS} | {"punti_forza": ["a"], "punti_deboli": ["b"], "indicazioni": ["c"]}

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
    assert out["sintesi"] == "testo" and out["_usage"]["output_tokens"] == 800
    assert sent["model"] == "claude-opus-5-5" and sent["fallbacks"] == "default"
    assert sent["output_config"]["format"]["type"] == "json_schema"
    assert "Napoli" in sent["messages"][0]["content"]


def test_pdf_is_set_smaller_to_fit_the_page_limit(tmp_path):
    from matchmind import report_pdf

    para = "Il blocco medio si alza dopo il recupero palla e la squadra accorcia in avanti con i centrocampisti. " * 6
    blocks = [{"type": "title", "text": "Sassuolo", "subtitle": "Report squadra · ultime 5 partite"}]
    for k in range(9):
        blocks += [{"type": "heading", "text": f"Sezione {k + 1}"}, {"type": "paragraph", "text": para},
                   {"type": "table", "columns": ["A", "B"], "rows": [[str(i), "x"] for i in range(14)]}]
    free = report_pdf.build(blocks, tmp_path / "libero.pdf", "Report", "MatchMind")
    fitted = report_pdf.build(blocks, tmp_path / "tre.pdf", "Report", "MatchMind", max_pages=3)
    assert report_pdf.page_count(free) > 3
    assert report_pdf.page_count(fitted) < report_pdf.page_count(free)
    assert report_pdf.STYLES["paragraph"].fontSize == report_pdf._make_styles()["paragraph"].fontSize   # back to normal for the next report
