"""PDF of the team report, built offline from blocks composed by the interface.

The same blocks drive the preview in the app, so what the analyst reads there is
what ends up in the PDF. The layout follows the analyst's own model: a cover, a
header with the two teams of the next match on every other page (two solid bands in their colours), numbered
section titles, blue bars per phase, tables with a blue header row.

Block types:
  {"type": "header", "home", "away", "home_logo"?, "away_logo"?, "home_color"?, "away_color"?, "lines": [str, …]}
      (not drawn where it stands: the band at the top of every page but the cover)
  {"type": "cover", "title", "matchday", "season", "competition", "logo"?, "team", "color", "coach", "when",
      "stadium", "sections": [{"label", "color"}]}  (a whole page)
  {"type": "section", "text", "color"?} · {"type": "band", "text", "color"?} · {"type": "subheading", "text"}
  {"type": "title", "text", "subtitle"?, "logo"?} · {"type": "heading" | "paragraph" | "note" | "comment", "text"}
  {"type": "bullets", "items"} · {"type": "fields", "items": [{"label", "text"}]}
  {"type": "table", "columns", "rows", "widths"?, "style"? ("model" | "plain" | "grid"), "numbered"?, "align"?,
      "size"?, "shade"? (cell colours, null = none), "bold"? (columns in bold)}
  {"type": "image", "src" (data URL), "caption"?, "width"? (0-1), "max_height"? (mm)}
  {"type": "images", "items": [image, …], "width"? (0-1, of the row), "max_height"? (mm)}
Titles (section, band, subheading, heading) never stay alone at the foot of a page: they move with what follows.
  {"type": "columns", "widths": [fractions], "items": [[block, …], …], "border"?} · {"type": "box", "items": [block, …]}
  {"type": "spacer", "height" (mm)} · {"type": "pagebreak"}
Any block, nested ones too, may carry "ref" (a name chosen by the interface): build_pdf() then says where it was
drawn (`PdfResult.marks`: page and rectangle), so the preview can lead from a place on the page to its field.
`render_page()` gives a page of the written PDF as a picture (pypdfium2), for the preview in real pages.
"""

from __future__ import annotations

import base64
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
    ListFlowable,
    ListItem,
    NextPageTemplate,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)
from reportlab.platypus.doctemplate import LayoutError

INK = colors.HexColor("#16191d")
MUTED = colors.HexColor("#5f6873")
LINE = colors.HexColor("#c9d3dc")
# The model's palette: blue header rows and bars, dark-blue numbered cells.
BLUE = colors.HexColor("#1d9bd7")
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
# and is bundled with the engine (matchmind/fonts, licence next to the files).
FONTS_DIR = Path(__file__).with_name("fonts")
FONT, FONT_BOLD = "MatchMindSans", "MatchMindSans-Bold"
_font_lock = threading.Lock()
_fonts: tuple[str, str] | None = None


def fonts() -> tuple[str, str]:
    """(regular, bold) font names, registered once. Helvetica only if the bundled font is missing."""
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
        return _fonts


# DejaVu Sans runs about 12% wider than Helvetica: its letters are set a little smaller.
DEJAVU_FIT = 0.9

# Characters some fonts lack, with a plain stand-in.
_PLAIN = {"≥": ">=", "≤": "<=", "→": "›", "←": "‹", "⇄": "<->"}


def _clean(text: Any) -> str:
    regular, _ = fonts()
    out = str(text)
    if regular == "Helvetica":
        for a, b in _PLAIN.items():
            out = out.replace(a, b)
        return out
    face = pdfmetrics.getFont(regular).face
    return "".join(ch if ch in "\n\t" or ord(ch) in face.charToGlyph else _PLAIN.get(ch, "?") for ch in out)


def _make_styles() -> dict[str, ParagraphStyle]:
    regular, bold = fonts()
    fit = DEJAVU_FIT if regular == FONT else 1.0

    def f(v: float) -> float:
        return round(v * fit, 2)

    base = ParagraphStyle("base", fontName=regular, fontSize=f(9.5), leading=13.5, textColor=INK, alignment=TA_LEFT)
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
        "comment": ParagraphStyle("comment", parent=base, fontSize=f(10), leading=13.5, spaceBefore=3, spaceAfter=8),
        # Notes and captions never under 7 pt.
        "note": ParagraphStyle("note", parent=base, fontSize=max(7.0, f(8)), leading=10, textColor=MUTED, spaceAfter=4),
        "cell": ParagraphStyle("cell", parent=base, fontSize=f(8.5), leading=10.5),
        "cellhead": ParagraphStyle("cellhead", parent=base, fontName=bold, fontSize=f(8.5), leading=10.5),
        "caption": ParagraphStyle("caption", parent=base, fontSize=max(7.0, f(8.5)), leading=10, textColor=MUTED, spaceBefore=2,
                                  alignment=TA_CENTER),
        "field": ParagraphStyle("field", parent=base, fontSize=f(9.5), leading=13),
    }


