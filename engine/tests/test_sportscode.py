"""Reading Sportscode / Hudl XML timelines (trama_match/external/sportscode)."""

from pathlib import Path

import pytest

from trama_match.external import sportscode

FIXTURES = Path(__file__).parent / "fixtures"


def test_a_timeline_written_by_matchmind_is_read_back():
    doc = sportscode.parse_file(FIXTURES / "sportscode_matchmind.xml")
    assert doc["file"] == "sportscode_matchmind.xml"
    first, second = doc["instances"]
    assert first == {"id": "1", "start": 12.4, "end": 31.0, "code": "FP · Costruzione bassa", "note": "",
                     "labels": [{"group": "Esito", "text": "Palla persa"}, {"group": "Squadra", "text": "Frosinone"}]}
    assert second["code"] == "Tiro subito"
    assert {"group": "Nota", "text": "Tiro & parata"} in second["labels"]
    assert doc["rows"] == [{"code": "FP · Costruzione bassa", "color": "#4c8dff"}, {"code": "Tiro subito", "color": "#f5c542"}]


def test_hand_made_files_are_read_tolerantly():
    xml = (
        "<?xml version='1.0' encoding='windows-1252'?>\r\n<file>\r\n<SESSION_INFO><start_time>x</start_time></SESSION_INFO>\r\n"
        "<ALL_INSTANCES>\r\n"
        "<instance><ID>7</ID><start>100,5</start><end>90</end><code>Tiro CASA</code>"
        "<label><text>10 Rossi</text></label><label><group>Esito</group><text>Più</text></label>"
        "<free_text>bella azione</free_text><pos_x>12</pos_x></instance>\r\n"
        "<instance><ID>8</ID><start></start><end>3</end><code>Senza inizio</code></instance>\r\n"
        "<instance><start>1</start><end>2</end><code>Prima</code></instance>\r\n"
        "</ALL_INSTANCES>\r\n<ROWS><row><code>Tiro CASA</code><R>255</R><G>0</G><B>0</B></row></ROWS></file>\r\n"
    ).encode("cp1252")
    doc = sportscode.parse(xml)
    assert [i["code"] for i in doc["instances"]] == ["Prima", "Tiro CASA"]      # sorted by start
    shot = doc["instances"][1]
    assert (shot["id"], shot["start"], shot["end"]) == ("7", 90.0, 100.5)        # decimal comma, end before start swapped
    assert shot["labels"] == [{"group": "", "text": "10 Rossi"}, {"group": "Esito", "text": "Più"}]
    assert shot["note"] == "bella azione"
    assert doc["instances"][0]["id"] == "3"                                       # no ID: the position in the file
    assert doc["skipped"] == 1
    assert doc["rows"] == [{"code": "Tiro CASA", "color": "#ff0000"}]


def test_bom_and_utf8_text():
    doc = sportscode.parse("﻿<?xml version=\"1.0\" encoding=\"utf-8\"?><file><ALL_INSTANCES><instance><start>1</start>"
                           "<end>2</end><code>Ripartenza</code></instance></ALL_INSTANCES></file>")
    assert doc["instances"][0]["code"] == "Ripartenza"
    assert sportscode.parse(b"\xef\xbb\xbf" + "<file><ALL_INSTANCES><instance><start>1</start><end>2</end><code>Già</code></instance></ALL_INSTANCES></file>".encode())["instances"][0]["code"] == "Già"


def test_a_file_with_the_phases_as_labels():
    """The analyst's real kind of file (anonymised): two rows, labels without a group, UTF-16 without declaration."""
    path = FIXTURES / "sportscode_labels.xml"
    doc = sportscode.parse_file(path)
    assert len(doc["instances"]) == 75 and doc["skipped"] == 0
    assert doc["rows"] == [{"code": "Possesso", "color": "#3890e0"}, {"code": "NonPossesso", "color": "#fc2910"}]
    assert [sum(i["code"] == c for i in doc["instances"]) for c in ("Possesso", "NonPossesso")] == [47, 28]
    labels = [label for i in doc["instances"] for label in i["labels"]]
    assert len(labels) == 227 and all(label["group"] == "" for label in labels)
    texts = {label["text"] for label in labels}
    assert {"Costruzione alta", "Transizione+", "Transizione-", "RimessaLaterale", "D'amario", "De Santis", "GolFatto", "Occ Avversario"} <= texts
    assert len(texts) == 34
    by_id = {i["id"]: i for i in doc["instances"]}
    # Several phase labels on one clip, a repeated one, in the order of the file.
    assert [label["text"] for label in by_id["19"]["labels"]] == ["Transizione-", "RimessaLaterale", "Transizione-", "RecuperoImmediato"]
    assert by_id["49"]["note"] == "da rivedere con la squadra"
    assert sum(bool(i["note"]) for i in doc["instances"]) == 5
    assert doc["instances"] == sorted(doc["instances"], key=lambda i: (i["start"], i["end"]))
    # Sportscode on the Mac writes UTF-16 with a BOM and no XML declaration.
    text = path.read_text(encoding="utf-8")
    for bom, encoding in ((b"\xff\xfe", "utf-16-le"), (b"\xfe\xff", "utf-16-be")):
        assert sportscode.parse(bom + text.encode(encoding)) == {k: v for k, v in doc.items() if k != "file"}


