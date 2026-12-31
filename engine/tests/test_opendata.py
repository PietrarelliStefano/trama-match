from __future__ import annotations

import json
import os
import time

import pytest

from trama_match import opendata
from trama_match.opendata import football_data, form, names, understat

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


def _league_doc():
    def m(id_, date, h, a, gh, ga, played=True):
        return {"id": id_, "isResult": played, "datetime": f"{date} 18:45:00", "h": {"title": h}, "a": {"title": a},
                "goals": {"h": str(gh) if played else None, "a": str(ga) if played else None}}
    return {"teams": {}, "dates": [
        m("31600", "2026-09-20", "Parma Calcio 1913", "Lazio", 1, 1),
        m("31635", "2026-10-24", "Lazio", "Parma Calcio 1913", 2, 0),
        m("31700", "2026-11-08", "Lazio", "Roma", 0, 0, played=False),
    ]}


def _match_doc():
    def p(id_, name, pos, order, time, out="0"):
        return {"id": id_, "player": name, "position": pos, "positionOrder": str(order), "time": str(time), "roster_out": out}
    home = {v["id"]: v for v in [p("1", "Christos Mandas", "GK", 1, 90), p("2", "Gustav Isaksen", "FWR", 14, 78),
                                 p("3", "Alfonso", "Sub", 17, 12, out="2"), p("4", "Josip Sutalo", "DC", 3, 90), p("5", "Kenneth Taylor", "DMC", 9, 72)]}
    away = {"9": p("9", "Zion Suzuki", "GK", 1, 90), "10": p("10", "Ange-Yoan Bonny", "FW", 15, 90)}
    return {"rosters": {"h": home, "a": away}, "shots": {}}


def test_lineups_find_match_and_import(tmp_path, monkeypatch):
    from trama_match.opendata import lineups

    def fake_fetch(url, cache, max_age=0, timeout=0, headers=None):
        assert headers and headers.get("X-Requested-With") == "XMLHttpRequest"
        doc = _league_doc() if "getLeagueData" in url else _match_doc()
        return json.dumps(doc).encode(), False

    monkeypatch.setattr(understat, "fetch", fake_fetch)
    found = lineups.candidates("serie_a", 2026, "Lazio", "Parma", "2026-10-24", tmp_path)
    assert [f["id"] for f in found] == ["31635", "31600"]  # nearest date first, unplayed match left out
    assert found[0]["swapped"] is False and found[1]["swapped"] is True
    lu = lineups.import_lineup("31635", False, tmp_path)
    assert [(x["name"], x["role"], x["starter"]) for x in lu["home"]] == [
        ("Christos Mandas", "P", True), ("Josip Sutalo", "D", True), ("Kenneth Taylor", "C", True),
        ("Gustav Isaksen", "A", True), ("Alfonso", "A", False)]  # Alfonso replaced Isaksen
    swapped = lineups.import_lineup("31635", True, tmp_path)
    assert swapped["home"][0]["name"] == "Zion Suzuki"


def test_lineup_api(client, monkeypatch):
    monkeypatch.setattr(understat, "fetch", lambda url, cache, max_age=0, timeout=0, headers=None: (
        json.dumps(_league_doc() if "getLeagueData" in url else _match_doc()).encode(), False))
    project = client.post("/api/projects", json={"home_name": "Lazio", "away_name": "Parma", "match_date": "2026-10-24"}).json()
    base = f"/api/projects/{project['id']}/lineups"
    found = client.get(f"{base}/search", params={"league": "serie_a"}).json()
    assert found["season"] == 2026 and found["matches"][0]["id"] == "31635"
    players = client.post(f"{base}/import", json={"league": "serie_a", "season": 2026, "match_id": "31635"}).json()
    home = [p for p in players if p["team"] == "home"]
    assert len(home) == 5 and sum(p["starter"] for p in home) == 4 and home[0]["role"] == "P"
    assert client.post(f"{base}/import", json={"league": "serie_a", "season": 2026, "match_id": "../x"}).status_code == 422