STYLES = _make_styles()
PAGE_W, PAGE_H = A4
MARGIN = 12 * mm
HEADER_H = 25 * mm
TOP = HEADER_H + 6 * mm
BOTTOM = 12 * mm
FRAME_W = PAGE_W - 2 * MARGIN
FRAME_H = PAGE_H - TOP - BOTTOM
# Tallest image: the frame less its padding and room for a caption.
MAX_IMAGE_H = FRAME_H - 12 - 30


def _p(text: Any, style: str | ParagraphStyle, markup: bool = False) -> Paragraph:
    st = STYLES[style] if isinstance(style, str) else style
    body = _clean(text) if markup else escape(_clean(text))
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
        st = ParagraphStyle("x", parent=cell, fontName=fonts()[1] if head or col in bold_cols else cell.fontName,
                            alignment={"left": TA_LEFT, "center": TA_CENTER, "right": 2}.get(a, TA_LEFT),
                            textColor=colour or (BLUE_TEXT if head and style_name == "model" else INK))
        if col in bold_cols and not head and "\n" in str(text):
            # Bold first line only (the player's name; his role under it in plain text).
            first, rest = str(text).split("\n", 1)
            plain = ParagraphStyle("y", parent=st, fontName=fonts()[0])
            body = f'<font name="{fonts()[1]}">{escape(_clean(first))}</font><br/>{escape(_clean(rest)).replace(chr(10), "<br/>")}'
            return Paragraph(body, plain)
        return _p(text, st)

    numbered = bool(block.get("numbered")) and style_name == "model"
    data = [[para(c, k, True) for k, c in enumerate(columns)]] if columns else []
    for row in rows:
        data.append([para(c, k, False, colors.white if numbered and k == 0 else None) for k, c in enumerate(row)])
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
    if style_name == "model":
        style += [("GRID", (0, 0), (-1, -1), 0.4, LINE)]
        if columns:
            style += [("LINEBELOW", (0, 0), (-1, 0), 0.9, BLUE_TEXT)]
        if numbered and len(data) > head:
            style += [("BACKGROUND", (0, head), (0, -1), BLUE_DARK)]
    elif style_name == "grid":
        style += [("GRID", (0, 0), (-1, -1), 0.6, INK)]
        if columns:
            style += [("BACKGROUND", (0, 0), (-1, 0), HEAD_BG)]
    else:
        style += [("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE)]
        if columns:
            style += [("BACKGROUND", (0, 0), (-1, 0), HEAD_BG), ("LINEBELOW", (0, 0), (-1, 0), 0.8, MUTED)]
    for r, line in enumerate(block.get("shade") or []):
        for k, c in enumerate(line or []):
            if c:
                style.append(("BACKGROUND", (k, r + head), (k, r + head), _colour(c, HEAD_BG)))
    table.setStyle(TableStyle(style))
    return table


# -- custom flowables -------------------------------------------------------

class Band(Flowable):
    """A coloured bar with white bold text (the model's «Fase offensiva»)."""

    def __init__(self, text: str, colour: colors.Color, width: float):
        super().__init__()
        self.text, self.colour, self.width_ = _clean(text), colour, width
        self.height_ = 8 * mm
        self.keepWithNext = 1

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.width_ = min(self.width_, aw)
        return aw, self.height_ + 4

    def draw(self) -> None:
        c = self.canv
        c.setFillColor(self.colour)
        c.rect(0, 2, self.width_, self.height_, stroke=0, fill=1)
        c.setFillColor(colors.white)
        c.setFont(fonts()[1], 11)
        c.drawCentredString(self.width_ / 2, 2 + self.height_ / 2 - 4, self.text)


class SubHeading(Flowable):
    """Bold text with a fading line under it (the model's «Costruzione dal terzo difensivo»)."""

    def __init__(self, text: str):
        super().__init__()
        self.para = _p(text, "subheading")
        self.keepWithNext = 1

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        _, h = self.para.wrap(aw * 0.9, ah)
        self.ph = h
        return aw, h + 9

    def draw(self) -> None:
        self.para.drawOn(self.canv, 4, 7)
        c = self.canv
        steps = 40
        width = self.aw * 0.6
        for k in range(steps):
            c.setStrokeColor(_tint(BLUE, k / steps))
            c.setLineWidth(1.6)
            c.line(width * k / steps, 3, width * (k + 1) / steps, 3)


class SectionTitle(Flowable):
    """Numbered section title, centred, coloured and underlined."""

    def __init__(self, text: str, colour: colors.Color):
        super().__init__()
        self.text, self.colour = _clean(text), colour
        self.keepWithNext = 1

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        self.aw = aw
        return aw, 9 * mm

    def draw(self) -> None:
        c = self.canv
        c.setFont(fonts()[1], 13)
        w = pdfmetrics.stringWidth(self.text, fonts()[1], 13)
        x = (self.aw - w) / 2
        c.setFillColor(self.colour)
        c.drawString(x, 3.5 * mm, self.text)
        c.setStrokeColor(self.colour)
        c.setLineWidth(1)
        c.line(x, 2.6 * mm, x + w, 2.6 * mm)


class Cover(Flowable):
    """The first page: title, matchday, season, crest, team on a band in its colour, coach, next match, sections."""

    def __init__(self, block: dict[str, Any], what: str):
        super().__init__()
        self.b = block
        self.logo = _reader(block.get("logo"), f"{what} (stemma)")

    def wrap(self, aw: float, ah: float) -> tuple[float, float]:
        return aw, ah - 1

    def draw(self) -> None:
        c = self.canv
        regular, bold = fonts()
        b = self.b
        # Page coordinates: the flowable sits in the cover frame, which is the whole page.
        team = _colour(b.get("color"), BLUE_DARK)
        accent = _tint(team, 0.55)
        w, h = PAGE_W, PAGE_H
        c.saveState()
        # Top band: a slanted gradient from the team colour to a light tint.
        steps = 60
        for k in range(steps):
            c.setFillColor(_mix(team, accent, k / (steps - 1)))
            x0, x1 = w * k / steps, w * (k + 1) / steps + 1
            y0 = h - 62 * mm - (12 * mm) * (k / steps)
            p = c.beginPath()
            p.moveTo(x0, h)
            p.lineTo(x1, h)
            p.lineTo(x1, y0 - 12 * mm / steps)
            p.lineTo(x0, y0)
            p.close()
            c.drawPath(p, stroke=0, fill=1)
        ink = colors.white if _dark(team) else INK
        c.setFillColor(ink)
        c.setFont(bold, 14)
        c.drawRightString(w - 14 * mm, h - 16 * mm, _clean(b.get("season", "")))
        c.setFont(bold, 34)
        c.drawCentredString(w / 2 + 12 * mm, h - 32 * mm, _clean(b.get("title") or "Team Report"))
        c.setFont(bold, 20)
        c.drawCentredString(w / 2 + 12 * mm, h - 44 * mm, _clean(b.get("matchday", "")))
        comp = _clean(b.get("competition", ""))
        if comp:
            # The competition in words in a white box (no league marks).
            c.setFillColor(colors.white)
            c.roundRect(14 * mm, h - 46 * mm, 38 * mm, 30 * mm, 3 * mm, stroke=0, fill=1)
            c.setFillColor(team)
            size = 15 if len(comp) <= 9 else 11
            words = comp.split()
            lines = [" ".join(words[: (len(words) + 1) // 2]), " ".join(words[(len(words) + 1) // 2:])] if len(comp) > 12 else [comp]
            for k, line in enumerate(lines):
                c.setFont(bold, size)
                c.drawCentredString(33 * mm, h - 31 * mm - (k - (len(lines) - 1) / 2) * (size + 2), line)
        # Crest.
        top = h - 70 * mm
        box = box_h()
        if self.logo:
            reader, iw, ih = self.logo
            lw, lh = (box, box * ih / iw) if iw >= ih else (box * iw / ih, box)
            c.drawImage(reader, (w - lw) / 2, top - box + (box - lh) / 2, lw, lh, mask="auto")
        # Team on a band in its colour.
        band_y = top - box_h() - 10 * mm
        c.setFillColor(team)
        c.rect(22 * mm, band_y, w - 44 * mm, 17 * mm, stroke=0, fill=1)
        c.setFillColor(colors.white if _dark(team) else INK)
        name = _clean(b.get("team", ""))
        size = 30
        while size > 14 and pdfmetrics.stringWidth(name, bold, size) > w - 60 * mm:
            size -= 1
        c.setFont(bold, size)
        c.drawCentredString(w / 2, band_y + 8.5 * mm - size * 0.35, name)
        y = band_y - 13 * mm
        c.setFillColor(MUTED)
        if b.get("coach"):
            c.setFont(regular, 15)
            c.drawCentredString(w / 2, y, _clean(f"Allenatore: {b['coach']}"))
        y -= 13 * mm
        c.setFillColor(INK)
        if b.get("when"):
            c.setFont(bold, 16)
            c.drawCentredString(w / 2, y, _clean(b["when"]))
        y -= 9 * mm
        if b.get("stadium"):
            c.setFont(bold, 12)
            c.drawCentredString(w / 2, y, _clean(b["stadium"]))
        # Section tabs, right-aligned, above the bottom band.
        n_tabs = len(b.get("sections") or [])
        y = max(y - 13 * mm, 54 * mm + 10 * mm * (n_tabs - 1))
        for k, s in enumerate(b.get("sections") or []):
            col = _colour(s.get("color"), BLUE)
            tw = 82 * mm + 4 * mm * (k % 2)
            for j in range(20):
                c.setFillColor(_mix(_tint(col, 0.35), col, j / 19))
                c.rect(w - 22 * mm - tw + tw * j / 20, y - 2.5 * mm, tw / 20 + 0.5, 8.5 * mm, stroke=0, fill=1)
            c.setFillColor(colors.white)
            c.setFont(bold, 10.5)
            c.drawRightString(w - 25 * mm, y, _clean(s.get("label", "")))
            y -= 10 * mm
        # Bottom band.
        for k in range(steps):
            c.setFillColor(_mix(accent, team, k / (steps - 1)))
            x0, x1 = w * k / steps, w * (k + 1) / steps + 1
            y0 = 38 * mm + 10 * mm * (k / steps)
            p = c.beginPath()
            p.moveTo(x0, 0)
            p.lineTo(x1, 0)
            p.lineTo(x1, y0 + 10 * mm / steps)
            p.lineTo(x0, y0)
            p.close()
            c.drawPath(p, stroke=0, fill=1)
        c.restoreState()


def box_h() -> float:
    return 72 * mm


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
    t = Table([[inner]], colWidths=[width])
    t.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                           *([("BOX", (0, 0), (-1, -1), 0.8, INK)] if border else [])]))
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
            out.append(SectionTitle(b["text"], _colour(b.get("color"), colors.HexColor("#d62a2a"))))
    elif kind == "band":
        if b.get("text"):
            out.append(Band(b["text"], _colour(b.get("color"), BLUE), avail * float(b.get("width") or 0.62)))
    elif kind == "subheading":
        if b.get("text"):
            out.append(SubHeading(b["text"]))
    elif kind in ("heading", "paragraph", "note", "comment"):
        if b.get("text"):
            out.append(_p(b["text"], kind))
    elif kind == "fields":
        for item in b.get("items") or []:
            if isinstance(item, dict) and item.get("label"):
                label = escape(_clean(item["label"]))
                text = escape(_clean(item.get("text") or "")).replace("\n", "<br/>")
                out.append(_p(f'<u><font color="#1f5e8c">{label}</font></u>: {text}', "field", markup=True))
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
                style += [("GRID", (0, 0), (-1, -1), 0.6, INK)]
            for k, bg in enumerate(b.get("backgrounds") or []):
                if bg and k < len(parts):
                    style.append(("BACKGROUND", (k, 0), (k, 0), _colour(bg, ROW_BG)))
            row.setStyle(TableStyle(style))
            out.append(row)
            out.append(Spacer(1, 3))
    elif kind == "box":
        inner = flowables([i for i in b.get("items") or [] if isinstance(i, dict)], avail - 12, f"{what}, blocco", marks)
        if inner:
            out.append(_boxed(inner, avail))
            out.append(Spacer(1, 4))
    elif kind == "spacer":
        try:
            out.append(Spacer(1, max(0.0, min(200.0, float(b.get("height") or 0))) * mm))
        except (TypeError, ValueError):
            pass
    elif kind == "pagebreak":
        out.append(PageBreak())


# -- page header --------------------------------------------------------------

def _header_drawer(header: dict[str, Any] | None):
    """The top of every page but the cover: a solid band per team in its colour (crest, name), the match lines between."""
    regular, bold = fonts()
    if not header:
        return None
    home_logo = _reader(header.get("home_logo"), "Intestazione (stemma casa)")
    away_logo = _reader(header.get("away_logo"), "Intestazione (stemma ospiti)")
    home_c = _colour(header.get("home_color"), colors.HexColor("#f2d9a6"))
    away_c = _colour(header.get("away_color"), colors.HexColor("#a9d3b8"))
    lines = [_clean(x) for x in (header.get("lines") or []) if x][:4]
    home, away = _clean(header.get("home", "")), _clean(header.get("away", ""))

    def draw(c, doc) -> None:  # noqa: ANN001 - reportlab callback
        c.saveState()
        top = PAGE_H
        y0 = top - HEADER_H
        mid = PAGE_W / 2
        # Two solid bands in the teams' colours (one band when there is no next match), cut on a slant.
        c.setFillColor(home_c)
        c.rect(0, y0, PAGE_W, HEADER_H, stroke=0, fill=1)
        if away:
            slant = 5 * mm
            p = c.beginPath()
            p.moveTo(mid + slant, top)
            p.lineTo(PAGE_W, top)
            p.lineTo(PAGE_W, y0)
            p.lineTo(mid - slant, y0)
            p.close()
            c.setFillColor(away_c)
            c.drawPath(p, stroke=0, fill=1)
        c.setFillColor(INK)
        c.rect(0, y0 - 1.6 * mm, PAGE_W, 1.6 * mm, stroke=0, fill=1)
        c.rect(0, top - 1.2 * mm, PAGE_W, 1.2 * mm, stroke=0, fill=1)
        size = 19 * mm
        for logo, x in ((home_logo, 5 * mm), (away_logo, PAGE_W - 5 * mm - size)):
            if logo:
                reader, iw, ih = logo
                lw, lh = (size, size * ih / iw) if iw >= ih else (size * iw / ih, size)
                c.drawImage(reader, x + (size - lw) / 2, y0 + (HEADER_H - lh) / 2, lw, lh, mask="auto")
        # The match lines on a white plate in the middle: readable whatever the two colours are.
        plate = 84 * mm if lines else 0
        if lines:
            c.setFillColor(colors.white)
            c.roundRect(mid - plate / 2, y0 + 2.6 * mm, plate, HEADER_H - 5.8 * mm, 2 * mm, stroke=0, fill=1)
        # Names: ink chosen by contrast with the band under them.
        room = mid - plate / 2 - 27 * mm - 2 * mm if away or lines else PAGE_W - 60 * mm
        for text, x, right, band in ((home, 26.5 * mm, False, home_c), (away, PAGE_W - 26.5 * mm, True, away_c)):
            if not text:
                continue
            s = 13.0
            while s > 7 and pdfmetrics.stringWidth(text, bold, s) > room:
                s -= 0.5
            c.setFillColor(colors.white if _dark(band) else INK)
            c.setFont(bold, s)
            (c.drawRightString if right else c.drawString)(x, y0 + HEADER_H / 2 - s * 0.35, text)
        c.setFillColor(INK)
        n = len(lines)
        for k, line in enumerate(lines):
            s = 9.0
            while s > 6.5 and pdfmetrics.stringWidth(line, bold, s) > plate - 5 * mm:
                s -= 0.5
            c.setFont(bold, s)
            c.drawCentredString(mid, y0 + HEADER_H / 2 + (n / 2 - k - 0.75) * 11, line)
        c.setFont(regular, 7)
        c.setFillColor(MUTED)
        c.drawRightString(PAGE_W - MARGIN, 6 * mm, str(doc.page))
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
    regular, _ = fonts()
    footer_text = _clean(footer)
    header = next((b for b in blocks if isinstance(b, dict) and b.get("type") == "header"), None)
    head = _header_drawer(header)
    has_cover = any(isinstance(b, dict) and b.get("type") == "cover" for b in blocks)
    marks: list[dict[str, Any]] = []

    def page(c, doc) -> None:  # noqa: ANN001 - reportlab callback
        if head:
            head(c, doc)
        else:
            c.saveState()
            c.setStrokeColor(BLUE)
            c.setLineWidth(1.2)
            c.line(MARGIN, PAGE_H - 12 * mm, PAGE_W - MARGIN, PAGE_H - 12 * mm)
            c.setFont(regular, 7)
            c.setFillColor(MUTED)
            c.drawRightString(PAGE_W - MARGIN, 6 * mm, str(doc.page))
            c.restoreState()
        if footer_text:
            c.saveState()
            c.setFont(regular, 7)
            c.setFillColor(MUTED)
            c.drawString(MARGIN, 6 * mm, footer_text)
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
