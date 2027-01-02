"""Rosters from ESPN for a match created by hand or with a wrong date (the «Torino – Lazio» case)."""

from __future__ import annotations

import copy
import json
import os
import time
from datetime import date

import pytest

from trama_match import opendata
from trama_match.opendata import espn


def _team(id_, name, short):
    return {"id": id_, "name": name, "short": short, "logo": ""}


SERIE_A = [_team("239", "Torino", "TOR"), _team("112", "Lazio", "LAZ"), _team("104", "AS Roma", "ROMA")]


def _m(id_, day, home, away, played=True):
    ids = {t["name"]: t for t in SERIE_A}
    return {"id": id_, "date": day, "home": home, "away": away, "home_id": ids[home]["id"], "away_id": ids[away]["id"],
            "home_short": ids[home]["short"], "away_short": ids[away]["short"], "home_goals": 1, "away_goals": 1,
            "played": played, "home_color": "", "away_color": "", "venue": ""}


@pytest.fixture
def source(monkeypatch):
    """A fake ESPN: Serie A only, one Torino – Lazio on 13 December 2026."""
    asked: dict[str, list] = {"days": [], "seasons": []}
    match = _m("700", "2026-12-13", "Torino", "Lazio")

    def scoreboard(league, day, cache_dir):
        asked["days"].append((league, day.isoformat()))
        return [match] if league == "serie_a" and day.isoformat() == match["date"] else []

    def schedule(league, team_id, cache_dir, season=None):
        asked["seasons"].append((league, season))
        if league != "serie_a" or season is not None:
            return []
        return [match, _m("701", "2026-12-20", "Lazio", "AS Roma"), _m("702", "2027-04-20", "Lazio", "Torino", played=False)]

    monkeypatch.setattr(espn, "scoreboard", scoreboard)
    monkeypatch.setattr(espn, "schedule", schedule)
    monkeypatch.setattr(espn, "teams", lambda league, cache_dir: SERIE_A if league == "serie_a" else [])
    monkeypatch.setattr(espn, "season_start", lambda today: 2026)
    return asked


def test_the_day_first_then_the_season(tmp_path, source):
    near = espn.candidates("serie_a", "Torino", "Lazio", "2026-12-14", tmp_path)
    assert [m["id"] for m in near] == ["700"] and not source["seasons"]
    # Created days later with the date of the day: the match is found all the same.
    late = espn.candidates("serie_a", "Torino", "Lazio", "2026-12-22", tmp_path)
    assert [m["id"] for m in late] == ["700"]
    assert late[0]["swapped"] is False
    # Written the other way round, and without a date.
    assert espn.candidates("serie_a", "Lazio", "Torino", None, tmp_path)[0]["swapped"] is True


def test_the_wrong_competition_or_none_still_finds_it(tmp_path, source):
    for league in ("coppa_italia", ""):
        found = espn.search(league, "Torino", "Lazio", "2026-12-22", tmp_path)
        assert [(m["id"], m["league"], m["league_name"]) for m in found] == [("700", "serie_a", "Serie A")]
    assert espn.search("", "Torino", "Pro Vercelli", "2026-12-22", tmp_path) == []


def test_search_says_so_when_nothing_can_be_read(tmp_path, monkeypatch):
    def offline(*a, **k):
        raise opendata.SourceError("offline")

    for name in ("scoreboard", "schedule", "teams"):
        monkeypatch.setattr(espn, name, offline)
    with pytest.raises(opendata.SourceError):
        espn.search("", "Torino", "Lazio", "2026-12-22", tmp_path)
    with pytest.raises(opendata.SourceError):
        espn.search("serie_a", "Torino", "Lazio", "2026-12-22", tmp_path)


def test_file_names_without_a_date_or_with_abbreviations(tmp_path, source):
    got = espn.guess_from_name("Torino - Lazio 1T.mp4", tmp_path)
    assert got["date"] is None and [m["id"] for m in got["matches"]] == ["700"]
    assert got["matches"][0]["league"] == "serie_a"
    # Written the other way round: home stays ESPN's home, so nothing is swapped at the import.
    assert espn.guess_from_name("lazio torino.mp4", tmp_path)["matches"][0]["swapped"] is False
    assert [m["id"] for m in espn.guess_from_name("TOR-LAZ-SA-20261213.mp4", tmp_path)["matches"]] == ["700"]
    assert espn.guess_from_name("allenamento.mp4", tmp_path)["matches"] == []


def _player(name, n, starter=True, **extra):
    return {"athlete": {"displayName": name}, "jersey": str(n), "starter": starter, "position": {"abbreviation": "G" if n == 1 else "CM"}, **extra}


def _doc(rosters=True, day="2026-12-13T19:45Z"):
    sides = (("home", "239", "Torino"), ("away", "112", "Lazio"))
    return {"header": {"competitions": [{"date": day, "status": {"period": 2, "type": {"completed": True}},
                                         "competitors": [{"homeAway": s, "id": i, "team": {"displayName": n}} for s, i, n in sides]}]},
            "keyEvents": [],
            "rosters": [{"homeAway": s, "team": {"id": i, "displayName": n}, "formation": "3-5-2",
                         **({"roster": [_player(f"{n} {k}", k) for k in range(1, 12)]} if rosters else {})} for s, i, n in sides]}


