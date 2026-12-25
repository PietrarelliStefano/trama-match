"""A roster read again keeps the players' ids: the tags name their players by id."""

from __future__ import annotations


def _roster(client, project, players):
    out = client.put(f"/api/projects/{project}/players/home", json={"players": players}).json()
    return {p["name"]: p["id"] for p in out if p["team"] == "home"}


def test_reimported_roster_keeps_ids(client):
    project = client.post("/api/projects", json={"home_name": "Torino", "away_name": "Lazio"}).json()["id"]
    first = _roster(client, project, [
        {"name": "Nikola Vlasic", "number": 10}, {"name": "Coco", "number": 23}, {"name": "Marco Rossi", "number": 4},
        {"name": "Luca Rossi", "number": 5}, {"name": "Pedro", "number": 9}, {"name": "Adams", "number": 18}])
    again = _roster(client, project, [
        {"name": "Nikola Vlašić", "number": 10},      # accents
        {"name": "Saúl Coco", "number": 23},          # the full name of a surname
        {"name": "A. Rossi", "number": 4},            # two Rossi before: never guessed
        {"name": "João Pedro", "number": 11},         # another shirt number: someone else
        {"name": "Ché Adams"}, {"name": "Nuovo"}])
    assert again["Nikola Vlašić"] == first["Nikola Vlasic"]
    assert again["Saúl Coco"] == first["Coco"]
    assert again["Ché Adams"] == first["Adams"]
    assert not {again["A. Rossi"], again["João Pedro"], again["Nuovo"]} & set(first.values())
    assert len(set(again.values())) == 6
