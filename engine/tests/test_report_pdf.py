"""PDF of the report: Unicode names, bad blocks, page limit, parallel builds."""

from __future__ import annotations

import base64
import io
import shutil
import subprocess
import threading
from pathlib import Path

import pytest
from PIL import Image as PILImage

from matchmind import report_pdf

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
    assert regular == report_pdf.FONT and bold == report_pdf.FONT_BOLD   # not the Helvetica fallback
    for name in (regular, bold):
        face = report_pdf.pdfmetrics.getFont(name).face
        missing = [ch for n in NAMES for ch in n if ord(ch) not in face.charToGlyph]
        assert missing == []
    assert (report_pdf.FONTS_DIR / "LICENSE").is_file()
    assert report_pdf._clean("Vlahović ≥ 3") == "Vlahović ≥ 3"
    assert report_pdf._clean("chiave \U0001d11e") == "chiave ?"   # a character the font lacks


def test_unicode_names_are_written_with_the_embedded_font(tmp_path):
    blocks = [{"type": "title", "text": "Inter · " + NAMES[1]},
              {"type": "table", "columns": ["Giocatore", "Minuti"], "rows": [[n, "90"] for n in NAMES]},
              {"type": "bullets", "items": [f"{NAMES[0]} segna di testa"]}]
    path = report_pdf.build(blocks, tmp_path / "nomi.pdf", "Report " + NAMES[0], "MatchMind · " + NAMES[2])
    raw = path.read_bytes()
    assert b"DejaVuSans" in raw and b"/Helvetica" not in raw
    if shutil.which("pdftotext"):
        text = subprocess.run(["pdftotext", str(path), "-"], capture_output=True, text=True, check=True).stdout
        for n in NAMES:
            assert n in text


def test_page_limit_never_touches_shared_styles_and_says_when_it_does_not_fit(tmp_path):
    blocks = _long_report()
    fitted = report_pdf.build_pdf(blocks, tmp_path / "tre.pdf", "Report", "MatchMind", max_pages=3)
    assert fitted.fits and fitted.warning is None and fitted.pages <= 3 and fitted.scale < 1
    assert report_pdf.page_count(fitted.path) == fitted.pages
    assert report_pdf.STYLES["paragraph"].fontSize == report_pdf._make_styles()["paragraph"].fontSize == 8.55
    over = report_pdf.build_pdf(blocks * 3, tmp_path / "uno.pdf", "Report", "MatchMind", max_pages=1)
    assert not over.fits and over.pages > 1 and over.scale == report_pdf.FIT_STEPS[-1][0]
    assert "massimo 1" in over.warning and over.path.is_file()
    # build() still returns the path.
    assert report_pdf.build(blocks[:3], tmp_path / "p.pdf", "R", "M") == tmp_path / "p.pdf"
    assert not list(tmp_path.glob("*.tmp.pdf")) and not list(tmp_path.glob(".*.tmp.pdf"))


def test_parallel_builds_do_not_mix_their_settings(tmp_path):
    blocks = _long_report()
    alone_fit = report_pdf.build_pdf(blocks, tmp_path / "a0.pdf", "R", "M", max_pages=3).pages
    alone_free = report_pdf.build_pdf(blocks, tmp_path / "b0.pdf", "R", "M").pages
    got: dict[str, int] = {}
    errors: list[BaseException] = []

    def run(name: str, limit: int | None) -> None:
        try:
            for k in range(3):
                got[f"{name}{k}"] = report_pdf.build_pdf(blocks, tmp_path / f"{name}{k}.pdf", "R", "M", max_pages=limit).pages
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=run, args=("fit", 3)), threading.Thread(target=run, args=("free", None)),
               threading.Thread(target=run, args=("same", 3))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert {got[f"fit{k}"] for k in range(3)} == {alone_fit} == {got[f"same{k}"] for k in range(3)}
    assert {got[f"free{k}"] for k in range(3)} == {alone_free}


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
    image = flow._content[0]
    assert image.drawHeight <= report_pdf.MAX_IMAGE_H + 0.01
    assert image.drawWidth / image.drawHeight == pytest.approx(40 / 2000, rel=0.01)