def _espn_player(name, jersey, position, starter, plays=(), **flags):
    return {"athlete": {"displayName": name}, "jersey": jersey, "position": {"abbreviation": position}, "starter": starter,
            "formationPlace": flags.pop("place", "0"), "plays": [{"clock": {"displayValue": c}, "substitution": s, "redCard": r}
                                                                    for c, s, r in plays], **flags}


def test_espn_lineup_roles_substitutions_and_minutes():
    from trama_match.opendata import espn

    home = [
        _espn_player("Portiere", "22", "G", True, place="1"),
        _espn_player("Terzino", "2", "RB", True, [("74'", True, False)], subbedOut=True, place="2"),
        _espn_player("Espulso", "8", "CM-L", True, [("60'", False, True)], place="3"),
        _espn_player("Entrato", "14", "SUB", False, [("74'", True, False)], subbedIn=True, subbedInFor={"athlete": {"displayName": "Terzino"}}),
        _espn_player("Al novantesimo", "11", "SUB", False, [("90'+2'", True, False)], subbedIn=True),
        _espn_player("In panchina", "12", "SUB", False),
    ]
    away = [_espn_player("Punta", "9", "F", True, place="11")]
    doc = {"rosters": [
        {"homeAway": "home", "formation": "4-3-3", "team": {"id": "4057", "displayName": "Frosinone", "logos": [{"href": "https://a.espncdn.com/x.png"}]}, "roster": home},
        {"homeAway": "away", "formation": "4-2-3-1", "team": {"id": "3997", "displayName": "Sassuolo", "logo": "https://a.espncdn.com/y.png"}, "roster": away},
    ]}
    lu = espn.lineup(doc)
    assert lu["home"]["formation"] == "4-3-3" and lu["home"]["logo"] == "https://a.espncdn.com/x.png"
    got = {p["name"]: (p["number"], p["role"], p["starter"], p["sub_in"], p["sub_out"], p["minutes"]) for p in lu["home"]["players"]}
    assert got["Portiere"] == (22, "P", True, None, None, 90)
    assert got["Terzino"] == (2, "D", True, None, 74, 74)
    assert got["Espulso"] == (8, "C", True, None, None, 60)
    assert got["Entrato"] == (14, "D", False, 74, None, 16)          # the role of the player he replaced
    assert got["Al novantesimo"][3:] == (90, None, 1)
    assert got["In panchina"] == (12, "", False, None, None, 0)
    assert [p["name"] for p in lu["home"]["players"]][:3] == ["Portiere", "Terzino", "Espulso"]
    # The ESPN position is kept for the lineup graphic; a substitute takes the one he replaced.
    pos = {p["name"]: p["pos"] for p in lu["home"]["players"]}
    assert pos["Espulso"] == "CM-L" and pos["Entrato"] == "RB" and pos["In panchina"] == ""
    assert espn.role("AM-R") == "C" and espn.role("CD-L") == "D" and espn.role("CF") == "A"
    # The wingers of a 4-3-3 as ESPN writes them.
    assert espn.role("LF") == "A" and espn.role("RF") == "A" and espn.DETAIL_IT["RF"] == "Ala destra"