def test_a_finished_match_saved_without_lineups_is_asked_again(tmp_path, monkeypatch):
    calls = []
    answers = [_doc(rosters=False), _doc()]

    def download(url, cache, timeout, headers):
        calls.append(url)
        data = json.dumps(answers[min(len(calls), len(answers)) - 1]).encode()
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_bytes(data)
        return data, False

    monkeypatch.setattr(opendata, "_download", download)
    first = espn.summary("serie_a", "700", tmp_path)
    with pytest.raises(opendata.SourceError):
        espn.lineup(first)
    # A few minutes later the line-ups are out; once there, the match is never asked for again.
    old = time.time() - espn.NO_ROSTER_RETRY_S - 5
    os.utime(tmp_path / "espn_summary_700.json", (old, old))
    assert espn.lineup(espn.summary("serie_a", "700", tmp_path))["home"]["formation"] == "3-5-2"
    os.utime(tmp_path / "espn_summary_700.json", (1, 1))
    espn.summary("serie_a", "700", tmp_path)
    assert len(calls) == 2


def test_empty_fields_do_not_take_the_roster_away():
    doc = _doc()
    rows = doc["rosters"][0]["roster"]
    rows[3].update(plays=None, position=None, formationPlace="x")
    rows[4].update(plays=[{"clock": None, "substitution": True}], subbedOut=True)
    rows.append({"athlete": {}, "jersey": None})
    rows.append(_player("Entrato", 20, False, position={"abbreviation": "SUB"}, subbedIn=True, subbedInFor=True))
    names = [p["name"] for p in espn.lineup(doc)["home"]["players"]]
    assert len(names) == 12 and "Entrato" in names


def test_import_puts_the_real_day_and_never_empties_a_roster(client, monkeypatch):
    pid = client.post("/api/projects", json={"home_name": "Torino", "away_name": "Lazio", "match_date": "2026-12-22"}).json()["id"]
    client.patch(f"/api/projects/{pid}", json={"venue": "Olimpico"})
    monkeypatch.setattr(espn, "logo", lambda *a: "")
    monkeypatch.setattr(espn, "summary", lambda *a: copy.deepcopy(_doc()))
    body = {"league": "serie_a", "event_id": "700", "swapped": False}
    got = client.post(f"/api/projects/{pid}/espn/import", json=body).json()
    assert got["project"]["match_date"] == "2026-12-13" and got["date_changed"] is True
    assert got["project"]["competition"] == "Serie A"
    assert len(got["players"]) == 22
    monkeypatch.setattr(espn, "summary", lambda *a: _doc(rosters=False))
    r = client.post(f"/api/projects/{pid}/espn/import", json=body)
    assert r.status_code == 409 and "formazioni" in r.json()["detail"]
    assert len(client.get(f"/api/projects/{pid}/players").json()) == 22
    # The day right and the competition written: nothing of the analyst's is touched.
    client.patch(f"/api/projects/{pid}", json={"match_date": "2026-12-14", "competition": "Serie A, 15ª giornata"})
    monkeypatch.setattr(espn, "summary", lambda *a: _doc())
    again = client.post(f"/api/projects/{pid}/espn/import", json=body).json()
    assert again["date_changed"] is False and again["project"]["competition"] == "Serie A, 15ª giornata"


def test_day_of_the_match_in_italian_time():
    assert espn.match_day(_doc(day="2026-12-13T23:30Z")) == "2026-12-14"
    assert espn.match_day({}) == ""
    assert espn.same_day("2026-12-13", "2026-12-14") and not espn.same_day("", "2026-12-14")
    assert date.fromisoformat(espn.match_day(_doc()))


def test_headers_volleys_and_free_kicks_are_goals():
    """ESPN has a type for each kind of goal: a 1-2 with two headers must list three scorers."""
    def play(kind, team, name, value):
        return {"type": {"type": kind}, "period": {"number": 1}, "clock": {"value": value, "displayValue": f"{value // 60}'"},
                "team": {"id": team}, "participants": [{"athlete": {"displayName": name}}]}
    doc = _doc(True)
    doc["keyEvents"] = [play("goal---header", "239", "Uno", 600), play("goal---free-kick", "112", "Due", 1200),
                        play("goal", "112", "Tre", 1800)]
    assert [g["player"] for g in espn.match_sheet(doc, "home")["goals"]] == ["Uno", "Due", "Tre"]
    # R1 «come nascono i gol»: the kind of goal travels with it.
    assert [g["how"] for g in espn.match_sheet(doc, "home")["goals"]] == ["testa", "punizione", ""]
    assert espn.goal_how("penalty---scored") == "rigore" and espn.goal_how("own-goal") == "autogol"
    assert [e["kind"] for e in espn.match_events(doc, espn.home_team(doc))] == ["gol"] * 3
