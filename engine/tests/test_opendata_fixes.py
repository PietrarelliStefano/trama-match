"""ESPN / FotMob robustness: cache freshness, concurrent downloads, extra time, partial failures, name matching."""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import date, datetime, timedelta, timezone

import pytest

from trama_match import opendata
from trama_match.opendata import espn, fotmob


# -- shared fetch -------------------------------------------------------------
def test_concurrent_fetches_of_one_url_download_once_and_never_clash(tmp_path, monkeypatch):
    downloads = []

    class Resp:
        def __init__(self, body):
            self.body = body

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            time.sleep(0.05)   # slow server: the requests overlap
            return self.body

    def urlopen(req, timeout=0):
        downloads.append(req.full_url)
        return Resp(b"x" * 10_000)

    monkeypatch.setattr(opendata.urllib.request, "urlopen", urlopen)
    cache = tmp_path / "c" / "same.json"
    results, errors = [], []

    def run():
        try:
            results.append(opendata.fetch("https://example.invalid/same", cache))
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=run) for _ in range(12)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors and len(results) == 12
    assert all(r == (b"x" * 10_000, False) for r in results)
    assert len(downloads) == 1
    assert sorted(p.name for p in cache.parent.iterdir()) == ["same.json"]   # no temporary file left


def test_a_failed_write_leaves_no_temporary_file(tmp_path, monkeypatch):
    class Resp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b"data"

    monkeypatch.setattr(opendata.urllib.request, "urlopen", lambda req, timeout=0: Resp())

    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(opendata.os, "replace", boom)
    with pytest.raises(OSError):
        opendata.fetch("https://example.invalid/y", tmp_path / "y.json")
    assert list(tmp_path.iterdir()) == []


def test_saved_before_the_day_ended():
    day = date(2026, 10, 16)
    end = opendata.end_of_day(day)
    assert end == datetime(2026, 10, 17, tzinfo=timezone.utc)


# -- ESPN scoreboard freshness ------------------------------------------------
def _event(id_, completed, home="Frosinone", away="Sassuolo"):
    status = {"type": {"completed": completed}}
    comp = {"status": status, "competitors": [
        {"homeAway": "home", "score": "2" if completed else "0", "team": {"id": "1", "displayName": home}},
        {"homeAway": "away", "score": "1" if completed else "0", "team": {"id": "2", "displayName": away}},
    ]}
    return {"id": id_, "date": "2026-10-16T18:45Z", "competitions": [comp]}


def _write(path, doc, mtime):
    path.write_text(json.dumps(doc))
    os.utime(path, (mtime, mtime))


def test_espn_scoreboard_saved_during_the_day_is_asked_again(tmp_path, monkeypatch):
    calls = []

    def fake_fetch(url, cache, max_age=0, timeout=0):
        calls.append(max_age)
        if cache.is_file() and time.time() - cache.stat().st_mtime < max_age:
            return cache.read_bytes(), False
        return json.dumps({"events": [_event("9", True)]}).encode(), False

    monkeypatch.setattr(espn, "fetch", fake_fetch)
    day = date.today() - timedelta(days=10)
    cache = tmp_path / f"espn_ita.1_{day:%Y%m%d}.json"
    # Saved in the afternoon of that day, before the match was over.
    during = opendata.end_of_day(day).timestamp() - 5 * 3600
    _write(cache, {"events": [_event("9", False)]}, during)
    got = espn.scoreboard("serie_a", day, tmp_path)
    assert calls[-1] == 0 and got[0]["played"] is True
    # Saved after the day ended with everything finished: kept for a month.
    after = opendata.end_of_day(day).timestamp() + 3600
    _write(cache, {"events": [_event("9", True)]}, after)
    espn.scoreboard("serie_a", day, tmp_path)
    assert calls[-1] == 30 * 24 * 3600
    # Saved after the day but with a match not finished (postponed?): asked again, not too often.
    _write(cache, {"events": [_event("9", False)]}, after)
    espn.scoreboard("serie_a", day, tmp_path)
    assert calls[-1] == espn.PENDING_RETRY_S


