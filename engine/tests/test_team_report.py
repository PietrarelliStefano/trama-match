"""Team report on the analyst's model: squad bio (ESPN, FotMob), match sheets, document migration, PDF blocks."""

from __future__ import annotations

import base64
import io
import json
import shutil
import subprocess
from pathlib import Path

from PIL import Image as PILImage

from trama_match import report_pdf, reports
from trama_match.opendata import espn, fotmob, squad

FIX = Path(__file__).parent / "fixtures"


def _png(w: int, h: int, colour=(200, 30, 30)) -> str:
    buf = io.BytesIO()
    PILImage.new("RGB", (w, h), colour).save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def test_espn_roster_bio_from_a_saved_answer():
    rows = espn.parse_roster(json.loads((FIX / "espn_roster_roma.json").read_text(encoding="utf-8")))
    by = {r["name"]: r for r in rows}
    svilar = by["Mile Svilar"]
    assert svilar["number"] == 99 and svilar["position"] == "G" and svilar["role_it"] == "Portiere"
    assert svilar["birth"] == "1999-08-27" and svilar["height"] == 188 and svilar["nationality"] == "Serbia"
    assert by["Paulo Dybala"]["country"] == "ARG" and by["Paulo Dybala"]["season_apps"] is not None
    # A player without bio keeps empty cells, never made-up values.
    young = by["Levente Kilvinger"]
    assert young["birth"] is None and young["height"] is None


def test_fotmob_player_bio_and_people():
    bio = fotmob.player_bio(json.loads((FIX / "fotmob_player_bio.json").read_text(encoding="utf-8")))
    assert bio == {"foot": "sinistro", "height": 177, "birth": "1993-11-15", "country": "Argentina"}
    assert fotmob.player_bio({"playerInformation": [{"title": "Height", "value": {"fallback": "1,88 m 188 cm"}}]})["height"] == 188
    doc = {"content": {"lineup": {"homeTeam": {"name": "Roma", "coach": {"name": "Gian Piero Gasperini"},
                                               "starters": [{"id": 1, "name": "Paulo Dybala", "shirtNumber": "21"}],
                                               "subs": [{"id": 2, "name": "Matías Soulé", "shirtNumber": "18"}]}}}}
    people = fotmob.people(doc, "home")
    assert people["coach"] == "Gian Piero Gasperini" and [p["number"] for p in people["players"]] == [21, 18]
    assert fotmob.match_player("Matias Soule", 18, people["players"])["id"] == "2"
    assert fotmob.match_player("Qualcun Altro", None, people["players"]) is None


def test_match_sheet_subs_goals_and_figures():
    doc = json.loads((FIX / "espn_summary_roma_fiorentina.json").read_text(encoding="utf-8"))
    side = "home" if espn.home_team(doc)["name"] == "AS Roma" else "away"
    sheet = espn.match_sheet(doc, side)
    assert sheet["formation"] == "3-4-2-1" and len([p for p in sheet["players"] if p["starter"]]) == 11
    own = [s for s in sheet["subs"] if s["side"] == side]
    assert own and own[0]["in"] and own[0]["out"] and own[0]["period"] == 2 and own[0]["seconds"] is not None
    scorers = [g["player"] for g in sheet["goals"] if g["side"] == side]
    assert scorers.count("Donyell Malen") == 3
    malen = next(p for p in sheet["players"] if p["name"] == "Donyell Malen")
    assert malen["figures"]["totalGoals"] == 3
    assert {"name", "number", "pos", "starter"} <= set(sheet["opponents"][0])


def test_squad_merge_orders_by_role_and_minutes():
    roster = [{"name": "B", "position": "F", "role_it": "Attaccante", "number": 9, "injuries": ["Out"]},
              {"name": "A", "position": "G", "role_it": "Portiere", "number": 1},
              {"name": "Ç", "position": "D", "role_it": "Difensore", "number": 5}]
    season = {"B": {"apps": 3, "minutes": 200, "goals": 2, "positions": {"F": 3}}, "C": {"apps": 4, "minutes": 360, "positions": {"CD-L": 4}}}
    rows = squad.merge(roster, season, {"A": {"foot": "destro"}})
    assert [r["name"] for r in rows] == ["A", "Ç", "B"]
    assert rows[0]["foot"] == "destro" and rows[2]["goals"] == 2 and rows[2]["role"] == "Punta centrale"
    assert rows[1]["minutes"] == 360 and rows[1]["role"] == "Difensore centrale"   # "Ç" found as "C"
    assert rows[2]["injured"] == "Out"


