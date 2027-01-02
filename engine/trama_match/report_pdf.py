"""PDF of the team report, built offline from blocks composed by the interface.

The same blocks drive the preview in the app, so what the analyst reads there is
what ends up in the PDF. The look is the video's (R1, `PROGETTAZIONE.md` §3.5ter): one colour, the team's, with the
graphite of the suite; the page header is the video's banner in small (colour block, dark bar, colour block with the
page number), section titles are «Regia» strips, labels and big numbers in Barlow Condensed, text in Inter.

Block types:
  {"type": "header", "home", "away", "home_logo"?, "away_logo"?, "home_color"?, "away_color"?, "lines": [str, …],
      "team"?, "logo"?, "subtitle"?, "next"?, "accent"?, "on_accent"?, "background"?, "sources"?}
      (not drawn where it stands: the band at the top of every page but the cover; `accent` is the colour of the
      whole report, `on_accent` the ink on it)
  {"type": "cover", "title", "matchday", "season", "competition", "logo"?, "team", "color", "coach", "when",
      "stadium", "sections": [{"label", "source"?}]}  (a whole page)
  {"type": "section", "text", "number"?, "source"?} · {"type": "band", "text"} · {"type": "subheading", "text"}
  {"type": "title", "text", "subtitle"?, "logo"?} · {"type": "heading" | "paragraph" | "note" | "comment", "text"}
      (a paragraph with "bold": true is set in bold: the implication of a key moment)
  {"type": "bullets", "items"} · {"type": "fields", "items": [{"label", "text"}]}
  {"type": "table", "columns", "rows", "widths"?, "style"? ("model" | "plain" | "grid"), "numbered"?, "align"?,
      "size"?, "shade"? (cell colours, null = none), "bold"? (columns in bold)}
  {"type": "image", "src" (data URL), "caption"?, "width"? (0-1), "max_height"? (mm)}
  {"type": "images", "items": [image, …], "width"? (0-1, of the row), "max_height"? (mm)}
Titles (section, band, subheading, heading) never stay alone at the foot of a page: they move with what follows.
  {"type": "columns", "widths": [fractions], "items": [[block, …], …], "border"?}
  {"type": "box", "items": [block, …], "border"? (default true), "keep"? (never split across pages)}
  {"type": "spacer", "height" (mm)} · {"type": "pagebreak", "room"?: mm (a new page only if less is left)}
  R1 «Risultati e numeri»: {"type": "form", "items": [{"result", "score", "opponent", "venue", "date"}]} ·
  {"type": "kpis", "items": [{"value", "label"}]} · {"type": "compare", "team", "opponents",
  "rows": [{"label", "team", "opponents", "a", "b"}]} · {"type": "bars", "labels", "series": [{"label", "values"}]}
Any block, nested ones too, may carry "ref" (a name chosen by the interface): build_pdf() then says where it was
drawn (`PdfResult.marks`: page and rectangle), so the preview can lead from a place on the page to its field.
`render_page()` gives a page of the written PDF as a picture (pypdfium2), for the preview in real pages.
"""

from __future__ import annotations

import base64
import contextvars
import io
import os
import re
import threading
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate,
    Flowable,
    Frame,
    Image,
    KeepTogether,
    ListFlowable,
    ListItem,
    NextPageTemplate,
    PageBreak,
    CondPageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)
from reportlab.platypus.doctemplate import LayoutError

from . import brand

INK = colors.HexColor("#16191d")
MUTED = colors.HexColor("#5f6873")
LINE = colors.HexColor("#c9d3dc")
# The model's palette: blue header rows and bars, dark-blue numbered cells.
BLUE = colors.HexColor("#1d9bd7")
# R1: the paper of the suite, the rules between rows, the quiet background of a comment.
PAPER_INK = colors.HexColor(brand.PAPER_INK)
PAPER_MUTED = colors.HexColor(brand.PAPER_MUTED)
RULE = colors.HexColor(brand.PAPER_RULE)
HAIRLINE = colors.HexColor("#E4DFD3")
NOTE_BG = colors.HexColor("#FAF8F4")
NEUTRAL_ACCENT = "#E6AD46"


@dataclass(frozen=True)
class Theme:
    """The report's colour (the team's, as in the video), the ink on it and the dark of the cover."""
    accent: colors.Color
    on_accent: colors.Color
    background: colors.Color


def _theme_from(header: dict[str, Any] | None) -> Theme:
    h = header or {}
    accent = _colour(h.get("accent") or h.get("home_color"), colors.HexColor(NEUTRAL_ACCENT))
    dark = 0.2126 * accent.red + 0.7152 * accent.green + 0.0722 * accent.blue < 0.55
    on = _colour(h.get("on_accent"), colors.white if dark else colors.HexColor(brand.CARD_PHASE_INK))
    return Theme(accent, on, _colour(h.get("background"), colors.HexColor(brand.CARD_BASE)))


_THEME: contextvars.ContextVar[Theme | None] = contextvars.ContextVar("report_theme", default=None)


def theme() -> Theme:
    return _THEME.get() or _theme_from(None)
BLUE_DARK = colors.HexColor("#123a5a")
BLUE_TEXT = colors.HexColor("#1f5e8c")
HEAD_BG = colors.HexColor("#eef3f7")
ROW_BG = colors.HexColor("#f7f9fb")


class PdfError(ValueError):
    """The PDF cannot be made from these blocks; the message is for the analyst (Italian)."""


class PdfInputError(PdfError):
    """A block is not valid (empty table, unreadable image…)."""


class PdfLayoutError(PdfError):
    """ReportLab could not lay the blocks out on the page."""


# -- fonts -------------------------------------------------------------------
# ReportLab's own fonts (Helvetica, Vera) stop at Latin-1: "Vlahović", "Çalhanoğlu"
# or "Łukasz" would come out with black boxes. DejaVu Sans covers Latin Extended
# and is bundled with the engine (trama_match/fonts, licence next to the files).
FONTS_DIR = Path(__file__).with_name("fonts")
FONT, FONT_BOLD = "TramaSans", "TramaSans-Bold"
_font_lock = threading.Lock()
_fonts: tuple[str, str] | None = None


def fonts() -> tuple[str, str]:
    """(regular, bold) of the text: Inter (R1, as the video), DejaVu if Inter is missing, Helvetica if both are."""
    global _fonts
    with _font_lock:
        if _fonts is None:
            try:
                pdfmetrics.registerFont(TTFont(FONT, str(FONTS_DIR / "DejaVuSans.ttf")))
                pdfmetrics.registerFont(TTFont(FONT_BOLD, str(FONTS_DIR / "DejaVuSans-Bold.ttf")))
                pdfmetrics.registerFontFamily(FONT, normal=FONT, bold=FONT_BOLD, italic=FONT, boldItalic=FONT_BOLD)
                _fonts = (FONT, FONT_BOLD)
            except Exception:  # noqa: BLE001 - a broken install still gives a (Latin-1) PDF
                _fonts = ("Helvetica", "Helvetica-Bold")
            try:
                pdfmetrics.registerFont(TTFont(TEXT, str(FONTS_DIR / "Inter_Regular.ttf")))
                pdfmetrics.registerFont(TTFont(TEXT_BOLD, str(FONTS_DIR / "Inter_SemiBold.ttf")))
                pdfmetrics.registerFontFamily(TEXT, normal=TEXT, bold=TEXT_BOLD, italic=TEXT, boldItalic=TEXT_BOLD)
                _fonts = (TEXT, TEXT_BOLD) if _fonts[0] == FONT else _fonts
            except Exception:  # noqa: BLE001 - DejaVu stands in
                pass
        return _fonts


# Inter (Latin Extended-A subset) for the text; a text with a letter it lacks ("ș") is set in DejaVu instead.
TEXT, TEXT_BOLD = "TramaText", "TramaText-Bold"


def _text_faces(text: str) -> tuple[str, str]:
    """(regular, bold) able to write every letter of `text`."""
    regular, bold = fonts()
    if regular != TEXT:
        return regular, bold
    glyphs = pdfmetrics.getFont(TEXT).face.charToGlyph
    if all(ord(ch) in glyphs or ch in "\n\t" for ch in text):
        return regular, bold
    return (FONT, FONT_BOLD) if _dejavu_ok() else ("Helvetica", "Helvetica-Bold")


def _dejavu_ok() -> bool:
    try:
        pdfmetrics.getFont(FONT)
        return True
    except KeyError:
        return False


