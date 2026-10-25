from __future__ import annotations

import json
import os
import time

import pytest

from matchmind import opendata
from matchmind.opendata import football_data, form, names, understat

CSV = """Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR,HS,AS,HST,AST,HF,AF,HC,AC,HY,AY,HR,AR,B365H
I1,23/08/2026,18:30,Napoli,Frosinone,3,0,H,1,0,H,18,6,8,1,10,14,7,2,1,3,0,0,1.3
I1,30/08/2026,20:45,Inter,Napoli,1,1,D,0,1,A,12,11,4,5,12,9,5,4,2,2,0,0,2.1
I1,13/09/2026,15:00,Napoli,Milan,2,1,H,1,1,D,14,9,6,3,11,13,6,3,1,2,0,1,2.0
I1,20/09/2026,18:00,Genoa,Napoli,0,2,A,0,0,D,7,15,2,6,15,8,3,8,3,1,0,0,4.5
I1,27/09/2026,20:45,Napoli,Roma,0,1,A,0,1,A,16,8,3,4,9,12,9,2,0,2,0,0,1.9
I1,04/10/2026,15:00,Lecce,Napoli,1,3,A,1,1,D,9,17,3,7,13,10,2,6,2,1,0,0,5.0
I1,18/10/2026,,Napoli,Juventus,,,,,,,,,,,,,,,,,,,2.2
"""


def understat_payload():
    def h(date, venue, xg, xga, att, d):
        return {"h_a": venue, "xG": xg, "xGA": xga, "ppda": {"att": att, "def": d}, "deep": 9, "date": f"{date} 20:45:00"}
    return {"teams": {"1": {"id": "1", "title": "Napoli", "history": [
        h("2026-09-13", "h", 1.9, 0.8, 200, 25), h("2026-09-20", "a", 2.2, 0.4, 180, 20),
        h("2026-09-27", "h", 1.6, 1.1, 210, 21), h("2026-10-04", "a", 2.5, 0.9, 150, 20),
    ]}}}


def test_football_data_parsing_and_team_view():
    rows = football_data.parse(CSV.encode())
    assert len(rows) == 6  # the unplayed match is skipped
    assert football_data.season_code(2026) == "2627"
    last = football_data.last_matches(rows, "Napoli", 3)
    assert [m["date"] for m in last] == ["2026-10-04", "2026-09-27", "2026-09-20"]
    lecce = last[0]
    assert (lecce["venue"], lecce["opponent"], lecce["goals_for"], lecce["goals_against"], lecce["result"]) == ("trasferta", "Lecce", 3, 1, "V")
    assert lecce["for"]["tiri"] == 17 and lecce["against"]["corner"] == 2
    assert football_data.last_matches(rows, "Napoli", 5, before="2026-09-20")[0]["opponent"] == "Milan"


def test_understat_json_and_legacy_page():
    from_json = understat.parse(json.dumps(understat_payload()).encode())
    assert from_json["Napoli"][0] == {"date": "2026-09-13", "venue": "casa", "xg": 1.9, "xga": 0.8, "ppda": 8.0, "deep": 9}
    escaped = json.dumps(understat_payload()["teams"]).encode("unicode_escape").decode().replace('"', "\\x22")
    html = f"<script>var teamsData = JSON.parse('{escaped}');</script>".encode()
    assert understat.parse(html)["Napoli"][1]["ppda"] == 9.0


def test_team_names_across_sources():
    assert names.best_match("Bayern Monaco", ["Dortmund", "Bayern Munich", "Leverkusen"]) == "Bayern Munich"
    assert names.best_match("Borussia Dortmund", ["Dortmund", "Bayern Munich"]) == "Dortmund"
    assert names.best_match("SSC Napoli", ["Napoli", "Inter"]) == "Napoli"
    assert names.best_match("AC Milan", ["Inter", "Milan"]) == "Milan"
    assert names.best_match("Frosinone", ["Napoli", "Inter"]) is None
    # Understat vs football-data.co.uk spellings.
    assert names.best_match("RasenBallsport Leipzig", ["RB Leipzig", "Leverkusen"]) == "RB Leipzig"
    assert names.best_match("FC Cologne", ["FC Koln", "Hoffenheim"]) == "FC Koln"
    assert names.best_match("Borussia M.Gladbach", ["Dortmund", "M'gladbach"]) == "M'gladbach"
    assert names.best_match("Mainz 05", ["Mainz", "Augsburg"]) == "Mainz"
    assert names.best_match("VfB Stuttgart", ["Stuttgart", "Freiburg"]) == "Stuttgart"


def test_recent_form_joins_sources_and_survives_missing_xg(tmp_path, monkeypatch):
    calls = []

    def fake_fetch(url, cache, max_age=0, timeout=0, headers=None):
        calls.append(url)
        if "football-data" in url:
            return CSV.encode(), False
        if "getLeagueData" in url:
            return json.dumps(understat_payload()).encode(), False
        raise opendata.SourceError("not used")

    monkeypatch.setattr(football_data, "fetch", fake_fetch)
    monkeypatch.setattr(understat, "fetch", fake_fetch)
    out = form.recent("serie_a", 2026, "Napoli", tmp_path, n=5)
    assert [m["opponent"] for m in out["matches"]] == ["Lecce", "Roma", "Genoa", "Milan", "Inter"]
    assert out["matches"][0]["xg"] == 2.5 and out["matches"][0]["ppda"] == 7.5
    assert "xg" not in out["matches"][4]  # no Understat row for that date
    assert out["warnings"] == [] and out["season"] == "2026/27"

    def offline_understat(url, cache, max_age=0, timeout=0, headers=None):
        raise opendata.SourceError("offline")

    monkeypatch.setattr(understat, "fetch", offline_understat)
    out = form.recent("serie_a", 2026, "Napoli", tmp_path, n=2)
    assert len(out["matches"]) == 2 and "xg" not in out["matches"][0]
    assert out["warnings"] and "xG" in out["warnings"][0]


def test_fetch_uses_cache_and_stale_copy(tmp_path, monkeypatch):
    cache = tmp_path / "x.csv"
    cache.write_bytes(b"old")
    assert opendata.fetch("https://example.invalid/x", cache) == (b"old", False)  # fresh enough
    old = time.time() - 10 * 24 * 3600
    os.utime(cache, (old, old))

    def boom(*a, **k):
        raise OSError("offline")

    monkeypatch.setattr(opendata.urllib.request, "urlopen", boom)
    assert opendata.fetch("https://example.invalid/x", cache) == (b"old", True)  # stale but better than nothing
    cache.unlink()
    with pytest.raises(opendata.SourceError):
        opendata.fetch("https://example.invalid/x", cache)
    assert opendata.season_start((2026, 10)) == 2026 and opendata.season_start((2027, 3)) == 2026