def test_old_reports_open_with_the_new_fields(tmp_path):
    store = reports.ReportStore(tmp_path)
    folder = tmp_path / "report" / "abc123"
    folder.mkdir(parents=True)
    (folder / "report.json").write_text(json.dumps({"id": "abc123", "name": "Vecchio", "team": "Napoli", "matches": [],
                                                    "summary": {"fase_possesso": "Costruzione a 3.", "palle_inattive": ""}}),
                                        encoding="utf-8")
    doc = store.get("abc123")
    assert doc["version"] == 2 and doc["squad"] == [] and doc["next"] is None and doc["set_pieces"] is None
    assert doc["overview"]["slots"] is None and doc["comments"] == {"costruzione": "Costruzione a 3."}
    assert all(doc["sections"].values())
    saved = store.save("abc123", {**doc, "comments": {}, "sections": {"rosa": False}})
    assert saved["comments"] == {} and saved["sections"]["rosa"] is False and saved["sections"]["dati"] is True


def _all_blocks() -> list[dict]:
    logo = _png(120, 140, (150, 10, 40))
    pitch = _png(400, 620, (230, 240, 250))
    names = ["Vlahović", "Çalhanoğlu", "Łukasz Skorupski", "Ștefan Radu", "Dvořák"]
    squad_rows = [[str(k + 1), f"{n}\nDifensore centrale", "27/ago/1999\n(27)", "SRB", "1,88m", "destro", "5", "0", "450", "0,40", "", ""]
                  for k, n in enumerate(names * 7)]
    return [
        {"type": "header", "home": "Parma", "away": "AS Roma", "home_logo": logo, "away_logo": logo, "home_color": "#f5d400",
         "away_color": "#990a2c", "lines": ["Stagione 2026-27 · Serie A – 12ª giornata", "Sabato 21 novembre 2026 – h.18.00", "Stadio «Ennio Tardini», Parma"]},
        {"type": "cover", "title": "Team Report", "matchday": "12ª Giornata", "season": "Stagione 2026-27", "competition": "Serie A",
         "logo": logo, "team": "AS Roma", "color": "#990a2c", "coach": "Gian Piero GASPERINI", "when": "Sabato 21 novembre 2026 – h.18.00",
         "stadium": "Stadio «Ennio Tardini», Parma", "sections": [{"label": "1 – ROSA E STATISTICHE", "color": "#e8231f"}]},
        {"type": "section", "text": "1 - LA ROSA – 2026-27", "color": "#e8231f"},
        {"type": "table", "style": "model", "numbered": True, "size": 8, "columns": ["#", "Giocatori", "Nato il", "Naz", "Altezza", "Piede", "Pres", "Goal", "Min", "Tiri p90", "Assist p90", "Falli sub. p90"],
         "widths": [0.045, 0.2, 0.105, 0.06, 0.07, 0.075, 0.05, 0.05, 0.06, 0.085, 0.095, 0.105], "rows": squad_rows, "bold": [1]},
        {"type": "note", "text": "Fonti: ESPN"},
        {"type": "pagebreak"}, {"type": "section", "text": "2 - TEAM OVERVIEW", "color": "#e46c0a"},
        {"type": "columns", "widths": [0.32, 0.68], "border": True, "items": [[{"type": "fields", "items": [{"label": "Allenatore", "text": "Gasperini"}]}], [{"type": "comment", "text": "3-4-2-1 stabile."}]]},
        {"type": "image", "src": pitch, "width": 0.86},
        {"type": "fields", "items": [{"label": "Infortunati", "text": "Dybala"}, {"label": "Squalificati", "text": ""}]},
        {"type": "pagebreak"}, {"type": "band", "text": "Fase offensiva"}, {"type": "subheading", "text": "Costruzione dal basso"},
        {"type": "columns", "widths": [0.52, 0.48], "valign": "middle", "items": [[{"type": "image", "src": pitch, "caption": "Primo passaggio"}], [{"type": "note", "text": "12 episodi"}, {"type": "comment", "text": "Parte da sinistra."}]]},
        {"type": "images", "items": [{"src": pitch, "caption": "Partenza"}, {"src": pitch, "caption": "Arrivo"}]},
        {"type": "table", "style": "model", "columns": ["Fase", "Linea (m)"], "rows": [["FP", "38,2"], ["FNP", "31,0"]]},
        {"type": "pagebreak"}, {"type": "section", "text": "AS Roma – Genoa 3-1", "color": "#c0262d"},
        *[{"type": "columns", "widths": [0.36, 0.36, 0.28], "border": True, "valign": "middle", "backgrounds": [None, None, "#eaf4fa"],
           "items": [[{"type": "image", "src": pitch}], [{"type": "image", "src": pitch}], [{"type": "paragraph", "text": "46°\nEl Shaarawy -> Pellegrini"}]]} for _ in range(3)],
        {"type": "fields", "items": [{"label": "Marcatori", "text": "25° Dovbyk (R)"}]},
        {"type": "pagebreak"}, {"type": "section", "text": "5 - PALLE INATTIVE", "color": "#2a9fd8"},
        {"type": "columns", "widths": [0.5, 0.5], "border": True, "items": [
            [{"type": "heading", "text": "A FAVORE"}, {"type": "fields", "items": [{"label": "Rigoristi", "text": "21 DYBALA (Sx)"}]},
             {"type": "table", "style": "grid", "columns": ["", "Da sinistra", "Da destra"], "rows": [["SALTATORI", "5", "6"]], "shade": [[None, "#f6e3e3", "#f6e3e3"]]}],
            [{"type": "heading", "text": "CONTRO"}, {"type": "box", "items": [{"type": "paragraph", "text": "Zona"}]}]]},
        {"type": "spacer", "height": 4}, {"type": "bullets", "items": ["uno"]}, {"type": "title", "text": "Vecchio titolo", "logo": logo},
    ]