# Identity 3.0 of the suite (BRAND §13): titles in Archivo, «Regia» bars in Barlow Condensed. Both are Latin-1
# subsets, so a text with other letters ("Beşiktaş") is written in the bold body font instead.
TITLE_FONT, BAR_FONT, NUMBER_FONT = "TramaTitle", "TramaBar", "TramaNumber"
_display: dict[str, str] = {}


def _display_font(name: str, file: str) -> str | None:
    with _font_lock:
        if name not in _display:
            try:
                pdfmetrics.registerFont(TTFont(name, str(FONTS_DIR / file)))
                _display[name] = name
            except Exception:  # noqa: BLE001 - the body font stands in
                _display[name] = ""
        return _display[name] or None


def _face(text: str, kind: str) -> str:
    """The font for a title ("title", Archivo), a bar ("bar", Barlow Condensed 700) or a big number ("number", Barlow
    Condensed 800), if it has every letter of `text`; else the bold text font."""
    if kind == "title":
        name = _display_font(TITLE_FONT, "Archivo_700Bold.ttf")
    elif kind == "number":
        name = _display_font(NUMBER_FONT, "BarlowCondensed_800ExtraBold.ttf") or _display_font(BAR_FONT, "BarlowCondensed_700Bold.ttf")
    else:
        name = _display_font(BAR_FONT, "BarlowCondensed_700Bold.ttf")
    if name:
        glyphs = pdfmetrics.getFont(name).face.charToGlyph
        if all(ord(ch) in glyphs for ch in text):
            return name
    return _text_faces(text)[1]


# DejaVu Sans runs about 12% wider than Helvetica: its letters are set a little smaller.
DEJAVU_FIT = 0.9
INTER_FIT = 0.94

# Characters some fonts lack, with a plain stand-in.
_PLAIN = {"≥": ">=", "≤": "<=", "→": "›", "←": "‹", "⇄": "<->"}


def _clean(text: Any) -> str:
    regular, _ = fonts()
    out = str(text)
    if regular == "Helvetica":
        for a, b in _PLAIN.items():
            out = out.replace(a, b)
        return out
    face = pdfmetrics.getFont(FONT if _dejavu_ok() else regular).face
    return "".join(ch if ch in "\n\t" or ord(ch) in face.charToGlyph else _PLAIN.get(ch, "?") for ch in out)


def _make_styles() -> dict[str, ParagraphStyle]:
    regular, bold = fonts()
    fit = DEJAVU_FIT if regular == FONT else INTER_FIT if regular == TEXT else 1.0

    def f(v: float) -> float:
        return round(v * fit, 2)

    base = ParagraphStyle("base", fontName=regular, fontSize=f(9.5), leading=13.5, textColor=PAPER_INK, alignment=TA_LEFT)
    return {
        "title": ParagraphStyle("title", parent=base, fontName=bold, fontSize=f(22), leading=26, spaceAfter=4),
        "subtitle": ParagraphStyle("subtitle", parent=base, fontSize=f(11), leading=15, textColor=MUTED, spaceAfter=10),
        "heading": ParagraphStyle("heading", parent=base, fontName=bold, fontSize=f(12.5), leading=16, spaceBefore=8,
                                  spaceAfter=4, keepWithNext=1),
        "section": ParagraphStyle("section", parent=base, fontName=bold, fontSize=f(14), leading=18, alignment=TA_CENTER,
                                  spaceAfter=6, keepWithNext=1),
        "band": ParagraphStyle("band", parent=base, fontName=bold, fontSize=f(12), leading=15, textColor=colors.white,
                               alignment=TA_CENTER),
        "subheading": ParagraphStyle("subheading", parent=base, fontName=bold, fontSize=f(10.5), leading=14, spaceBefore=6,
                                     keepWithNext=1),
        "paragraph": ParagraphStyle("paragraph", parent=base, spaceAfter=6),
        "comment": ParagraphStyle("comment", parent=base, fontSize=f(10), leading=14),
        # A7: an empty comment in the preview only (never sent by the export): grey, to be clicked.
        "placeholder": ParagraphStyle("placeholder", parent=base, fontSize=f(9), leading=12, textColor=PAPER_MUTED),
        # Notes and captions never under 7 pt.
        "note": ParagraphStyle("note", parent=base, fontSize=max(7.0, f(8)), leading=10, textColor=PAPER_MUTED, spaceAfter=4),
        "cell": ParagraphStyle("cell", parent=base, fontSize=f(8.5), leading=10.5),
        "cellhead": ParagraphStyle("cellhead", parent=base, fontName=bold, fontSize=f(8.5), leading=10.5),
        "caption": ParagraphStyle("caption", parent=base, fontSize=max(7.0, f(8.5)), leading=10, textColor=PAPER_MUTED, spaceBefore=2,
                                  alignment=TA_CENTER),
        "field": ParagraphStyle("field", parent=base, fontSize=f(9.5), leading=13),
    }


STYLES = _make_styles()
PAGE_W, PAGE_H = A4
MARGIN = 12 * mm
HEADER_H = 16 * mm
TOP = HEADER_H + 6 * mm
BOTTOM = 12 * mm
FRAME_W = PAGE_W - 2 * MARGIN
FRAME_H = PAGE_H - TOP - BOTTOM
# Tallest image: the frame less its padding and room for a caption.
MAX_IMAGE_H = FRAME_H - 12 - 30


def _p(text: Any, style: str | ParagraphStyle, markup: bool = False) -> Paragraph:
    st = STYLES[style] if isinstance(style, str) else style
    clean = _clean(text)
    body = clean if markup else escape(clean)
    if st.fontName in (TEXT, TEXT_BOLD):
        regular, bold = _text_faces(re.sub(r"<[^>]+>", "", clean) if markup else clean)
        if regular != TEXT:
            st = ParagraphStyle(f"{st.name}-dv", parent=st, fontName=bold if st.fontName == TEXT_BOLD else regular,
                                fontSize=round(st.fontSize * DEJAVU_FIT / INTER_FIT, 2))
            body = body.replace(f'name="{TEXT_BOLD}"', f'name="{bold}"').replace(f'name="{TEXT}"', f'name="{regular}"')
    return Paragraph(body.replace("\n", "<br/>"), st)


def _colour(value: Any, fallback: colors.Color) -> colors.Color:
    if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value.strip()):
        return colors.HexColor(value.strip())
    return fallback


def _tint(c: colors.Color, amount: float) -> colors.Color:
    """Towards white by `amount` (0..1)."""
    return colors.Color(c.red + (1 - c.red) * amount, c.green + (1 - c.green) * amount, c.blue + (1 - c.blue) * amount)


def _decode(src: str, what: str) -> tuple[bytes, int, int]:
    """Bytes and size of a data URL image; PdfInputError if it cannot be read."""
    try:
        data = base64.b64decode(src.split(",", 1)[1], validate=False)
        iw, ih = ImageReader(io.BytesIO(data)).getSize()
    except Exception as exc:  # noqa: BLE001 - base64, PIL and ReportLab each raise their own errors
        raise PdfInputError(f"{what}: immagine non leggibile") from exc
    if not iw or not ih:
        raise PdfInputError(f"{what}: immagine vuota")
    return data, int(iw), int(ih)


def _reader(src: Any, what: str) -> tuple[ImageReader, int, int] | None:
    if not isinstance(src, str) or "," not in src:
        return None
    data, iw, ih = _decode(src, what)
    return ImageReader(io.BytesIO(data)), iw, ih


def _max_h(block: dict[str, Any]) -> float:
    """The block's own height limit ("max_height", mm), never over the page's."""
    try:
        v = float(block.get("max_height") or 0) * mm
    except (TypeError, ValueError):
        v = 0
    return min(MAX_IMAGE_H, v) if v > 0 else MAX_IMAGE_H


def _image(src: str, width_frac: float, caption: str | None, avail: float, what: str = "Immagine",
           max_h: float = MAX_IMAGE_H) -> list[Any]:
    if not isinstance(src, str) or "," not in src:
        return []
    data, iw, ih = _decode(src, what)
    w = avail * max(0.05, min(1.0, width_frac))
    h = w * ih / iw
    if h > max_h:
        # Taller than the room: scaled down to fit instead of failing the layout.
        w, h = w * max_h / h, max_h
    flow: list[Any] = [Image(io.BytesIO(data), width=w, height=h)]
    if caption:
        flow.append(_p(caption, "caption"))
    return flow


# -- tables ------------------------------------------------------------------