def test_fotmob_day_saved_during_the_day_is_asked_again(tmp_path):
    day = date.today() - timedelta(days=10)
    cache = tmp_path / "fotmob_day.json"
    finished = {"leagues": [{"matches": [{"id": 1, "status": {"finished": True}}]}]}
    pending = {"leagues": [{"matches": [{"id": 1, "status": {"finished": False}}, {"id": 2, "status": {"cancelled": True}}]}]}
    _write(cache, finished, opendata.end_of_day(day).timestamp() - 3600)
    assert fotmob._day_age(cache, day) == 0
    _write(cache, finished, opendata.end_of_day(day).timestamp() + 60)
    assert fotmob._day_age(cache, day) == fotmob.YEAR_S
    _write(cache, pending, opendata.end_of_day(day).timestamp() + 60)
    assert fotmob._day_age(cache, day) == fotmob.PENDING_RETRY_S
    assert fotmob._day_age(cache, date.today()) == 3600


# -- ESPN teams, candidates, extra time, team form ----------------------------
def test_espn_teams_without_sports_is_empty_not_a_crash(tmp_path, monkeypatch):
    for doc in ({}, {"sports": []}, {"sports": [{"leagues": []}]}, {"sports": [{"leagues": [{"teams": [{"x": 1}, {"team": {"id": 3}}]}]}]}):
        monkeypatch.setattr(espn, "_get", lambda *a, _doc=doc, **k: _doc)
        assert espn.teams("serie_a", tmp_path) == []
        assert espn.find_team("serie_a", "Napoli", tmp_path) is None


def test_espn_candidates_survive_a_day_that_cannot_be_read(tmp_path, monkeypatch):
    bad = date(2026, 10, 15)

    def fake_scoreboard(league, day, cache_dir):
        if day == bad:
            raise opendata.SourceError("offline")
        if day == date(2026, 10, 16):
            return [espn._match(_event("9", True))]
        return []

    def offline(*_args, **_kwargs):
        raise opendata.SourceError("offline")

    monkeypatch.setattr(espn, "scoreboard", fake_scoreboard)
    monkeypatch.setattr(espn, "_get", offline)   # the season search must not reach the network
    found = espn.candidates("serie_a", "Frosinone", "Sassuolo", "2026-10-16", tmp_path)
    assert [m["id"] for m in found] == ["9"]

    def all_bad(league, day, cache_dir):
        raise opendata.SourceError("offline")

    monkeypatch.setattr(espn, "scoreboard", all_bad)
    with pytest.raises(opendata.SourceError):
        espn.candidates("serie_a", "Frosinone", "Sassuolo", "2026-10-16", tmp_path)


def _player(name, starter, plays=(), **extra):
    return {"athlete": {"displayName": name}, "jersey": "1", "starter": starter, "position": {"abbreviation": "CM" if starter else "SUB"},
            "plays": [{"clock": {"displayValue": c}, "substitution": True} for c in plays], **extra}


def _summary(periods=2, with_rosters=True):
    roster = [_player("Titolare", True), _player("Uscito", True, ["100'"], subbedOut=True),
              _player("Entrato", False, ["100'"], subbedIn=True)]
    doc = {"header": {"competitions": [{"status": {"period": periods, "type": {"completed": True}},
                                        "competitors": [{"homeAway": "home", "id": "1", "team": {"displayName": "Frosinone"}},
                                                        {"homeAway": "away", "id": "2", "team": {"displayName": "Sassuolo"}}]}]},
           "keyEvents": []}
    if with_rosters:
        doc["rosters"] = [{"homeAway": "home", "team": {"id": "1", "displayName": "Frosinone"}, "roster": roster},
                          {"homeAway": "away", "team": {"id": "2", "displayName": "Sassuolo"}, "roster": [_player("Altro", True)]}]
    return doc