def test_espn_match_events_with_seconds_and_stoppage_time():
    from trama_match.opendata import espn

    doc = {
        "header": {"competitions": [{"competitors": [{"homeAway": "home", "id": "4057", "team": {"displayName": "Frosinone"}},
                                                     {"homeAway": "away", "id": "3997", "team": {"displayName": "Sassuolo"}}]}]},
        "keyEvents": [
            {"type": {"type": "goal"}, "period": {"number": 1}, "clock": {"value": 2185.0, "displayValue": "37'"},
             "team": {"id": "3997"}, "participants": [{"athlete": {"displayName": "Thorstvedt"}}], "text": "Goal!"},
            {"type": {"type": "yellow-card"}, "period": {"number": 2}, "clock": {"value": 4870.0, "displayValue": "82'"}, "team": {"id": "3997"}},
            {"type": {"type": "start-delay"}, "period": {"number": 1}, "clock": {"value": 100.0, "displayValue": "2'"}},
        ],
        "commentary": [
            {"play": {"type": {"type": "shot-on-target"}, "period": {"number": 1}, "clock": {"value": 2700.0, "displayValue": "45'+2'"},
                      "team": {"displayName": "Frosinone"}}},
            {"play": {"type": {"type": "goal"}, "period": {"number": 1}, "clock": {"value": 2185.0, "displayValue": "37'"},
                      "team": {"displayName": "Sassuolo"}}},
        ],
    }
    events = espn.match_events(doc, espn.home_team(doc))
    assert [(e["kind"], e["period"], e["seconds"], e["side"]) for e in events] == [
        ("gol", 1, 2185.0, "away"),            # once: the commentary copy of the goal is dropped
        ("tiro_porta", 1, 2790, "home"),       # 45'+2': the middle of the 47th minute (46:30)
        ("giallo", 2, 2170.0, "away"),         # second half: from its own kickoff
    ]
    assert events[0]["players"] == ["Thorstvedt"]


def test_video_file_names_give_the_date_and_the_teams():
    from datetime import date

    from trama_match.opendata import espn

    assert espn._file_date("FROSINONE-SASSUOLO-SA-G07-20261016-TACT") == date(2026, 10, 16)
    assert espn._file_date("Lazio Parma 24-10-2026") == date(2026, 10, 24)
    assert espn._file_date("partita 1T") is None
    words = {"frosinone", "sassuolo", "sa", "g07", "20261016", "tact"}
    assert espn._named("Frosinone", words) and espn._named("Sassuolo", words)
    assert not espn._named("Inter", words)
    assert espn._named("Hellas Verona", {"verona", "milan"}) and espn._named("AC Milan", {"verona", "milan"})


def test_espn_box_score_reads_team_figures():
    from trama_match.opendata import espn

    doc = {"boxscore": {"teams": [
        {"team": {"id": "1"}, "statistics": [{"name": "possessionPct", "displayValue": "58.2"},
                                             {"name": "totalShots", "displayValue": "14"},
                                             {"name": "accuratePasses", "displayValue": "410"},
                                             {"name": "unknown", "displayValue": "3"},
                                             {"name": "saves", "displayValue": "-"}]},
        {"team": {"id": "2"}, "statistics": [{"name": "totalShots", "displayValue": "7"}]},
    ]}}
    box = espn.box_score(doc)
    assert box["1"] == {"possesso": 58.2, "tiri": 14.0, "passaggi_riusciti": 410.0}
    assert box["2"] == {"tiri": 7.0}
    assert espn.box_score({}) == {}


def test_espn_formations_fill_rosters_imported_earlier(client, monkeypatch):
    from trama_match.opendata import espn

    roster = lambda *names: [_espn_player(n, str(i + 1), pos, True, place=str(i + 1)) for i, (n, pos) in enumerate(names)]
    doc = {
        "header": {"competitions": [{"competitors": [{"homeAway": "home", "id": "1", "team": {"displayName": "Frosinone"}}]}]},
        "rosters": [
            {"homeAway": "home", "formation": "4-2-3-1", "team": {"id": "1", "displayName": "Frosinone"}, "roster": roster(("Raimondo", "F"))},
            {"homeAway": "away", "formation": "3-4-2-1", "team": {"id": "2", "displayName": "Sassuolo"}, "roster": roster(("Berardi", "CF-R"), ("Pinamonti", "F"))},
        ],
    }
    monkeypatch.setattr(espn, "summary", lambda *a: doc)
    # The project calls the ESPN away team "home": the sides must follow the names.
    project = client.post("/api/projects", json={"home_name": "Sassuolo", "away_name": "Frosinone"}).json()
    url = f"/api/projects/{project['id']}"
    assert client.post(f"{url}/espn/formations").status_code == 409
    monkeypatch.setattr(espn, "logo", lambda *a: "")
    assert client.post(f"{url}/espn/import", json={"league": "serie_a", "event_id": "401874959", "swapped": True}).status_code == 200
    client.put(f"{url}/players/home", json={"players": [
        {"number": 25, "name": "Berardi", "role": "A"}, {"number": 9, "name": "Pinamonti", "role": "A", "pos": "CF"}]})
    client.put(f"{url}/players/away", json={"players": [{"number": 99, "name": "Raimondo", "role": "C"}]})
    got = client.post(f"{url}/espn/formations").json()
    assert got["project"]["home_formation"] == "3-4-2-1" and got["project"]["away_formation"] == "4-2-3-1"
    players = {p["name"]: p for p in got["players"]}
    assert players["Berardi"]["pos"] == "CF-R"
    assert players["Pinamonti"]["pos"] == "CF"                                    # a position already there stays
    assert (players["Raimondo"]["pos"], players["Raimondo"]["number"], players["Raimondo"]["role"]) == ("F", 99, "C")


