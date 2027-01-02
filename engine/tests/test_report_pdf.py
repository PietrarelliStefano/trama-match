"""PDF of the report: Unicode names, bad blocks, no page limit, parallel builds."""

from __future__ import annotations

import base64
import io
import shutil
import subprocess
import threading
from pathlib import Path

import pytest
from PIL import Image as PILImage

from trama_match import report_pdf

NAMES = ["Vlahović", "Çalhanoğlu", "Łukasz", "Ștefan", "Dvořák"]


def _png(w: int, h: int) -> str:
    buf = io.BytesIO()
    PILImage.new("RGB", (w, h), (200, 30, 30)).save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def _long_report() -> list[dict]:
    para = "Il blocco medio si alza dopo il recupero palla e la squadra accorcia in avanti con i centrocampisti. " * 6
    blocks = [{"type": "title", "text": "Sassuolo", "subtitle": "Report squadra · ultime 5 partite"}]
    for k in range(9):
        blocks += [{"type": "heading", "text": f"Sezione {k + 1}"}, {"type": "paragraph", "text": para},
                   {"type": "table", "columns": ["A", "B"], "rows": [[str(i), "x"] for i in range(14)]}]
    return blocks


def test_bundled_font_has_the_latin_extended_letters():
    regular, bold = report_pdf.fonts()
    # R1: Inter for the text, as the video; DejaVu for a text with a letter Inter lacks (never Helvetica).
    assert regular == report_pdf.TEXT and bold == report_pdf.TEXT_BOLD
    for n in NAMES:
        for name in report_pdf._text_faces(n):
            face = report_pdf.pdfmetrics.getFont(name).face
            assert [ch for ch in n if ord(ch) not in face.charToGlyph] == []
    assert report_pdf._text_faces("Dumitrescu Ștefan")[0] == report_pdf.FONT
    assert (report_pdf.FONTS_DIR / "LICENSE").is_file()
    assert report_pdf._clean("Vlahović ≥ 3") == "Vlahović ≥ 3"
    assert report_pdf._clean("chiave \U0001d11e") == "chiave ?"   # a character the font lacks


def test_unicode_names_are_written_with_the_embedded_font(tmp_path):
    blocks = [{"type": "title", "text": "Inter · " + NAMES[1]},
              {"type": "table", "columns": ["Giocatore", "Minuti"], "rows": [[n, "90"] for n in NAMES]},
              {"type": "bullets", "items": [f"{NAMES[0]} segna di testa"]}]
    path = report_pdf.build(blocks, tmp_path / "nomi.pdf", "Report " + NAMES[0], "MatchMind · " + NAMES[2])
    raw = path.read_bytes()
    assert b"Inter" in raw and b"/Helvetica" not in raw
    if shutil.which("pdftotext"):
        text = subprocess.run(["pdftotext", str(path), "-"], capture_output=True, text=True, check=True).stdout
        for n in NAMES:
            assert n in text


def test_no_shrinking_any_more_and_shared_styles_untouched(tmp_path):
    blocks = _long_report()
    free = report_pdf.build_pdf(blocks, tmp_path / "libero.pdf", "Report", "MatchMind")
    limited = report_pdf.build_pdf(blocks, tmp_path / "tre.pdf", "Report", "MatchMind", max_pages=3)
    # The team report has no page limit: a limit only gives a warning, the layout is the same.
    assert free.pages == limited.pages > 3 and free.warning is None and "pagine" in limited.warning
    assert report_pdf.page_count(free.path) == free.pages
    assert report_pdf.STYLES["paragraph"].fontSize == report_pdf._make_styles()["paragraph"].fontSize == 8.93
    assert report_pdf.build(blocks[:3], tmp_path / "p.pdf", "R", "M") == tmp_path / "p.pdf"
    assert not list(tmp_path.glob("*.tmp.pdf")) and not list(tmp_path.glob(".*.tmp.pdf"))


def test_parallel_builds_give_the_same_pages(tmp_path):
    blocks = _long_report()
    alone = report_pdf.build_pdf(blocks, tmp_path / "a0.pdf", "R", "M").pages
    got: dict[str, int] = {}
    errors: list[BaseException] = []

    def run(name: str) -> None:
        try:
            for k in range(3):
                got[f"{name}{k}"] = report_pdf.build_pdf(blocks, tmp_path / f"{name}{k}.pdf", "R", "M").pages
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=run, args=(n,)) for n in ("a", "b", "c")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors and set(got.values()) == {alone}