# A cell with a figure only ("12", "3-1", "62%", "1-4-3-3", "77'"), written in the video's number font.
NUMERIC = re.compile(r"[-+]?\d[\d.,]*(\s?[-–/:x×]\s?\d[\d.,]*)*\s?[%'°]?")

def _table(block: dict[str, Any], avail: float, what: str = "Tabella") -> Table:
    columns = list(block.get("columns") or [])
    rows = [list(r) if isinstance(r, (list, tuple)) else [r] for r in (block.get("rows") or [])]
    if not columns and not rows:
        raise PdfInputError(f"{what}: tabella vuota (né colonne né righe)")
    n = max([len(columns)] + [len(r) for r in rows]) or 1
    if columns:
        columns += [""] * (n - len(columns))
    rows = [r + [""] * (n - len(r)) for r in rows]
    style_name = block.get("style") or "plain"
    try:
        size = float(block.get("size") or 0)
    except (TypeError, ValueError):
        size = 0
    cell = STYLES["cell"] if not size else ParagraphStyle("c", parent=STYLES["cell"], fontSize=size * DEJAVU_FIT, leading=size * 1.25)
    align = list(block.get("align") or [])
    bold_cols = set(block.get("bold") or [])

    def para(text: Any, col: int, head: bool, colour: colors.Color | None = None) -> Paragraph:
        a = align[col] if col < len(align) else ("left" if col <= (1 if block.get("numbered") else 0) else "center")
        st = ParagraphStyle("x", parent=cell, fontName=fonts()[1] if col in bold_cols else cell.fontName,
                            alignment={"left": TA_LEFT, "center": TA_CENTER, "right": 2}.get(a, TA_LEFT),
                            textColor=colour or PAPER_INK)
        raw = _clean(text)
        if head:
            # R1: column names as the video's labels, Barlow Condensed in capitals, quiet.
            face = _face(raw.upper(), "bar")
            st = ParagraphStyle("h", parent=st, fontName=face, fontSize=max(7.5, cell.fontSize), textColor=PAPER_MUTED)
            return Paragraph(escape(raw.upper()).replace("\n", "<br/>"), st)
        if raw and NUMERIC.fullmatch(raw.strip()):
            # Figures in the video's numbers: Barlow Condensed 800, a size up.
            face = _face(raw, "number")
            st = ParagraphStyle("n", parent=st, fontName=face, fontSize=cell.fontSize * 1.16, textColor=colour or PAPER_INK)
            return Paragraph(escape(raw).replace("\n", "<br/>"), st)
        if col in bold_cols and not head and "\n" in str(text):
            # Bold first line only (the player's name; his role under it in plain text).
            first, rest = str(text).split("\n", 1)
            regular, bold = _text_faces(_clean(text))
            plain = ParagraphStyle("y", parent=st, fontName=regular)
            body = f'<font name="{bold}">{escape(_clean(first))}</font><br/>{escape(_clean(rest)).replace(chr(10), "<br/>")}'
            return Paragraph(body, plain)
        return _p(text, st)

    numbered = bool(block.get("numbered")) and style_name == "model"
    th = theme()
    data = [[para(c, k, True) for k, c in enumerate(columns)]] if columns else []
    for row in rows:
        data.append([para(c, k, False, th.on_accent if numbered and k == 0 else None) for k, c in enumerate(row)])
    widths = block.get("widths")
    try:
        col_w = [avail * float(w) for w in widths] if widths and len(widths) == n else [avail / n] * n
    except (TypeError, ValueError):
        col_w = [avail / n] * n
    table = Table(data, colWidths=col_w, repeatRows=1 if columns else 0)
    head = 1 if columns else 0
    style: list[Any] = [
        ("FONTNAME", (0, 0), (-1, -1), fonts()[0]),   # ReportLab sets Helvetica on every cell otherwise
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        # Small print (a long squad on one page) takes less air between the rows.
        ("TOPPADDING", (0, 0), (-1, -1), 1.5 if 0 < size < 8 else 2.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5 if 0 < size < 8 else 2.5),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
    ]
    # R1: no grid, as the video's lists: thin rules between the rows, a dark one under the column names.
    style += [("LINEBELOW", (0, head), (-1, -1), 0.4, HAIRLINE)]
    if columns:
        style += [("LINEBELOW", (0, 0), (-1, 0), 1.1, PAPER_INK), ("BOTTOMPADDING", (0, 0), (-1, 0), 2)]
    if numbered and len(data) > head:
        style += [("BACKGROUND", (0, head), (0, -1), th.accent)]
    for r, line in enumerate(block.get("shade") or []):
        for k, c in enumerate(line or []):
            if c:
                style.append(("BACKGROUND", (k, r + head), (k, r + head), _colour(c, HEAD_BG)))
    table.setStyle(TableStyle(style))
    return table


# -- custom flowables -------------------------------------------------------

class Band(Flowable):
    """A dark bar with the report's colour on its left and the text in Barlow capitals («Fase offensiva», a match)."""

    def __init__(self, text: str, colour: colors.Color | None, width: float):
        super().__init__()
        self.text, self.width_ = _clean(text), width
        self.height_ = 7.5 * mm
        self.keepWithNext = 1

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        return aw, self.height_ + 5

    def draw(self) -> None:
        c = self.canv
        th = theme()
        c.setFillColor(colors.HexColor(brand.CARD_BAR))
        c.rect(0, 3, self.aw, self.height_, stroke=0, fill=1)
        c.setFillColor(th.accent)
        c.rect(0, 3, 2.2 * mm, self.height_, stroke=0, fill=1)
        text = self.text.upper()
        size = 11.5
        face = _face(text, "bar")
        while size > 7 and pdfmetrics.stringWidth(text, face, size) + 0.14 * size * len(text) > self.aw - 10 * mm:
            size -= 0.5
        _spaced(self.canv, text, 6 * mm, 3 + self.height_ / 2 - size * 0.34, size, brand.CARD_TITLE)


class SubHeading(Flowable):
    """A short line in the report's colour, then the title in Barlow capitals, quiet (as the video's labels)."""

    def __init__(self, text: str):
        super().__init__()
        self.text = _clean(text)
        self.keepWithNext = 1

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        self.lines = _split_words(self.text.upper(), _face(self.text.upper(), "bar"), 10, aw - 9 * mm, 0.12)
        return aw, 5 * mm + (len(self.lines) - 1) * 4.6 * mm + 2

    def draw(self) -> None:
        c = self.canv
        top = 5 * mm + (len(self.lines) - 1) * 4.6 * mm
        c.setFillColor(theme().accent)
        c.rect(0, top - 3.1 * mm, 6 * mm, 1.1 * mm, stroke=0, fill=1)
        for k, line in enumerate(self.lines):
            _spaced(c, line, 8.5 * mm, top - 3.8 * mm - k * 4.6 * mm, 10, brand.PAPER_MUTED, space=0.12)


def _split_words(text: str, face: str, size: float, room: float, space: float) -> list[str]:
    """Lines of a spaced-out Barlow text that fit `room`."""
    width = lambda t: pdfmetrics.stringWidth(t, face, size) + size * space * max(0, len(t) - 1)  # noqa: E731
    lines: list[str] = []
    for word in text.split():
        if lines and width(f"{lines[-1]} {word}") <= room:
            lines[-1] = f"{lines[-1]} {word}"
        else:
            lines.append(word)
    return lines or [""]


class SectionTitle(Flowable):
    """A «Regia» strip, the video's banner: the number on a block in the report's colour, the title on a graphite
    bar in Barlow capitals, the source at its right."""

    def __init__(self, text: str, colour: colors.Color | None = None, number: str = "", source: str = ""):
        super().__init__()
        n, label = _numbered(_clean(text))
        self.number = _clean(number) or n
        self.text, self.source = label, _clean(source)
        self.keepWithNext = 1

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        return aw, 11 * mm + 4 * mm

    def draw(self) -> None:
        c = self.canv
        th = theme()
        h, y, block = 11 * mm, 4 * mm, 13 * mm
        c.setFillColor(colors.HexColor(brand.CARD_BAR))
        c.rect(0, y, self.aw, h, stroke=0, fill=1)
        if self.number:
            c.setFillColor(th.accent)
            c.rect(0, y, block, h, stroke=0, fill=1)
            c.setFillColor(th.on_accent)
            size = 19.0
            face = _face(self.number, "number")
            c.setFont(face, size)
            c.drawCentredString(block / 2, y + h / 2 - size * 0.34, self.number)
        x = (block if self.number else 0) + 5 * mm
        source = self.source.upper()
        room = self.aw - x - (pdfmetrics.stringWidth(source, _face(source, "bar"), 7.5) * 1.2 + 8 * mm if source else 4 * mm)
        text = self.text.upper()
        size = 14.0
        face = _face(text, "bar")
        while size > 8 and pdfmetrics.stringWidth(text, face, size) + 0.14 * size * len(text) > room:
            size -= 0.5
        _spaced(c, text, x, y + h / 2 - size * 0.34, size, brand.CARD_TITLE)
        if source:
            _spaced(c, source, self.aw - 5 * mm, y + h / 2 - 2.6, 7.5, brand.CARD_EYEBROW, right=True)