def _fotmob_match(home="Frosinone", away="Sassuolo"):
    starter = lambda n, name, x, y: {"name": name, "shirtNumber": str(n), "horizontalLayout": {"x": x, "y": y}}
    return {
        "general": {"finished": True},
        "content": {
            "lineup": {
                "homeTeam": {"name": home, "formation": "4-2-3-1", "starters": [starter(22, "Lorenzo Palmisani", 0.1, 0.5), starter(9, "Antonio Raimondo", 0.87, 0.5)]},
                "awayTeam": {"name": away, "formation": "4-3-3", "starters": [starter(49, "Arijanet Murić", 0.1, 0.5), starter(10, "Domenico Berardi", 0.68, 0.84)]},
            },
            "matchFacts": {"events": {"events": [
                {"type": "Goal", "time": 9, "isHome": True},
                {"type": "Substitution", "time": 58, "overloadTime": 0, "isHome": False, "swap": [{"name": "Kieron Bowie"}, {"name": "Domenico Berardi"}]},
                {"type": "Substitution", "time": 45, "overloadTime": 2, "isHome": True, "swap": [{"name": "A"}, {"name": "B"}]},
            ]}},
        },
    }


def _fotmob_fetch(calls, match=None, day_home="Frosinone", day_away="Sassuolo"):
    match = match or _fotmob_match(day_home, day_away)

    def fake(url, cache, **kwargs):
        calls.append(url)
        if "matches?date=20261016" in url:
            return json.dumps({"leagues": [{"matches": [
                {"id": 1, "home": {"name": "Lazio"}, "away": {"name": "Roma"}},
                {"id": 5749704, "home": {"name": day_home}, "away": {"name": day_away}, "status": {"finished": True}},
            ]}]}).encode(), False
        if "matches?date=" in url:
            return b'{"leagues": []}', False
        return json.dumps(match).encode(), False

    return fake


def test_fotmob_find_lineup_places_and_substitutions(tmp_path, monkeypatch):
    from trama_match.opendata import fotmob

    calls = []
    monkeypatch.setattr(fotmob, "fetch", _fotmob_fetch(calls))
    found = fotmob.find_match("Frosinone Calcio", "US Sassuolo", "2026-10-16", tmp_path)
    assert found["id"] == "5749704" and found["swapped"] is False
    assert len(calls) == 1                                       # one request when the day has the match
    assert fotmob.find_match("Frosinone", "Cremonese", "2026-10-16", tmp_path) is None
    doc = fotmob.details(found["id"], tmp_path)
    lu = fotmob.lineup(doc)
    assert lu["away"]["formation"] == "4-3-3" and lu["home"]["starters"][1] == {"name": "Antonio Raimondo", "number": 9, "x": 0.87, "y": 0.5}
    # The number decides even if the name is spelt differently; the name helps when the number is not the same.
    roster = [{"id": "a", "name": "Arijanet Muric", "number": 1, "starter": True}, {"id": "b", "name": "Domenico Berardi", "number": 10, "starter": True},
              {"id": "c", "name": "Riserva", "number": 49, "starter": False}]
    assert fotmob.places(roster, lu["away"]["starters"]) == {"a": (0.1, 0.5), "b": (0.68, 0.84)}
    subs = fotmob.substitutions(doc)
    assert [(s["period"], s["seconds"], s["minute"], s["side"]) for s in subs] == [(2, 720.0, "58'", "away"), (1, 2760.0, "45'+2'", "home")]