def test_pdf_with_every_block_type_more_than_three_pages_fonts_embedded(tmp_path):
    res = report_pdf.build_pdf(_all_blocks(), tmp_path / "team.pdf", "Team Report AS Roma", "MatchMind · Team Report")
    assert res.pages > 3 and res.warning is None and report_pdf.page_count(res.path) == res.pages
    raw = res.path.read_bytes()
    assert b"DejaVuSans" in raw and b"/Helvetica" not in raw
    assert res.path.stat().st_size < 2_000_000
    if shutil.which("pdftotext"):
        text = subprocess.run(["pdftotext", str(res.path), "-"], capture_output=True, text=True, check=True).stdout
        for n in ("Vlahović", "Çalhanoğlu", "Łukasz", "Ștefan", "Dvořák", "Team Report", "Allenatore: Gian Piero GASPERINI", "PALLE INATTIVE"):
            assert n in text
        # The header band is on every page but the cover.
        assert text.count("Stagione 2026-27 · Serie A") == res.pages - 1


def test_page_limit_only_warns_now(tmp_path):
    res = report_pdf.build_pdf(_all_blocks(), tmp_path / "x.pdf", "R", "M", max_pages=2)
    assert not res.fits and "pagine" in res.warning and res.path.is_file()


def test_reports_without_name_or_team_still_list_and_open(tmp_path):
    """A0: a report.json without team (or with null, or a number) must not reach the interface as null."""
    store = reports.ReportStore(tmp_path)
    made = store.save(None, {"name": "R"})
    assert made["team"] == "" and made["name"] == "R"
    for i, doc in enumerate(({"id": "aa1"}, {"id": "aa2", "team": None, "name": None}, {"id": "aa3", "team": 7})):
        folder = tmp_path / "report" / doc["id"]
        folder.mkdir(parents=True)
        (folder / "report.json").write_text(json.dumps(doc), encoding="utf-8")
        opened = store.get(doc["id"])
        assert opened["team"] == "" and opened["name"] == "", i
    listed = store.list()
    assert len(listed) == 4
    assert all(isinstance(r["team"], str) and isinstance(r["name"], str) for r in listed)