class ClipBar(Flowable):
    """R2: the banner of a clip of the video, printed: title and short text on the graphite bar, where it is in the
    match at the right, the clip's two-digit number on a block in the report's colour (as in the video)."""

    def __init__(self, b: dict[str, Any]):
        super().__init__()
        self.number = _clean(str(b.get("number") or ""))[:3]
        self.title, self.text, self.meta = _clean(b.get("title") or ""), _clean(b.get("text") or ""), _clean(b.get("meta") or "")
        self.keepWithNext = 1

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        self.h = (14.5 if self.text else 11) * mm
        return aw, self.h + 3 * mm

    def draw(self) -> None:
        c = self.canv
        th = theme()
        h, y, block = self.h, 3 * mm, 15 * mm
        c.setFillColor(colors.HexColor(brand.CARD_BAR))
        c.rect(0, y, self.aw, h, stroke=0, fill=1)
        c.setFillColor(th.accent)
        c.rect(0, y, 2.2 * mm, h, stroke=0, fill=1)
        c.rect(self.aw - block, y, block, h, stroke=0, fill=1)
        if self.number:
            size = 21.0
            c.setFillColor(th.on_accent)
            c.setFont(_face(self.number, "number"), size)
            c.drawCentredString(self.aw - block / 2, y + h / 2 - size * 0.34, self.number)
        meta = self.meta.upper()
        meta_w = pdfmetrics.stringWidth(meta, _face(meta, "bar"), 8.5) * 1.15 + 6 * mm if meta else 0
        x, room = 6 * mm, self.aw - block - 6 * mm - meta_w - 4 * mm
        title = self.title.upper()
        size = 13.0
        face = _face(title, "bar")
        while size > 8 and pdfmetrics.stringWidth(title, face, size) + 0.12 * size * len(title) > room:
            size -= 0.5
        top = y + h - (5.6 if self.text else h / mm / 2 + 1.6) * mm
        _spaced(c, title, x, top, size, brand.CARD_TITLE, space=0.12)
        if self.text:
            face = _text_faces(self.text)[0]
            line = self.text
            while line and pdfmetrics.stringWidth(line + "…", face, 8.5) > room:
                line = line[:-1]
            c.setFont(face, 8.5)
            c.setFillColor(colors.HexColor(brand.CARD_BODY))
            c.drawString(x, y + 3.2 * mm, line if line == self.text else line.rstrip() + "…")
        if meta:
            _spaced(c, meta, self.aw - block - 4 * mm, y + h / 2 - 2.9, 8.5, brand.CARD_EYEBROW, right=True)


class FormStrip(Flowable):
    """The last results as in the video's «Numeri» card: a bar on top (the colour for a win, grey for a draw, ink
    for a defeat), the letter and the score large, the opponent, venue and date."""

    def __init__(self, items: list[dict[str, Any]]):
        super().__init__()
        self.items = [i for i in items if isinstance(i, dict)][:8]

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        return aw, 21 * mm

    def draw(self) -> None:
        c = self.canv
        th = theme()
        n = max(1, len(self.items))
        gap = 2 * mm
        w = (self.aw - gap * (n - 1)) / n
        for k, it in enumerate(self.items):
            x = k * (w + gap)
            result = _clean(it.get("result", ""))[:1]
            c.setFillColor(th.accent if result == "V" else PAPER_INK if result == "P" else RULE)
            c.rect(x, 21 * mm - 1.2 * mm, w, 1.2 * mm, stroke=0, fill=1)
            c.setFillColor(PAPER_INK)
            c.setFont(_face(result or "-", "number"), 22)
            c.drawString(x, 11.5 * mm, result or "–")
            score = _clean(it.get("score", ""))
            c.setFont(_face(score, "number"), 15)
            c.drawString(x + (pdfmetrics.stringWidth(result or "–", _face(result or "-", "number"), 22) + 1.6 * mm), 11.5 * mm, score)
            opp = _clean(it.get("opponent", ""))
            face = _text_faces(opp)[1]
            size = 8.0
            while size > 6 and pdfmetrics.stringWidth(opp, face, size) > w:
                size -= 0.25
            c.setFont(face, size)
            c.drawString(x, 6.2 * mm, opp)
            sub = " · ".join(v for v in (_clean(it.get("venue", "")), _clean(it.get("date", ""))) if v)
            c.setFont(_text_faces(sub)[0], 8)
            c.setFillColor(PAPER_MUTED)
            c.drawString(x, 2.6 * mm, sub)


class KpiRow(Flowable):
    """A row of big figures between two rules (points, goals…), Barlow 800 with a spaced label under each."""

    def __init__(self, items: list[dict[str, Any]]):
        super().__init__()
        self.items = [i for i in items if isinstance(i, dict)][:6]

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        return aw, 20 * mm

    def draw(self) -> None:
        c = self.canv
        n = max(1, len(self.items))
        w = self.aw / n
        top, bottom = 19 * mm, 1 * mm
        c.setStrokeColor(RULE)
        c.setLineWidth(0.6)
        c.line(0, top, self.aw, top)
        c.line(0, bottom, self.aw, bottom)
        for k, it in enumerate(self.items):
            x = k * w
            if k:
                c.line(x, bottom, x, top)
            value = _clean(it.get("value", ""))
            face = _face(value, "number")
            size = 26.0
            while size > 12 and pdfmetrics.stringWidth(value, face, size) > w - 4 * mm:
                size -= 1
            c.setFillColor(PAPER_INK)
            c.setFont(face, size)
            c.drawCentredString(x + w / 2, 8.5 * mm, value)
            label = _clean(it.get("label", "")).upper()
            lw = pdfmetrics.stringWidth(label, _face(label, "bar"), 8) + 8 * 0.16 * max(0, len(label) - 1)
            _spaced(c, label, x + (w - lw) / 2, 3.4 * mm, 8, brand.PAPER_MUTED, space=0.16)


class Compare(Flowable):
    """Team against opponents, row by row: the two figures at the ends, the label above a bar split in proportion
    (the team in its colour, the opponents in graphite), as the video's «Numeri» card."""

    ROW = 9.6 * mm

    def __init__(self, block: dict[str, Any]):
        super().__init__()
        self.rows = [r for r in block.get("rows") or [] if isinstance(r, dict)]
        self.team = _clean(block.get("team", ""))
        self.opponents = _clean(block.get("opponents", ""))

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        return aw, 6 * mm + self.ROW * len(self.rows)

    def draw(self) -> None:
        c = self.canv
        th = theme()
        h = 6 * mm + self.ROW * len(self.rows)
        # Legend.
        y = h - 3.4 * mm
        x = 0.0
        for colour, text in ((th.accent, self.team), (colors.HexColor("#2B2D31"), self.opponents)):
            c.setFillColor(colour)
            c.rect(x, y - 0.4 * mm, 2.8 * mm, 2.8 * mm, stroke=0, fill=1)
            c.setFillColor(PAPER_MUTED)
            c.setFont(_text_faces(text)[1], 8.5)
            c.drawString(x + 4 * mm, y, text)
            x += 8 * mm + pdfmetrics.stringWidth(text, _text_faces(text)[1], 8.5)
        num_w = 12 * mm
        for k, r in enumerate(self.rows):
            base = h - 6 * mm - (k + 1) * self.ROW
            team, opp = _clean(r.get("team", "")), _clean(r.get("opponents", ""))
            try:
                a, b = max(0.0, float(r.get("a") or 0)), max(0.0, float(r.get("b") or 0))
            except (TypeError, ValueError):
                a = b = 0.0
            c.setFillColor(PAPER_INK)
            c.setFont(_face(team, "number"), 11)
            c.drawString(0, base + 1.2 * mm, team)
            c.drawRightString(self.aw, base + 1.2 * mm, opp)
            label = _clean(r.get("label", ""))
            c.setFont(_text_faces(label)[1], 8.5)
            c.setFillColor(PAPER_MUTED)
            c.drawCentredString(self.aw / 2, base + 5.6 * mm, label)
            x0, x1 = num_w, self.aw - num_w
            total = a + b
            gap = 0.6 * mm
            split = x0 + (x1 - x0 - gap) * (a / total if total else 0.5)
            c.setFillColor(th.accent)
            c.rect(x0, base + 1.2 * mm, max(0.0, split - x0), 3.0 * mm, stroke=0, fill=1)
            c.setFillColor(colors.HexColor("#2B2D31"))
            c.rect(split + gap, base + 1.2 * mm, max(0.0, x1 - split - gap), 3.0 * mm, stroke=0, fill=1)