def test_large_files():
    body = "".join(f"<instance><ID>{i}</ID><start>{i}</start><end>{i + 5}</end><code>C{i % 7}</code></instance>" for i in range(5000))
    doc = sportscode.parse(f"<file><ALL_INSTANCES>{body}</ALL_INSTANCES></file>".encode())
    assert len(doc["instances"]) == 5000


@pytest.mark.parametrize("data, message", [
    (b'<?xml version="1.0"?><!DOCTYPE file [<!ENTITY a "x">]><file>&a;</file>', "DOCTYPE"),
    (b"<file><ALL_INSTANCES>", "non valido"),
    (b"<file><other/></file>", "Nessuna clip"),
    (b"<file><ALL_INSTANCES><instance><code>x</code></instance></ALL_INSTANCES></file>", "Nessuna clip leggibile"),
])
def test_refused_files(data, message):
    with pytest.raises(sportscode.SportscodeError, match=message):
        sportscode.parse(data)


def test_routes(client, tmp_path):
    project = client.post("/api/projects", json={"home_name": "Frosinone", "away_name": "Sassuolo"}).json()
    url = f"/api/projects/{project['id']}/sportscode/parse"
    doc = client.post(url, json={"path": str(FIXTURES / "sportscode_matchmind.xml")}).json()
    assert len(doc["instances"]) == 2
    text = (FIXTURES / "sportscode_matchmind.xml").read_text(encoding="utf-8")
    assert client.post(url, json={"text": text}).json()["instances"] == doc["instances"]
    bad = client.post(url, json={"path": str(tmp_path / "manca.xml")})
    assert bad.status_code == 422 and "File non trovato" in bad.json()["detail"]
    assert client.post(url, json={}).status_code == 422
    assert client.post("/api/projects/nessuno/sportscode/parse", json={"text": text}).status_code == 404

    assert client.get("/api/settings/sportscode").json() == {}
    mapping = {"codes": {"tiro casa": {"code": "tiro", "team": "home"}, "riscaldamento": {"ignore": True}}}
    assert client.put("/api/settings/sportscode", json=mapping).json() == mapping
    assert client.get("/api/settings/sportscode").json() == mapping
    assert client.put("/api/settings/sportscode", json={"codes": {"x": {"code": {"a": 1}}}}).status_code == 422
    assert client.put("/api/settings/sportscode", json={"altro": 1}).status_code == 422
    assert client.get("/api/settings/sportscode").json() == mapping
    # Label-level files: labels, the meaning of the rows and the options are saved next to the codes.
    full = mapping | {
        "labels": {"costruzione alta": {"kind": "phase", "code": "costruzione_bassa"}, "gol subito": {"kind": "outcome", "outcome": "gol", "team": "them"},
                   "d amario": {"kind": "player"}},
        "sides": {"possesso": {"ball": "us", "fallback": "sviluppo_medio"}, "non possesso": {"ball": "them", "fallback": ""}},
        "options": {"multi": "primary"},
    }
    assert client.put("/api/settings/sportscode", json=full).json() == full
    assert client.get("/api/settings/sportscode").json() == full
    assert client.put("/api/settings/sportscode", json=full | {"labels": {"x": {"kind": ["phase"]}}}).status_code == 422
    assert client.put("/api/settings/sportscode", json=full | {"sides": []}).status_code == 422
    assert client.put("/api/settings/sportscode", json=full | {"options": {"multi": {"a": 1}}}).status_code == 422
    assert client.get("/api/settings/sportscode").json() == full