def test_bad_blocks_raise_clear_errors(tmp_path):
    out = tmp_path / "x.pdf"
    with pytest.raises(report_pdf.PdfInputError, match="tabella vuota"):
        report_pdf.build([{"type": "table", "columns": [], "rows": []}], out, "R", "M")
    with pytest.raises(report_pdf.PdfInputError, match="immagine non leggibile"):
        report_pdf.build([{"type": "title", "text": "T", "logo": "data:image/png;base64,@@@non-base64@@@"}], out, "R", "M")
    with pytest.raises(report_pdf.PdfInputError, match="Blocco 2"):
        report_pdf.build([{"type": "heading", "text": "H"},
                          {"type": "image", "src": "data:image/png;base64," + base64.b64encode(b"not a png").decode()}], out, "R", "M")
    assert issubclass(report_pdf.PdfInputError, ValueError) and issubclass(report_pdf.PdfLayoutError, ValueError)
    assert not out.exists() and not list(tmp_path.iterdir())


def test_tall_images_are_scaled_down_and_ragged_tables_padded(tmp_path):
    blocks = [{"type": "image", "src": _png(40, 2000), "caption": "Mappa di calore"},
              {"type": "images", "items": [{"src": _png(20, 1500)}, {"src": _png(300, 200)}]},
              {"type": "title", "text": "Logo largo", "logo": _png(300, 60)},
              {"type": "table", "columns": ["A", "B", "C"], "rows": [["1"], ["1", "2", "3", "4"]]},
              {"type": "table", "columns": ["Solo intestazione"], "rows": []}]
    res = report_pdf.build_pdf(blocks, tmp_path / "alte.pdf", "R", "M")
    assert res.path.is_file() and res.pages >= 1
    # The tall picture keeps its proportions inside the page.
    flow = report_pdf.flowables(blocks[:1])[0]
    image = flow   # the picture itself: no KeepTogether around it (titles take it along)
    assert image.drawHeight <= report_pdf.MAX_IMAGE_H + 0.01
    assert image.drawWidth / image.drawHeight == pytest.approx(40 / 2000, rel=0.01)


def _text_pages(path: Path) -> list[str]:
    if not shutil.which("pdftotext"):
        pytest.skip("pdftotext non installato")
    out = subprocess.run(["pdftotext", "-layout", str(path), "-"], capture_output=True, text=True, check=True).stdout
    return out.split("\f")


def test_titles_never_stay_alone_at_the_foot_of_a_page(tmp_path):
    # A paragraph that leaves room only for the titles, then a picture: section, band and subheading
    # must go to the next page with it.
    filler = {"type": "spacer", "height": 1}
    blocks = [filler, {"type": "image", "src": _png(600, 700), "max_height": 200},
              {"type": "section", "text": "3 - ANALISI DATI"}, {"type": "band", "text": "Fase offensiva"},
              {"type": "subheading", "text": "Costruzione dal basso"}, {"type": "image", "src": _png(600, 700), "max_height": 120}]
    result = report_pdf.build_pdf(blocks, tmp_path / "t.pdf", "Report", "")
    pages = _text_pages(result.path)
    assert result.pages == 2
    assert "ANALISI DATI" not in pages[0] and "Fase offensiva" not in pages[0] and "Costruzione" not in pages[0]
    assert "ANALISI DATI" in pages[1] and "COSTRUZIONE DAL BASSO" in pages[1]


def test_picture_height_limit_and_real_arrow(tmp_path):
    # Two tall pictures limited to 60 mm each fit one page with their text; without the limit they would not.
    tall = _png(400, 1200)
    blocks = [{"type": "image", "src": tall, "max_height": 60}, {"type": "images", "items": [{"src": tall}, {"src": tall}], "max_height": 60, "width": 0.8},
              {"type": "paragraph", "text": "66° Pisilli → Mora"}]
    result = report_pdf.build_pdf(blocks, tmp_path / "h.pdf", "Report", "")
    assert result.pages == 1
    text = "".join(_text_pages(result.path))
    assert "Pisilli → Mora" in text and "->" not in text
    # Captions and notes are never under 7 pt.
    assert report_pdf.STYLES["note"].fontSize >= 7 and report_pdf.STYLES["caption"].fontSize >= 7