class Bars(Flowable):
    """Grouped bars (goals scored and conceded by 15 minutes): the first series in the colour, the second in
    graphite, the figure over each bar, the labels under a base line."""

    def __init__(self, block: dict[str, Any]):
        super().__init__()
        self.labels = [_clean(x) for x in block.get("labels") or []]
        self.series = [sr for sr in block.get("series") or [] if isinstance(sr, dict)][:3]

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        return aw, 50 * mm

    def draw(self) -> None:
        c = self.canv
        th = theme()
        fills = [th.accent, colors.HexColor("#2B2D31"), RULE]
        # Legend.
        x = 0.0
        for k, sr in enumerate(self.series):
            text = _clean(sr.get("label", ""))
            c.setFillColor(fills[k])
            c.rect(x, 50 * mm - 3.8 * mm, 2.8 * mm, 2.8 * mm, stroke=0, fill=1)
            c.setFillColor(PAPER_MUTED)
            c.setFont(_text_faces(text)[1], 8.5)
            c.drawString(x + 4 * mm, 50 * mm - 3.4 * mm, text)
            x += 8 * mm + pdfmetrics.stringWidth(text, _text_faces(text)[1], 8.5)
        values = [[float(v or 0) for v in sr.get("values") or []] for sr in self.series]
        top = max([1.0] + [v for vs in values for v in vs])
        n = max(1, len(self.labels))
        base, height = 6 * mm, 50 * mm - 6 * mm - 12 * mm
        col = self.aw / n
        bw = (col - 2 * mm - 0.8 * mm * (len(values) - 1)) / max(1, len(values))
        c.setStrokeColor(PAPER_INK)
        c.setLineWidth(0.7)
        c.line(0, base, self.aw, base)
        for i, label in enumerate(self.labels):
            x0 = i * col + 1 * mm
            for k, vs in enumerate(values):
                v = vs[i] if i < len(vs) else 0
                bh = height * v / top
                x = x0 + k * (bw + 0.8 * mm)
                if v:
                    c.setFillColor(fills[k])
                    c.rect(x, base, bw, bh, stroke=0, fill=1)
                    text = f"{v:g}"
                    c.setFillColor(PAPER_INK)
                    c.setFont(_face(text, "number"), 9)
                    c.drawCentredString(x + bw / 2, base + bh + 1.2 * mm, text)
            lw = pdfmetrics.stringWidth(label, _face(label, "bar"), 8) + 8 * 0.08 * max(0, len(label) - 1)
            _spaced(c, label, i * col + (col - lw) / 2, base - 4.2 * mm, 8, brand.PAPER_MUTED, space=0.08)


class Cover(Flowable):
    """The first page, as the video's title card: the team's dark all over, the eyebrow with a line in the team's
    colour, the team's name large in Barlow, «Team report» in the colour, the crest, the next match, the sections as
    «Regia» strips with their sources, the Trama pitch at the foot and a bar in the colour under it."""

    def __init__(self, block: dict[str, Any], what: str):
        super().__init__()
        self.b = block
        self.logo = _reader(block.get("logo"), f"{what} (stemma)")

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        return aw, ah - 1

    def draw(self) -> None:
        c = self.canv
        b = self.b
        th = theme()
        w, h = PAGE_W, PAGE_H
        left = 18 * mm
        c.saveState()
        c.setFillColor(th.background)
        c.rect(0, 0, w, h, stroke=0, fill=1)
        # Eyebrow: a line in the colour, competition and season; the programme at the right.
        eyebrow = " · ".join(x for x in (_clean(b.get("competition", "")), _clean(b.get("season", ""))) if x).upper()
        c.setFillColor(th.accent)
        c.rect(left, h - 21.2 * mm, 10 * mm, 1.2 * mm, stroke=0, fill=1)
        _spaced(c, eyebrow or "TEAM REPORT", left + 14 * mm, h - 22 * mm, 11, brand.CARD_EYEBROW)
        _spaced(c, "TRAMA MATCH", w - left, h - 22 * mm, 9, brand.CARD_FAINT, right=True)
        # The team, large; the crest at its right when there is one.
        crest_w = 52 * mm if self.logo else 0
        name = _clean(b.get("team", "")).upper() or "TEAM REPORT"
        _fit_string(c, name, left - 1 * mm, h - 95 * mm, "number", 110, w - 2 * left - crest_w - (8 * mm if crest_w else 0), brand.CARD_TITLE)
        if self.logo:
            reader, iw, ih = self.logo
            box = crest_w
            lw, lh = (box, box * ih / iw) if iw >= ih else (box * iw / ih, box)
            c.drawImage(reader, w - left - box + (box - lw) / 2, h - 105 * mm + (box - lh) / 2, lw, lh, mask="auto")
        title = _clean(b.get("title") or "Team report").upper()
        kind = " · ".join(x for x in (title, _clean(b.get("matchday", "")).upper()) if x)
        _fit_string(c, kind, left, h - 112 * mm, "bar", 30, w - 2 * left, _hex(th.accent))
        # The next match in three columns under a thin rule.
        y = h - 128 * mm
        c.setStrokeColor(colors.Color(1, 1, 1, alpha=0.16))
        c.setLineWidth(0.6)
        c.line(left, y, w - left, y)
        cols = [("PROSSIMA PARTITA", _clean(b.get("next", "")) or name), ("QUANDO", _clean(b.get("when", ""))),
                ("DOVE", _clean(b.get("stadium", "")))]
        if b.get("coach"):
            cols.append(("ALLENATORE", _clean(b["coach"])))
        cols = [col for col in cols if col[1]]
        colw = (w - 2 * left) / max(1, len(cols))
        for k, (label, value) in enumerate(cols):
            x = left + k * colw
            _spaced(c, label, x, y - 7 * mm, 7.5, brand.CARD_FAINT)
            _fit_string(c, value.upper(), x, y - 14 * mm, "bar", 14, colw - 4 * mm, brand.CARD_TITLE)
        # Sections as «Regia» strips: the number on the colour, the name on the bar, the source at the right.
        sections = b.get("sections") or []
        strip_h, gap = 9 * mm, 2.2 * mm
        # Under the next match, never into the pitch at the foot.
        y = max(PITCH_STRIP + 10 * mm + (strip_h + gap) * (len(sections) - 1), h - 162 * mm)
        for s in sections:
            number, label = _numbered(_clean(s.get("label", "")))
            x0, block = left, 12 * mm
            c.setFillColor(th.accent)
            c.rect(x0, y, block, strip_h, stroke=0, fill=1)
            c.setFillColor(colors.HexColor(brand.CARD_BAR))
            c.rect(x0 + block, y, w - 2 * left - block, strip_h, stroke=0, fill=1)
            if number:
                c.setFillColor(th.on_accent)
                c.setFont(_face(number, "number"), 15)
                c.drawCentredString(x0 + block / 2, y + strip_h / 2 - 5, number)
            _spaced(c, label.upper(), x0 + block + 4 * mm, y + strip_h / 2 - 4, 11.5, brand.CARD_TITLE)
            source = _clean(s.get("source", "")).upper()
            if source:
                _spaced(c, source, w - left - 4 * mm, y + strip_h / 2 - 2.8, 8, brand.CARD_FAINT, right=True)
            y -= strip_h + gap
        _cover_pitch(c, w)
        c.setFillColor(th.accent)
        c.rect(0, 0, w, 1.6 * mm, stroke=0, fill=1)
        c.restoreState()


def _hex(c: colors.Color) -> str:
    return "#%02X%02X%02X" % (round(c.red * 255), round(c.green * 255), round(c.blue * 255))


