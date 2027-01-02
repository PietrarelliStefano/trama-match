from __future__ import annotations

import base64
import json
import stat
import sys
import types

from pathlib import Path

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
    # R1: each comment is a framed paragraph (a bar at the left) followed by a spacer.
    paras = [f._cellvalues[0][0] for f in flows if isinstance(f, report_pdf.Table)]
    assert [p.style.name for p in paras] == ["placeholder", "comment"]


JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


def _real_jpeg(w: int = 160, h: int = 90) -> bytes:
    ok, buf = cv2.imencode(".jpg", np.full((h, w, 3), 90, np.uint8))
    assert ok
    return buf.tobytes()


def _moment(mid: str, **extra) -> dict:
    return {"id": mid, "project_id": "p1", "video_id": "v1", "t": 12.5, "match": "Casa – Ospite", "date": "2026-12-20",
            "minute": "30'", "score": "0–0", "title": "Costruzione bassa", "observation": "", "implication": "",
            "still": f"moment-{mid}-fermo.jpg", "field": f"moment-{mid}-campo.jpg", **extra}


def test_report_moment_files_and_moments(client):
    """F10b: pictures of the key moments next to the report, at most 12 moments, taken out with their pictures."""
    rid = client.post("/api/reports", json={"name": "R", "team": "Casa"}).json()["id"]
    base = f"/api/reports/{rid}"
    assert client.get(base).json()["moments"] == []
    # Names, content and size.
    assert client.put(f"{base}/files/report.json", content=JPEG).status_code in (404, 422)
    assert client.put(f"{base}/files/moment-a1-altro.jpg", content=JPEG).status_code == 422
    assert client.put(f"{base}/files/..%2Freport.json", content=JPEG).status_code in (404, 422)
    assert client.put(f"{base}/files/moment-a1-fermo.jpg", content=b"\x89PNG\r\n\x1a\n").status_code == 422
    assert client.put(f"{base}/files/moment-a1-fermo.jpg", content=JPEG + b"\x00" * (4 * 1024 * 1024)).status_code == 422
    assert client.get(f"{base}/files/report.json").status_code == 404
    # A moment without its picture does not go in.
    assert client.post(f"{base}/moments", json=_moment("a1")).status_code == 422
    assert client.put(f"{base}/files/moment-a1-fermo.jpg", content=JPEG).status_code == 204
    res = client.post(f"{base}/moments", json=_moment("a1"))
    assert res.status_code == 201, res.text
    [m] = res.json()["moments"]
    assert m["field"] is None   # its top-down view was not sent
    assert client.get(f"{base}/files/moment-a1-fermo.jpg").content == JPEG
    assert client.post(f"{base}/moments", json=_moment("a1")).status_code == 422   # twice
    # A save from a page that has not seen it keeps it; the texts and the order of the page win for the ones it has.
    saved = client.put(base, json={**client.get(base).json(), "moments": []}).json()
    assert [x["id"] for x in saved["moments"]] == ["a1"]
    saved = client.put(base, json={**saved, "moments": [{**saved["moments"][0], "observation": "Esce dal basso", "field": "moment-a1-campo.jpg"}]}).json()
    assert saved["moments"][0]["observation"] == "Esce dal basso"
    assert saved["moments"][0]["field"] is None   # the pictures are always the engine's
    # At most 12.
    for k in range(2, 13):
        assert client.put(f"{base}/files/moment-a{k}-fermo.jpg", content=JPEG).status_code == 204
        assert client.post(f"{base}/moments", json=_moment(f"a{k}")).status_code == 201
    assert client.put(f"{base}/files/moment-a13-fermo.jpg", content=JPEG).status_code == 422
    assert len(client.get(base).json()["moments"]) == 12
    # Taken out: the pictures go too.
    home = Path(client.get("/api/health").json()["home"])
    assert (home / "report" / rid / "moment-a1-fermo.jpg").is_file()
    res = client.delete(f"{base}/moments/a1")
    assert res.status_code == 200 and [x["id"] for x in res.json()["moments"]][0] == "a2"
    assert not (home / "report" / rid / "moment-a1-fermo.jpg").exists()
    assert client.delete(f"{base}/moments/a1").status_code == 404
    # A save still holding the moment taken out does not bring it back.
    stale = {**client.get(base).json(), "moments": [_moment("a1"), _moment("a2")]}
    assert "a1" not in [x["id"] for x in client.put(base, json=stale).json()["moments"]]
    assert client.delete(base).status_code == 204
    assert not (home / "report" / rid).exists()


def test_a_moment_goes_in_match_and_time_order(client):
    rid = client.post("/api/reports", json={"name": "R", "team": "Casa"}).json()["id"]
    base = f"/api/reports/{rid}"
    for mid, date, t in (("d1", "2026-12-20", 50.0), ("d2", "2026-12-13", 10.0), ("d3", "2026-12-20", 20.0)):
        client.put(f"{base}/files/moment-{mid}-fermo.jpg", content=JPEG)
        assert client.post(f"{base}/moments", json=_moment(mid, date=date, t=t)).status_code == 201
    assert [m["id"] for m in client.get(base).json()["moments"]] == ["d2", "d3", "d1"]