def test_espn_minutes_count_extra_time():
    lu = espn.lineup(_summary(periods=4))
    got = {p["name"]: p["minutes"] for p in lu["home"]["players"]}
    assert got == {"Titolare": 120, "Uscito": 100, "Entrato": 20}
    assert espn.full_time(_summary(periods=5)) == 120          # penalties after extra time
    assert espn.full_time(_summary(periods=2)) == 90
    by_events = _summary(periods=2)
    by_events["header"]["competitions"][0]["status"].pop("period")
    by_events["keyEvents"] = [{"period": {"number": 3}}]
    assert espn.full_time(by_events) == 120
    assert {p["name"]: p["minutes"] for p in espn.lineup(_summary(periods=2))["home"]["players"]}["Titolare"] == 90


def test_espn_team_form_keeps_a_match_without_lineups(tmp_path, monkeypatch):
    def m(id_, day):
        return {"id": id_, "date": day, "home": "Frosinone", "away": "Sassuolo", "home_id": "1", "away_id": "2",
                "home_goals": 2, "away_goals": 1, "played": True}

    monkeypatch.setattr(espn, "find_team", lambda *a: {"id": "1", "name": "Frosinone", "logo": ""})
    monkeypatch.setattr(espn, "schedule", lambda *a: [m("1", "2026-10-01"), m("2", "2026-10-08"), m("3", "2026-10-15")])

    def fake_summary(league, event_id, cache_dir):
        if event_id == "2":
            return _summary(with_rosters=False)     # a cup tie ESPN has no rosters for
        if event_id == "3":
            raise opendata.SourceError("offline")
        return _summary()

    monkeypatch.setattr(espn, "summary", fake_summary)
    monkeypatch.setattr(espn, "fixtures", lambda *a: [])
    form = espn.team_form("serie_a", "Frosinone", None, tmp_path)
    # All three stay, with their results: the analyst can write the formation ESPN does not have.
    assert [x["event_id"] for x in form["matches"]] == ["3", "2", "1"]
    assert [x["sheet"] is None for x in form["matches"]] == [True, True, False]
    assert form["matches"][1]["goals_for"] == 2 and form["matches"][1]["result"] == "V"
    assert len(form["warnings"]) == 2
    assert "08/10/2026" in form["warnings"][1] and "formazioni" in form["warnings"][1]
    assert "15/10/2026" in form["warnings"][0]
    assert form["players"][0]["name"] == "Titolare"


# -- FotMob names -----------------------------------------------------------------
@pytest.mark.parametrize("asked, name, ok", [
    ("Inter", "Inter", True), ("Internazionale", "Inter", True), ("Frosinone Calcio", "Frosinone", True),
    ("Parma Calcio 1913", "Parma", True), ("Atalanta", "Atalanta BC", True), ("Hellas Verona", "Verona", True),
    ("Inter", "Inter Miami", False), ("Juventus", "Juventus U23", False), ("Juventus", "Juventus Next Gen", False),
    ("Barcelona", "Barcelona W", False), ("Real Madrid", "Real Madrid Castilla", False), ("Milan", "Milan U-19", False),
])
def test_fotmob_team_names_reject_other_sides_of_the_club(asked, name, ok):
    assert (fotmob.team_score(asked, name) >= fotmob.SAME_TEAM) is ok


def test_fotmob_find_match_prefers_the_exact_teams(tmp_path, monkeypatch):
    days = {
        "20261016": [{"id": 1, "home": {"name": "Inter Miami"}, "away": {"name": "Juventus U23"}},
                     {"id": 2, "home": {"name": "Inter"}, "away": {"name": "Juventus"}, "status": {"finished": True}}],
        "20261020": [{"id": 3, "home": {"name": "Inter Miami"}, "away": {"name": "Juventus"}}],
        "20261021": [], "20261019": [],
    }

    def fake(url, cache, **k):
        stamp = url.rsplit("=", 1)[1]
        return json.dumps({"leagues": [{"matches": days.get(stamp, [])}]}).encode(), False

    monkeypatch.setattr(fotmob, "fetch", fake)
    assert fotmob.find_match("Inter", "Juventus", "2026-10-16", tmp_path)["id"] == "2"
    assert fotmob.find_match("Inter", "Juventus", "2026-10-20", tmp_path) is None   # only Inter Miami that day
    assert fotmob.find_match("Juventus", "Inter", "2026-10-16", tmp_path)["swapped"] is True