def test_header_is_the_video_banner_in_the_reports_colour(tmp_path):
    # R1: colour block at the left, the dark bar, a thin bar in the colour under it (as the video's banner).
    header = {"type": "header", "home": "Parma", "away": "AS Roma", "team": "Parma", "accent": "#f5d400",
              "background": "#0e1216", "next": "Parma – AS Roma · 21 nov · 18:00",
              "lines": ["Stagione 2026-27 · Serie A – 12ª giornata", "Sabato 21 novembre 2026 – h.18.00"]}
    result = report_pdf.build_pdf([header, {"type": "paragraph", "text": "Testo"}], tmp_path / "b.pdf", "Report", "")
    if not shutil.which("pdftoppm"):
        pytest.skip("pdftoppm non installato")
    subprocess.run(["pdftoppm", "-r", "50", "-png", "-singlefile", str(result.path), str(tmp_path / "b")], check=True)
    im = PILImage.open(tmp_path / "b.png").convert("RGB")
    w, _ = im.size
    yellow = lambda p: abs(p[0] - 0xF5) < 14 and abs(p[1] - 0xD4) < 14 and p[2] < 40  # noqa: E731
    y = int(8 / 25.4 * 50)
    assert yellow(im.getpixel((2, y))) and yellow(im.getpixel((w - 3, y)))           # the two colour blocks
    assert all(v < 0x20 for v in im.getpixel((int(w * 0.45), y)))                     # the dark bar
    assert yellow(im.getpixel((int(w * 0.5), int(16.6 / 25.4 * 50))))                 # the bar under it
    text = "".join(_text_pages(result.path))
    assert "PARMA" in text and "PROSSIMA PARTITA" in text


def test_theme_falls_back_to_the_home_colour_and_picks_a_readable_ink():
    th = report_pdf._theme_from({"home_color": "#f5d400"})
    assert report_pdf._hex(th.accent) == "#F5D400" and report_pdf._hex(th.on_accent) == report_pdf.brand.CARD_PHASE_INK
    assert report_pdf._hex(report_pdf._theme_from({"accent": "#123a5a"}).on_accent) == "#FFFFFF"
    assert report_pdf._hex(report_pdf._theme_from(None).accent) == report_pdf.NEUTRAL_ACCENT


def test_marks_say_where_the_blocks_with_a_ref_were_drawn(tmp_path):
    blocks = [
        {"type": "cover", "title": "Team Report", "team": "Roma", "color": "#8e1f2f", "sections": [], "ref": "section:cover"},
        {"type": "section", "text": "1 - LA ROSA", "ref": "section:rosa"},
        {"type": "table", "columns": ["#", "Giocatore"], "rows": [[str(i), "x"] for i in range(120)], "ref": "field:rosa:squad"},
        {"type": "columns", "widths": [0.5, 0.5], "border": True,
         "items": [[{"type": "comment", "text": "Molto aggressivi. " * 20, "ref": "comment:inattive_favore"}], [{"type": "paragraph", "text": "senza ref"}]]},
        {"type": "pagebreak"},
        {"type": "section", "text": "2 - TEAM OVERVIEW", "ref": "section:overview"},
        {"type": "note", "text": "fine"},
    ]
    res = report_pdf.build_pdf(blocks, tmp_path / "r.pdf", "t", "f")
    by_ref: dict[str, list[dict]] = {}
    for m in res.marks:
        by_ref.setdefault(m["ref"], []).append(m)
        assert 0 <= m["x"] <= 1 and 0 <= m["y"] <= 1 and 0 < m["w"] <= 1 and 0 < m["h"] <= 1 and m["y"] + m["h"] <= 1.001
    assert set(by_ref) == {"section:cover", "section:rosa", "field:rosa:squad", "comment:inattive_favore", "section:overview"}
    assert by_ref["section:cover"][0]["page"] == 1 and by_ref["section:cover"][0]["h"] > 0.9
    assert by_ref["section:rosa"][0]["page"] == 2
    # A table split across pages leaves a mark on each of them.
    assert [m["page"] for m in by_ref["field:rosa:squad"]] == [2, 3, 4]
    # A block inside a table of columns is found too, in its own column.
    inner = by_ref["comment:inattive_favore"][0]
    assert inner["page"] == 4 and inner["w"] < 0.5 and inner["x"] < 0.1
    assert by_ref["section:overview"][0]["page"] == res.pages == 5
    # Without refs: no marks, and the same pages.
    def bare(b: dict) -> dict:
        out = {k: v for k, v in b.items() if k != "ref"}
        if "items" in out and out["type"] == "columns":
            out["items"] = [[bare(x) for x in col] for col in out["items"]]
        return out

    plain = [bare(b) for b in blocks]
    again = report_pdf.build_pdf(plain, tmp_path / "p.pdf", "t", "f")
    assert again.marks == [] and again.pages == res.pages