def test_normalize_keeps_moments():
    from trama_match import reports
    doc = reports.normalize({"moments": [_moment("b1"), {"id": "../x"}, _moment("b1"), _moment("b2", still="altro.jpg"), "x",
                                         _moment("b3", field="moment-zz-campo.jpg", score="")]})
    assert [m["id"] for m in doc["moments"]] == ["b1", "b3"]
    assert doc["moments"][1]["field"] is None and doc["moments"][1]["score"] is None
    assert doc["sections"]["momenti"] is True
    assert reports.normalize({})["moments"] == []


def test_normalize_safe_only_and_the_numbers_section():
    """R1: «Solo dati sicuri» is on unless turned off; «Risultati e numeri» is a section like the others."""
    from trama_match import reports
    assert reports.normalize({})["safe_only"] is True
    assert reports.normalize({"safe_only": False})["safe_only"] is False
    assert reports.normalize({"safe_only": "no"})["safe_only"] is True
    assert reports.normalize({})["sections"]["numeri"] is True
    assert reports.normalize({"sections": {"numeri": False}})["sections"]["numeri"] is False


def test_report_file_in_the_pdf_and_a_moment_never_split(client):
    rid = client.post("/api/reports", json={"name": "R", "team": "Casa"}).json()["id"]
    base = f"/api/reports/{rid}"
    assert client.put(f"{base}/files/moment-c1-fermo.jpg", content=_real_jpeg()).status_code == 204
    image = {"type": "image", "report_file": "moment-c1-fermo.jpg"}
    res = client.post(f"{base}/pdf", json={"blocks": [image]})
    assert res.status_code == 200, res.text
    assert b"/Subtype /Image" in res.content or b"/Image" in res.content
    assert client.post(f"{base}/pdf", json={"blocks": [{"type": "image", "report_file": "../report.json"}]}).status_code == 422
    # A missing picture is left out, not an empty frame.
    assert client.post(f"{base}/pdf", json={"blocks": [{"type": "image", "report_file": "moment-zz-fermo.jpg"}, {"type": "paragraph", "text": "x"}]}).status_code == 200


def test_box_with_keep_moves_whole_to_the_next_page(tmp_path):
    from trama_match import report_pdf
    filler = [{"type": "paragraph", "text": "Riga di riempimento. " * 30} for _ in range(7)]
    moment = {"type": "box", "keep": True, "border": False, "ref": "moment", "items": [
        {"type": "subheading", "text": "Costruzione bassa · 30' · 0–0"},
        *[{"type": "paragraph", "text": "Osservazione del momento. " * 12} for _ in range(4)],
    ]}
    result = report_pdf.build_pdf([*filler, moment], tmp_path / "r.pdf", "R", "")
    pages = {m["page"] for m in result.marks if m["ref"] == "moment"}
    assert len(pages) == 1
    loose = {**moment, "keep": False}
    loose_pages = {m["page"] for m in report_pdf.build_pdf([*filler, loose], tmp_path / "s.pdf", "R", "").marks if m["ref"] == "moment"}
    assert len(loose_pages) == 2   # without keep it would have been split


def test_report_clip_notes_and_pictures(client):
    """R2: explanations and pictures of the clips change only through their routes; a save never undoes them."""
    from trama_match.reports import ReportStore, clip_file
    rid = client.post("/api/reports", json={"name": "R", "team": "Casa"}).json()["id"]
    base = f"/api/reports/{rid}"
    doc = client.get(base).json()
    assert doc["clip_links"] == [] and doc["clip_notes"] == {} and doc["clip_images"] == {}
    # Links come from the page.
    doc = client.put(base, json={**doc, "clip_links": [{"project_id": "p1", "sequence_id": "s1"}, {"project_id": "../x", "sequence_id": "s"}]}).json()
    assert doc["clip_links"] == [{"project_id": "p1", "sequence_id": "s1"}]
    # Notes only through their route, with a valid key.
    assert client.put(f"{base}/clip-notes", json={"key": "../x", "explanation": "a"}).status_code == 422
    res = client.put(f"{base}/clip-notes", json={"key": "s1:i1", "explanation": "Esce dal basso", "lesson": "Attaccare il terzino"})
    assert res.status_code == 200 and res.json()["clip_notes"]["s1:i1"]["lesson"] == "Attaccare il terzino"
    stale = {**doc, "clip_notes": {"s1:i1": {"explanation": "vecchio", "lesson": ""}, "s1:i9": {"explanation": "x", "lesson": ""}}}
    saved = client.put(base, json=stale).json()
    assert saved["clip_notes"] == {"s1:i1": {"explanation": "Esce dal basso", "lesson": "Attaccare il terzino"}}
    # Pictures only from the engine (the export of a freeze), never through the files route.
    assert client.put(f"{base}/files/{clip_file('s1:i1')}", content=JPEG).status_code == 422
    home = Path(client.get("/api/health").json()["home"])
    ReportStore(home).set_clip_image(rid, "s1:i1", JPEG)
    assert client.get(f"{base}/files/{clip_file('s1:i1')}").content == JPEG
    saved = client.put(base, json={**saved, "clip_images": {}}).json()
    assert saved["clip_images"] == {"s1:i1": clip_file("s1:i1")}
    # Both texts empty: the note goes, the picture stays.
    assert client.put(f"{base}/clip-notes", json={"key": "s1:i1"}).json()["clip_notes"] == {}
    # Taken out: picture too.
    assert client.delete(f"{base}/clips/s1:i1").status_code == 200
    assert not (home / "report" / rid / clip_file("s1:i1")).exists()
    assert client.delete(f"{base}/clips/s1:i1").status_code == 404