PITCH_STRIP = 40 * mm


def _cover_pitch(c: Any, w: float) -> None:
    """The bottom of the cover: the Trama pitch from above, its far half cut by the edge of the page."""
    c.setFillColor(colors.HexColor(brand.PITCH_GRASS))
    c.rect(0, 0, w, PITCH_STRIP, stroke=0, fill=1)
    k = 3.0  # points per metre
    pl, pw = 105 * k, 68 * k
    x0, top = (w - pl) / 2, PITCH_STRIP - 5 * mm
    p = c.beginPath()
    p.rect(0, 0, w, PITCH_STRIP)
    c.clipPath(p, stroke=0, fill=0)
    c.setStrokeColor(colors.HexColor(brand.PITCH_LINE))
    c.setFillColor(colors.HexColor(brand.PITCH_LINE))
    c.setLineWidth(1.4 * brand.PITCH_LINE_WEIGHT)

    def Y(m: float) -> float:
        return top - m * k

    c.rect(x0, Y(68), pl, pw, stroke=1, fill=0)
    c.line(x0 + pl / 2, Y(0), x0 + pl / 2, Y(68))
    c.circle(x0 + pl / 2, Y(34), 9.15 * k, stroke=1, fill=0)
    for end, sign in ((0.0, 1), (105.0, -1)):
        for depth, width in ((16.5, 40.32), (5.5, 18.32)):
            xa = x0 + min(end, end + sign * depth) * k
            c.rect(xa, Y((68 + width) / 2), depth * k, width * k, stroke=1, fill=0)
        c.circle(x0 + (end + sign * 11) * k, Y(34), 1.2, stroke=0, fill=1)


def _spaced(c: Any, text: str, x: float, y: float, size: float, colour: str, right: bool = False, space: float = 0.14) -> None:
    """A «Regia» bar text: Barlow Condensed in capitals, spaced out (PDF character spacing, not ctx.letterSpacing)."""
    if not text:
        return
    face = _face(text, "bar")
    space = size * space
    width = pdfmetrics.stringWidth(text, face, size) + space * (len(text) - 1)
    t = c.beginText()
    t.setTextOrigin(x - width if right else x, y)
    t.setFont(face, size)
    t.setCharSpace(space)
    t.setFillColor(colors.HexColor(colour))
    t.textOut(text)
    # The spacing would stay on for the canvas's next strings.
    t.setCharSpace(0)
    c.drawText(t)


def _fit_string(c: Any, text: str, x: float, y: float, kind: str, size: float, room: float, colour: str,
                centre: bool = False) -> None:
    """A title in Archivo (or the bold body font for letters it lacks), made smaller until it fits `room`."""
    face = _face(text, kind)
    while size > 10 and pdfmetrics.stringWidth(text, face, size) > room:
        size -= 1
    c.setFont(face, size)
    c.setFillColor(colors.HexColor(colour))
    (c.drawCentredString if centre else c.drawString)(x, y, text)


def _numbered(label: str) -> tuple[str, str]:
    """"1 - ROSA E STATISTICHE" → ("1", "ROSA E STATISTICHE"); a label with no number keeps it all."""
    m = re.match(r"\s*(\d+)\s*[-–.]\s*(.+)", label)
    return (m.group(1), m.group(2)) if m else ("", label)


def box_h(sections: int) -> float:
    """Side of the crest on the cover: smaller with many sections, so that the match and the stadium stay above their strips."""
    strips_top = PITCH_STRIP + 16 * mm + 10.5 * mm * max(0, sections - 1)
    room = PAGE_H - (92 + 14) * mm - strips_top - (42 + 5) * mm   # 42 mm: name, coach, match and stadium; 5 mm of air
    return max(20 * mm, min(62 * mm, room))


def _mix(a: colors.Color, b: colors.Color, t: float) -> colors.Color:
    return colors.Color(a.red + (b.red - a.red) * t, a.green + (b.green - a.green) * t, a.blue + (b.blue - a.blue) * t)


def _dark(c: colors.Color) -> bool:
    return 0.2126 * c.red + 0.7152 * c.green + 0.0722 * c.blue < 0.55


# -- where the blocks end up ---------------------------------------------------

def _mark(flow: Any, ref: str, marks: list[dict[str, Any]]) -> None:
    """Notes in `marks` where `flow` is drawn (page, rectangle as fractions of the page from its top-left corner).

    Works inside table cells too (columns, boxes), and follows the pieces of a flowable split across pages.
    """
    size = [0.0, 0.0]
    wrap, draw_on, split = flow.wrap, flow.drawOn, flow.split

    def wrapped(aw: float, ah: float) -> tuple[float, float]:
        w, h = wrap(aw, ah)
        size[0], size[1] = w, h
        return w, h

    def drawn(canvas: Any, x: float, y: float, *args: Any, **kwargs: Any) -> None:
        draw_on(canvas, x, y, *args, **kwargs)
        ax, ay = canvas.absolutePosition(x, y)
        w, h = min(size[0], PAGE_W), min(size[1], PAGE_H)
        if w > 0 and h > 0:
            marks.append({"ref": ref, "page": canvas.getPageNumber(), "x": round(ax / PAGE_W, 4),
                          "y": round((PAGE_H - ay - h) / PAGE_H, 4), "w": round(w / PAGE_W, 4), "h": round(h / PAGE_H, 4)})

    def pieces(aw: float, ah: float) -> list[Any]:
        parts = split(aw, ah)
        for part in parts:
            if part is not flow:
                _mark(part, ref, marks)
        return parts

    flow.wrap, flow.drawOn, flow.split = wrapped, drawn, pieces


# -- blocks -> flowables -------------------------------------------------------

def _boxed(inner: list[Any], width: float, border: bool = True) -> Table:
    """A framed part: R1 draws it as a comment, a bar in the report's colour at its left on a quiet background."""
    t = Table([[inner]], colWidths=[width])
    t.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 8 if border else 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                           ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                           *([("BACKGROUND", (0, 0), (-1, -1), NOTE_BG), ("LINEBEFORE", (0, 0), (0, -1), 3.4, theme().accent)]
                             if border else [])]))
    return t


def _noted(para: Paragraph, width: float, quiet: bool = False) -> Table:
    """A comment: the bar in the report's colour, the quiet background (grey bar for a placeholder of the preview)."""
    t = Table([[para]], colWidths=[width])
    t.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("LEFTPADDING", (0, 0), (-1, -1), 9),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 6), ("TOPPADDING", (0, 0), (-1, -1), 4),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 5), ("BACKGROUND", (0, 0), (-1, -1), NOTE_BG),
                           ("LINEBEFORE", (0, 0), (0, -1), 3.4, RULE if quiet else theme().accent)]))
    return t


def flowables(blocks: list[dict[str, Any]], avail: float = FRAME_W, prefix: str = "Blocco",
              marks: list[dict[str, Any]] | None = None) -> list[Any]:
    out: list[Any] = []
    for n, b in enumerate(blocks, 1):
        what = f"{prefix} {n}"
        if not isinstance(b, dict):
            raise PdfInputError(f"{what} non valido")
        start = len(out)
        _block(b, out, avail, what, marks)
        ref = b.get("ref")
        if marks is not None and isinstance(ref, str) and ref:
            for flow in out[start:]:
                if not isinstance(flow, (Spacer, PageBreak, NextPageTemplate)):
                    _mark(flow, ref[:80], marks)
    return out