def test_pages_as_pictures(tmp_path):
    pytest.importorskip("pypdfium2")
    res = report_pdf.build_pdf([{"type": "title", "text": "Uno"}, {"type": "pagebreak"}, {"type": "paragraph", "text": "Due"}], tmp_path / "r.pdf", "t", "")
    assert report_pdf.can_render()
    png = report_pdf.render_page(res.path, 2, 600)
    image = PILImage.open(io.BytesIO(png))
    assert image.format == "PNG" and image.width == 600 and abs(image.height / image.width - 297 / 210) < 0.01
    assert image.convert("L").getextrema()[0] < 128      # something is drawn on it
    with pytest.raises(KeyError):
        report_pdf.render_page(res.path, 3)
    with pytest.raises(FileNotFoundError):
        report_pdf.render_page(tmp_path / "manca.pdf", 1)


def test_cover_and_header_titles_in_archivo_and_barlow_with_a_fallback(tmp_path):
    # Identity 3.0: titles in Archivo and «Regia» bars in Barlow Condensed (bundled TTF); a name with letters outside
    # their Latin-1 subset is still written whole, in the body font.
    assert report_pdf._face("AS Roma", "title") == report_pdf.TITLE_FONT
    assert report_pdf._face("SERIE A", "bar") == report_pdf.BAR_FONT
    assert report_pdf._face("Beşiktaş", "title") == report_pdf.fonts()[1]
    blocks = [
        {"type": "header", "home": "Beşiktaş", "away": "AS Roma", "lines": ["Stagione 2026-27"]},
        {"type": "cover", "title": "Team Report", "team": "Beşiktaş", "season": "Stagione 2026-27", "competition": "Süper Lig",
         "sections": [{"label": "1 - Rosa e statistiche"}]},
        {"type": "paragraph", "text": "Testo"},
    ]
    result = report_pdf.build_pdf(blocks, tmp_path / "c.pdf", "Report", "")
    raw = result.path.read_bytes()
    assert b"BarlowCondensed" in raw
    text = "".join(_text_pages(result.path))
    assert "BEŞIKTAŞ" in text and "TEAM REPORT" in text
    assert report_pdf._numbered("1 - ROSA") == ("1", "ROSA") and report_pdf._numbered("ROSA") == ("", "ROSA")


def test_a_short_section_follows_on_the_same_page_when_there_is_room(tmp_path):
    text = [{"type": "paragraph", "text": "Ultima gara."}]
    tail = [{"type": "paragraph", "text": "Rigoristi: 10 Zaccagni."}]
    soft = report_pdf.build_pdf(text + [{"type": "pagebreak", "room": 90}] + tail, tmp_path / "a.pdf", "R", "M")
    hard = report_pdf.build_pdf(text + [{"type": "pagebreak"}] + tail, tmp_path / "b.pdf", "R", "M")
    assert (soft.pages, hard.pages) == (1, 2)
    # Without the room left, a new page as before.
    full = [{"type": "spacer", "height": 200}] + text
    assert report_pdf.build_pdf(full + [{"type": "pagebreak", "room": 90}] + tail, tmp_path / "c.pdf", "R", "M").pages == 2


def test_two_clip_cards_a_page_with_the_video_banner(tmp_path):
    """R2: a clip's card is the banner of the video (number on the team's colour), its frame and the explanation;
    two cards fit a page and a card is never split."""
    buf = io.BytesIO()
    PILImage.new("RGB", (1600, 900), (40, 120, 60)).save(buf, "JPEG")
    frame = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    explanation = "Il portiere esce palla al piede e il mediano si abbassa tra i centrali: la prima pressione salta. " * 3
    cards = [
        {"type": "box", "keep": True, "border": False, "items": [
            {"type": "clipbar", "number": f"{n:02d}", "title": "Uscita dal basso", "text": "Palla al portiere", "meta": "12' · 0–0 · video 00:42"},
            {"type": "image", "src": frame, "max_height": 80},
            {"type": "box", "items": [{"type": "paragraph", "text": explanation}, {"type": "paragraph", "text": "Pressare il centrale.", "bold": True}]},
        ]}
        for n in range(1, 5)
    ]
    result = report_pdf.build_pdf(cards, tmp_path / "clip.pdf", "Report", "")
    assert result.pages == 2
    pages = _text_pages(result.path)
    assert "01" in pages[0] and "02" in pages[0] and "03" in pages[1]
    assert "USCITA DAL BASSO" in pages[0] and "12' · 0–0" in pages[0].replace("’", "'")