def test_fotmob_lineup_is_asked_once_and_follows_the_sides(client, monkeypatch):
    from trama_match.opendata import fotmob

    calls = []
    monkeypatch.setattr(fotmob, "fetch", _fotmob_fetch(calls))
    # The project lists the teams the other way round from FotMob.
    project = client.post("/api/projects", json={"home_name": "Sassuolo", "away_name": "Frosinone", "match_date": "2026-10-16"}).json()
    url = f"/api/projects/{project['id']}"
    client.put(f"{url}/players/home", json={"players": [{"number": 49, "name": "Muric", "starter": True}, {"number": 10, "name": "Berardi", "starter": True}]})
    client.put(f"{url}/players/away", json={"players": [{"number": 22, "name": "Palmisani", "starter": True}, {"number": 9, "name": "Raimondo", "starter": False}]})
    got = client.post(f"{url}/fotmob/lineup").json()
    assert got["project"]["fotmob_event"] == "5749704"
    assert got["project"]["home_formation"] == "4-3-3" and got["project"]["away_formation"] == "4-2-3-1"
    assert json.loads(got["project"]["formation_sources"])["home"] == {"fotmob": "4-3-3"}
    places = {p["name"]: (p["slot_x"], p["slot_y"]) for p in got["players"]}
    assert places["Berardi"] == (0.68, 0.84) and places["Raimondo"] == (None, None)
    asked = len(calls)
    assert client.post(f"{url}/fotmob/lineup").status_code == 200
    assert len(calls) == asked                                   # opening it again asks nothing
    events = client.get(f"{url}/fotmob/events").json()["events"]
    assert events[0]["side"] == "home" and events[0]["players"] == ["Kieron Bowie", "Domenico Berardi"]
    # Saving the roster keeps the places.
    saved = client.put(f"{url}/players/home", json={"players": [p for p in got["players"] if p["team"] == "home"]}).json()
    assert {p["name"]: p["slot_x"] for p in saved if p["team"] == "home"}["Berardi"] == 0.68


def test_fotmob_not_found_is_not_asked_again_and_failure_is(client, monkeypatch):
    from trama_match.opendata import SourceError, fotmob

    project = client.post("/api/projects", json={"home_name": "Lecco", "away_name": "Pro Vercelli", "match_date": "2026-10-16"}).json()
    url = f"/api/projects/{project['id']}/fotmob/lineup"

    def down(*a, **k):
        raise SourceError("offline")

    monkeypatch.setattr(fotmob, "fetch", down)
    quiet = client.post(url)
    assert quiet.status_code == 200 and quiet.json()["unavailable"] is True   # optional source: no error for the page
    assert client.get(f"/api/projects/{project['id']}").json()["fotmob_event"] == ""   # no answer: it will try again
    calls = []
    monkeypatch.setattr(fotmob, "fetch", _fotmob_fetch(calls))
    assert client.post(url).json().get("unavailable") is True and calls == []   # …but not at once: no storm
    client.app.state.fotmob_retry_after.clear()
    assert client.post(url).json()["project"]["fotmob_event"] == "none"
    asked = len(calls)
    assert asked == 3                                            # the day and the two around it
    client.post(url)
    assert len(calls) == asked
    assert client.get(f"/api/projects/{project['id']}/fotmob/events").json() == {"events": []}