def _block(b: dict[str, Any], out: list[Any], avail: float, what: str, marks: list[dict[str, Any]] | None) -> None:
    """The flowables of one block, added to `out`."""
    kind = b.get("type")
    if kind == "header":
        return
    if kind == "cover":
        out += [NextPageTemplate("page"), Cover(b, what), PageBreak()]
    elif kind == "title":
        text = [_p(b.get("text", ""), "title")] + ([_p(b["subtitle"], "subtitle")] if b.get("subtitle") else [])
        logo = b.get("logo")
        if isinstance(logo, str) and "," in logo:
            data, iw, ih = _decode(logo, f"{what} (logo)")
            size = 17 * mm
            lw, lh = (size, size * ih / iw) if iw >= ih else (size * iw / ih, size)
            row = Table([[Image(io.BytesIO(data), width=lw, height=lh), text]], colWidths=[size + 4 * mm, avail - size - 4 * mm])
            row.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                                     ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
            out.append(row)
        else:
            out.extend(text)
    elif kind == "section":
        if b.get("text"):
            out.append(SectionTitle(b["text"], None, str(b.get("number") or ""), str(b.get("source") or "")))
    elif kind == "band":
        if b.get("text"):
            out.append(Band(b["text"], None, avail))
    elif kind == "subheading":
        if b.get("text"):
            out.append(SubHeading(b["text"]))
    elif kind == "clipbar":
        if b.get("title") or b.get("number"):
            out.append(ClipBar(b))
    elif kind == "form":
        if b.get("items"):
            out += [FormStrip(b["items"]), Spacer(1, 3)]
    elif kind == "kpis":
        if b.get("items"):
            out += [Spacer(1, 3), KpiRow(b["items"]), Spacer(1, 4)]
    elif kind == "compare":
        if b.get("rows"):
            out += [Compare(b), Spacer(1, 3)]
    elif kind == "bars":
        if b.get("labels") and b.get("series"):
            out += [Bars(b), Spacer(1, 3)]
    elif kind == "comment":
        if b.get("text"):
            out.append(_noted(_p(b["text"], "placeholder" if b.get("placeholder") else "comment"), avail, quiet=bool(b.get("placeholder"))))
            out.append(Spacer(1, 6))
    elif kind in ("heading", "paragraph", "note"):
        if b.get("text") and kind == "paragraph" and b.get("bold"):
            out.append(_p("<b>" + escape(_clean(b["text"])).replace("\n", "<br/>") + "</b>", kind, markup=True))
        elif b.get("text"):
            out.append(_p(b["text"], "placeholder" if kind == "comment" and b.get("placeholder") else kind))
    elif kind == "fields":
        for item in b.get("items") or []:
            if isinstance(item, dict) and item.get("label"):
                label = _clean(item["label"]).upper()
                text = escape(_clean(item.get("text") or "")).replace("\n", "<br/>")
                # R1: the label as the video's, Barlow capitals in the quiet ink, the value in the text font.
                face = _face(label, "bar")
                out.append(_p(f'<font name="{face}" color="{brand.PAPER_MUTED}" size="8">{escape(label)}</font>&nbsp;&nbsp;{text}', "field", markup=True))
    elif kind == "bullets":
        items = [ListItem(_p(i, "paragraph"), leftIndent=10) for i in b.get("items") or [] if i]
        if items:
            out.append(ListFlowable(items, bulletType="bullet", start="•", leftIndent=10, bulletFontSize=8,
                                    bulletFontName=fonts()[0]))
    elif kind == "table":
        out.append(_table(b, avail, what))
        out.append(Spacer(1, 5))
    elif kind == "image":
        try:
            width = float(b.get("width", 1.0))
        except (TypeError, ValueError):
            width = 1.0
        pic = _image(b.get("src", ""), width, b.get("caption"), avail, what, _max_h(b))
        for x in pic:
            x.hAlign = "CENTER"
        # Plain flowables, not a KeepTogether: one could not be measured inside a table cell (columns, box)
        # and would not be taken along by the title before it. The picture stays with its caption.
        for x in pic[:-1]:
            x.keepWithNext = 1
        out.extend(pic)
        out.append(Spacer(1, 4))
    elif kind == "images":
        items = [i for i in b.get("items") or [] if isinstance(i, dict)]
        if items:
            try:
                whole = max(0.2, min(1.0, float(b.get("width") or 1.0)))
            except (TypeError, ValueError):
                whole = 1.0
            frac = whole / len(items)
            cells = [_image(i.get("src", ""), 0.97, i.get("caption"), avail * frac - 4, f"{what}, immagine {k + 1}",
                            _max_h(b))
                     for k, i in enumerate(items)]
            row = Table([cells], colWidths=[avail * frac] * len(items), hAlign="CENTER")
            row.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                                     ("ALIGN", (0, 0), (-1, -1), "CENTER"), ("LEFTPADDING", (0, 0), (-1, -1), 2)]))
            out.append(row)
            out.append(Spacer(1, 4))
    elif kind == "columns":
        parts = [p if isinstance(p, list) else [] for p in b.get("items") or []]
        if parts:
            widths = b.get("widths")
            try:
                fr = [float(x) for x in widths] if widths and len(widths) == len(parts) else [1 / len(parts)] * len(parts)
            except (TypeError, ValueError):
                fr = [1 / len(parts)] * len(parts)
            pad = 3
            col_w = [avail * f for f in fr]
            cells = [flowables(p, max(20.0, w - 2 * pad), f"{what}, colonna {k + 1}, blocco", marks) or [Spacer(1, 1)]
                     for k, (p, w) in enumerate(zip(parts, col_w))]
            row = Table([cells], colWidths=col_w)
            style = [("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("VALIGN", (0, 0), (-1, -1), b.get("valign", "TOP").upper()),
                     ("LEFTPADDING", (0, 0), (-1, -1), pad), ("RIGHTPADDING", (0, 0), (-1, -1), pad),
                     ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]
            if b.get("border"):
                # R1: thin paper rules, no black frame.
                style += [("LINEABOVE", (0, 0), (-1, 0), 1.1, PAPER_INK), ("LINEBELOW", (0, 0), (-1, -1), 0.5, RULE),
                          ("LINEAFTER", (0, 0), (-2, -1), 0.5, RULE)]
            for k, bg in enumerate(b.get("backgrounds") or []):
                if bg and k < len(parts):
                    style.append(("BACKGROUND", (k, 0), (k, 0), NOTE_BG))
            row.setStyle(TableStyle(style))
            out.append(row)
            out.append(Spacer(1, 3))
    elif kind == "box":
        border = b.get("border", True) is not False
        inner = flowables([i for i in b.get("items") or [] if isinstance(i, dict)], avail - (12 if border else 0), f"{what}, blocco", marks)
        if inner:
            if b.get("keep"):
                # Never split across two pages (a key moment, F10b): it moves whole to the next page.
                out.append(KeepTogether([_boxed(inner, avail)] if border else inner))
            elif border:
                out.append(_boxed(inner, avail))
            else:
                out.extend(inner)
            out.append(Spacer(1, 4))
    elif kind == "spacer":
        try:
            out.append(Spacer(1, max(0.0, min(200.0, float(b.get("height") or 0))) * mm))
        except (TypeError, ValueError):
            pass
    elif kind == "pagebreak":
        room = b.get("room")
        if isinstance(room, (int, float)) and 0 < room < 280:
            # A short section that may follow on the same page: a new one only if it would not fit.
            out += [CondPageBreak(float(room) * mm), Spacer(1, 6 * mm)]
        else:
            out.append(PageBreak())


# -- page header --------------------------------------------------------------

def _header_drawer(header: dict[str, Any] | None):
    """The top of every page but the cover, as the video's banner: a block in the report's colour with the crest (or
    the team's initials), a dark bar with the team and the report's line, the next match at its right, a block in the
    colour with the page number; a thin bar in the colour under it."""
    if not header:
        return None
    team = _clean(header.get("team") or header.get("home") or "")
    logo = _reader(header.get("logo") if header.get("team") else header.get("home_logo"), "Intestazione (stemma)")
    lines = [_clean(x) for x in (header.get("lines") or []) if x]
    subtitle = _clean(header.get("subtitle") or (lines[0] if lines else ""))
    nxt = _clean(header.get("next") or (f"{header.get('home', '')} – {header.get('away', '')}" if header.get("away") else ""))
    initials = "".join(w[0] for w in team.split()[:3]).upper() if len(team.split()) > 1 else team[:3].upper()

    def draw(c, doc) -> None:  # noqa: ANN001 - reportlab callback
        th = theme()
        c.saveState()
        y0 = PAGE_H - HEADER_H
        block = HEADER_H
        c.setFillColor(th.background)
        c.rect(0, y0, PAGE_W, HEADER_H, stroke=0, fill=1)
        c.setFillColor(th.accent)
        c.rect(0, y0, block, HEADER_H, stroke=0, fill=1)
        c.rect(PAGE_W - block, y0, block, HEADER_H, stroke=0, fill=1)
        c.rect(0, y0 - 1.2 * mm, PAGE_W, 1.2 * mm, stroke=0, fill=1)
        if logo:
            reader, iw, ih = logo
            size = block - 4 * mm
            lw, lh = (size, size * ih / iw) if iw >= ih else (size * iw / ih, size)
            c.drawImage(reader, (block - lw) / 2, y0 + (HEADER_H - lh) / 2, lw, lh, mask="auto")
        elif initials:
            c.setFillColor(th.on_accent)
            face = _face(initials, "number")
            s = 15.0
            while s > 7 and pdfmetrics.stringWidth(initials, face, s) > block - 3 * mm:
                s -= 0.5
            c.setFont(face, s)
            c.drawCentredString(block / 2, y0 + HEADER_H / 2 - s * 0.34, initials)
        c.setFillColor(th.on_accent)
        number = str(doc.page)
        c.setFont(_face(number, "number"), 20)
        c.drawCentredString(PAGE_W - block / 2, y0 + HEADER_H / 2 - 7, number.zfill(2))
        # The next match at the right of the bar, then the team and the report's line in what is left.
        right = PAGE_W - block - 6 * mm
        room_next = 0.0
        if nxt:
            label = "PROSSIMA PARTITA"
            value = nxt.upper()
            face = _face(value, "bar")
            s = 11.0
            while s > 7 and pdfmetrics.stringWidth(value, face, s) * 1.05 > 75 * mm:
                s -= 0.5
            room_next = max(pdfmetrics.stringWidth(value, face, s) * 1.05, 35 * mm) + 8 * mm
            _spaced(c, label, right, y0 + HEADER_H / 2 + 2.2 * mm, 7, brand.CARD_EYEBROW, right=True, space=0.18)
            _spaced(c, value, right, y0 + HEADER_H / 2 - 3.6 * mm, s, brand.CARD_TITLE, right=True, space=0.05)
        x = block + 6 * mm
        room = right - room_next - x
        title = f"{team.upper()} · TEAM REPORT" if team else "TEAM REPORT"
        face = _face(title, "bar")
        s = 14.0
        while s > 8 and pdfmetrics.stringWidth(title, face, s) * 1.07 > room:
            s -= 0.5
        _spaced(c, title, x, y0 + HEADER_H / 2 + (0.4 * mm if subtitle else -s * 0.34), s, brand.CARD_TITLE, space=0.06)
        if subtitle:
            reg = _text_faces(subtitle)[0]
            t = 7.5
            while t > 6 and pdfmetrics.stringWidth(subtitle, reg, t) > room:
                t -= 0.25
            c.setFont(reg, t)
            c.setFillColor(colors.HexColor(brand.CARD_BODY))
            c.drawString(x, y0 + HEADER_H / 2 - 5 * mm, subtitle)
        c.restoreState()

    return draw


@dataclass(frozen=True)
class PdfResult:
    path: Path
    pages: int
    max_pages: int | None = None
    # Where the blocks with a "ref" were drawn: {"ref", "page" (from 1), "x", "y", "w", "h"} (fractions of the page).
    marks: list[dict[str, Any]] = field(default_factory=list)

    @property
    def fits(self) -> bool:
        return not self.max_pages or self.pages <= self.max_pages

    @property
    def warning(self) -> str | None:
        """Only when the caller set a page limit (the team report has none): nothing is shrunk any more."""
        if self.fits:
            return None
        return f"Il report occupa {self.pages} pagine (indicate al massimo {self.max_pages})."


def build_pdf(blocks: list[dict[str, Any]], path: Path, title: str, footer: str, max_pages: int | None = None) -> PdfResult:
    """Writes the PDF atomically (no half-written file if something fails) and says how many pages it has.

    Thread-safe: nothing shared is changed. Bad blocks raise PdfInputError, layouts ReportLab cannot make
    PdfLayoutError (both ValueError, messages in Italian). `max_pages` only gives a warning.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.stem}.{uuid.uuid4().hex}.tmp.pdf")
    footer_text = _clean(footer)
    header = next((b for b in blocks if isinstance(b, dict) and b.get("type") == "header"), None)
    token = _THEME.set(_theme_from(header))
    try:
        return _build(blocks, path, tmp, title, footer_text, header, max_pages)
    finally:
        _THEME.reset(token)


def _build(blocks: list[dict[str, Any]], path: Path, tmp: Path, title: str, footer_text: str,
           header: dict[str, Any] | None, max_pages: int | None) -> PdfResult:
    regular, _ = fonts()
    head = _header_drawer(header)
    sources = _clean((header or {}).get("sources") or "")
    has_cover = any(isinstance(b, dict) and b.get("type") == "cover" for b in blocks)
    marks: list[dict[str, Any]] = []

    def page(c, doc) -> None:  # noqa: ANN001 - reportlab callback
        if head:
            head(c, doc)
        else:
            c.saveState()
            c.setStrokeColor(theme().accent)
            c.setLineWidth(1.2)
            c.line(MARGIN, PAGE_H - 12 * mm, PAGE_W - MARGIN, PAGE_H - 12 * mm)
            c.setFont(regular, 7)
            c.setFillColor(MUTED)
            c.drawRightString(PAGE_W - MARGIN, 6 * mm, str(doc.page))
            c.restoreState()
        text = " · ".join(x for x in (f"Fonti: {sources}" if sources else "", footer_text) if x)
        if text:
            c.saveState()
            c.setStrokeColor(RULE)
            c.setLineWidth(0.5)
            c.line(MARGIN, 9 * mm, PAGE_W - MARGIN, 9 * mm)
            face = _text_faces(text)[0]
            size = 7.5
            while size > 6 and pdfmetrics.stringWidth(text, face, size) > FRAME_W - 30 * mm:
                size -= 0.2
            c.setFont(face, size)
            c.setFillColor(PAPER_MUTED)
            c.drawString(MARGIN, 5.5 * mm, text)
            _spaced(c, "TRAMA MATCH", PAGE_W - MARGIN, 5.5 * mm, 7, brand.PAPER_MUTED, right=True)
            c.restoreState()

    top = TOP if head else 18 * mm
    try:
        doc = BaseDocTemplate(str(tmp), pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=top,
                              bottomMargin=BOTTOM, title=_clean(title), author="Trama Match", initialFontName=regular)
        frame = Frame(MARGIN, BOTTOM, FRAME_W, PAGE_H - top - BOTTOM, id="body", leftPadding=0, rightPadding=0,
                      topPadding=0, bottomPadding=0)
        cover = Frame(0, 0, PAGE_W, PAGE_H, id="cover", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        templates = [PageTemplate("page", frames=[frame], onPage=page)]
        if has_cover:
            templates.insert(0, PageTemplate("cover", frames=[cover]))
        doc.addPageTemplates(templates)
        try:
            doc.build(flowables(blocks, marks=marks))
        except LayoutError as exc:
            raise PdfLayoutError("Il report non si impagina: un blocco (tabella o testo) è più alto di una pagina") from exc
        pages = doc.page
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return PdfResult(path=path, pages=pages, max_pages=max_pages, marks=marks)


def build(blocks: list[dict[str, Any]], path: Path, title: str, footer: str, max_pages: int | None = None) -> Path:
    """As build_pdf(), returning only the path."""
    return build_pdf(blocks, path, title, footer, max_pages).path


def page_count(path: Path) -> int:
    """Pages of a PDF written by build() (for tests and checks)."""
    return len(re.findall(rb"/Type\s*/Page[^s]", path.read_bytes()))


# -- pages as pictures (preview) -----------------------------------------------
# PDFium is not thread-safe: one page at a time.
_raster_lock = threading.Lock()


class PdfPreviewUnavailable(PdfError):
    """pypdfium2 is not installed: the interface falls back to its own preview."""


def can_render() -> bool:
    try:
        import pypdfium2  # noqa: F401
    except Exception:  # noqa: BLE001 - missing or broken library: no pictures, the rest works
        return False
    return True


def render_page(path: Path, page: int, width: int = 1240) -> bytes:
    """Page `page` (from 1) of a PDF as a PNG `width` pixels wide. KeyError if the page is not there."""
    try:
        import pypdfium2 as pdfium
    except Exception as exc:  # noqa: BLE001
        raise PdfPreviewUnavailable("Anteprima a pagine non disponibile: manca la libreria pypdfium2") from exc
    width = max(200, min(2400, int(width)))
    data = path.read_bytes()   # read whole: the file may be replaced by the next build while we draw
    with _raster_lock:
        pdf = pdfium.PdfDocument(data)
        try:
            if not 1 <= page <= len(pdf):
                raise KeyError(page)
            sheet = pdf[page - 1]
            bitmap = sheet.render(scale=width / sheet.get_width())
            image = bitmap.to_pil()
            out = io.BytesIO()
            image.save(out, format="PNG", compress_level=3)
            sheet.close()
            return out.getvalue()
        finally:
            pdf.close()
