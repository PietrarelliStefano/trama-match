"""PDF of the opponent report, built offline from blocks composed by the interface.

The same blocks drive the preview in the app, so what the analyst reads there
is what ends up in the PDF. Block types:
  {"type": "title", "text", "subtitle"} · {"type": "heading", "text"} ·
  {"type": "paragraph", "text"} · {"type": "bullets", "items"} ·
  {"type": "table", "columns", "rows", "widths"?} ·
  {"type": "image", "src" (data:image/png;base64,…), "caption"?, "width"? (0-1)} ·
  {"type": "images", "items": [image, …]} (side by side) · {"type": "pagebreak"} ·
  {"type": "note", "text"} (small, muted)
"""

from __future__ import annotations

import base64
import io
import os
import threading
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    Image,
    KeepTogether,
    ListFlowable,
    ListItem,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)
from reportlab.platypus.doctemplate import LayoutError

INK = colors.HexColor("#16191d")
MUTED = colors.HexColor("#5f6873")
LINE = colors.HexColor("#d5d9de")
ACCENT = colors.HexColor("#c98a1b")
HEAD_BG = colors.HexColor("#f1f3f5")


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


DEJAVU_FIT = 0.9

# Characters some fonts lack, with a plain stand-in.
_PLAIN = {"≥": ">=", "≤": "<=", "→": "->", "←": "<-", "⇄": "<->"}


def _clean(text: Any) -> str:
    regular, _ = fonts()
    out = str(text)
    if regular == "Helvetica":
        for a, b in _PLAIN.items():
            out = out.replace(a, b)
        return out
    face = pdfmetrics.getFont(regular).face
    return "".join(ch if ch in "\n\t" or ord(ch) in face.charToGlyph else _PLAIN.get(ch, "?") for ch in out)


def _make_styles(scale: float = 1.0) -> dict[str, ParagraphStyle]:
    """Text styles at a scale: a report that does not fit its pages is set a little smaller."""
    regular, bold = fonts()
    # DejaVu Sans runs about 12% wider than Helvetica: its letters are set a little
    # smaller (same line spacing) so a report keeps the length the interface planned.
    fit = DEJAVU_FIT if regular == FONT else 1.0

    def z(v: float) -> float:
        return round(v * scale, 2)

    def f(v: float) -> float:
        return round(v * scale * fit, 2)

    base = ParagraphStyle("base", fontName=regular, fontSize=f(9.5), leading=z(13.5), textColor=INK, alignment=TA_LEFT)
    return {
        "title": ParagraphStyle("title", parent=base, fontName=bold, fontSize=f(22), leading=z(26), spaceAfter=z(4)),
        "subtitle": ParagraphStyle("subtitle", parent=base, fontSize=f(11), leading=z(15), textColor=MUTED, spaceAfter=z(10)),
        "heading": ParagraphStyle("heading", parent=base, fontName=bold, fontSize=f(13), leading=z(17), spaceBefore=z(10),
                                  spaceAfter=z(5), textColor=INK, keepWithNext=1),
        "paragraph": ParagraphStyle("paragraph", parent=base, spaceAfter=z(6)),
        "note": ParagraphStyle("note", parent=base, fontSize=f(8), leading=z(11), textColor=MUTED, spaceAfter=z(6)),
        "cell": ParagraphStyle("cell", parent=base, fontSize=f(8.5), leading=z(11)),
        "cellhead": ParagraphStyle("cellhead", parent=base, fontName=bold, fontSize=f(8.5), leading=z(11)),
        "caption": ParagraphStyle("caption", parent=base, fontSize=f(8), leading=z(10), textColor=MUTED, spaceBefore=2),
    }


# Default styles, never changed: each build() works on its own Layout.
STYLES = _make_styles()
FRAME_W = A4[0] - 36 * mm
FRAME_H = A4[1] - 36 * mm
# Tallest image: the frame less its padding and room for a caption.
MAX_IMAGE_H = FRAME_H - 12 - 30


@dataclass(frozen=True)
class Layout:
    """How one attempt sets the report: text scale, image scale, longest table (0 = all rows)."""
    scale: float = 1.0
    image: float = 1.0
    rows: int = 0
    styles: dict[str, ParagraphStyle] = field(default_factory=dict)

    @staticmethod
    def at(scale: float = 1.0, image: float = 1.0, rows: int = 0) -> "Layout":
        return Layout(scale, image, rows, STYLES if scale == 1.0 else _make_styles(scale))


def _p(text: Any, style: str, layout: Layout | None = None) -> Paragraph:
    styles = layout.styles if layout is not None and layout.styles else STYLES
    return Paragraph(escape(_clean(text)).replace("\n", "<br/>"), styles[style])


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


def _image(src: str, width_frac: float, caption: str | None, layout: Layout | None = None,
           what: str = "Immagine", max_w: float = FRAME_W) -> list[Any]:
    layout = layout or Layout.at()
    if not isinstance(src, str) or "," not in src:
        return []
    data, iw, ih = _decode(src, what)
    w = min(max_w, FRAME_W * max(0.1, min(1.0, width_frac)) * layout.image)
    h = w * ih / iw
    if h > MAX_IMAGE_H:
        # Taller than a page: scaled down to fit instead of failing the layout.
        w, h = w * MAX_IMAGE_H / h, MAX_IMAGE_H
    flow: list[Any] = [Image(io.BytesIO(data), width=w, height=h)]
    if caption:
        flow.append(_p(caption, "caption", layout))
    return flow


def _table(block: dict[str, Any], layout: Layout | None = None, what: str = "Tabella") -> Table:
    layout = layout or Layout.at()
    columns = list(block.get("columns") or [])
    rows = [list(r) if isinstance(r, (list, tuple)) else [r] for r in (block.get("rows") or [])]
    if not columns and not rows:
        raise PdfInputError(f"{what}: tabella vuota (né colonne né righe)")
    n = max([len(columns)] + [len(r) for r in rows]) or 1
    if columns:
        columns += [""] * (n - len(columns))
    rows = [r + [""] * (n - len(r)) for r in rows]
    if layout.rows and len(rows) > layout.rows:
        rows = rows[: layout.rows - 1] + [["…"] + [""] * (n - 1)]
    data = [[_p(c, "cellhead", layout) for c in columns]] if columns else []
    data += [[_p(c, "cell", layout) for c in row] for row in rows]
    widths = block.get("widths")
    try:
        col_w = [FRAME_W * float(w) for w in widths] if widths and len(widths) == n else [FRAME_W / n] * n
    except (TypeError, ValueError):
        col_w = [FRAME_W / n] * n
    table = Table(data, colWidths=col_w, repeatRows=1 if columns else 0)
    style = [
        ("FONTNAME", (0, 0), (-1, -1), fonts()[0]),   # ReportLab sets Helvetica on every cell otherwise
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        # Narrow side padding: the match table has a dozen columns.
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
    ]
    if columns:
        style += [("BACKGROUND", (0, 0), (-1, 0), HEAD_BG), ("LINEBELOW", (0, 0), (-1, 0), 0.8, MUTED)]
    table.setStyle(TableStyle(style))
    return table


def flowables(blocks: list[dict[str, Any]], layout: Layout | None = None) -> list[Any]:
    layout = layout or Layout.at()
    out: list[Any] = []
    for n, b in enumerate(blocks, 1):
        if not isinstance(b, dict):
            raise PdfInputError(f"Blocco {n} non valido")
        kind = b.get("type")
        if kind == "title":
            text = [_p(b.get("text", ""), "title", layout)] + ([_p(b["subtitle"], "subtitle", layout)] if b.get("subtitle") else [])
            logo = b.get("logo")
            if isinstance(logo, str) and "," in logo:
                # Team logo beside the title, in a square box (its proportions kept).
                data, iw, ih = _decode(logo, f"Blocco {n} (logo)")
                size = 17 * mm * layout.image
                lw, lh = (size, size * ih / iw) if iw >= ih else (size * iw / ih, size)
                row = Table([[Image(io.BytesIO(data), width=lw, height=lh), text]], colWidths=[size + 4 * mm, FRAME_W - size - 4 * mm])
                row.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
                out.append(row)
            else:
                out.extend(text)
        elif kind in ("heading", "paragraph", "note"):
            if b.get("text"):
                out.append(_p(b["text"], kind, layout))
        elif kind == "bullets":
            items = [ListItem(_p(i, "paragraph", layout), leftIndent=10) for i in b.get("items") or [] if i]
            if items:
                out.append(ListFlowable(items, bulletType="bullet", start="•", leftIndent=10, bulletFontSize=8,
                                        bulletFontName=fonts()[0]))
        elif kind == "table":
            out.append(_table(b, layout, f"Blocco {n}"))
            out.append(Spacer(1, 6))
        elif kind == "image":
            try:
                width = float(b.get("width", 1.0))
            except (TypeError, ValueError):
                width = 1.0
            out.append(KeepTogether(_image(b.get("src", ""), width, b.get("caption"), layout, f"Blocco {n}")))
            out.append(Spacer(1, 6))
        elif kind == "images":
            items = [i for i in b.get("items") or [] if isinstance(i, dict)]
            if items:
                frac = 1.0 / len(items)
                cells = [_image(i.get("src", ""), frac * 0.96, i.get("caption"), layout, f"Blocco {n}, immagine {k + 1}",
                                max_w=FRAME_W * frac - 4) for k, i in enumerate(items)]
                row = Table([cells], colWidths=[FRAME_W * frac] * len(items))
                row.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), fonts()[0]), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                                       ("LEFTPADDING", (0, 0), (-1, -1), 2)]))
                out.append(row)
                out.append(Spacer(1, 6))
        elif kind == "pagebreak":
            out.append(PageBreak())
    return out


# Attempts to fit the page limit: text scale, image scale, longest table.
FIT_STEPS = ((1.0, 1.0, 0), (0.93, 0.9, 0), (0.86, 0.8, 16), (0.8, 0.7, 12), (0.75, 0.6, 10))


@dataclass(frozen=True)
class PdfResult:
    path: Path
    pages: int
    max_pages: int | None
    scale: float           # text scale of the attempt that was kept

    @property
    def fits(self) -> bool:
        """False when even the smallest setting runs over `max_pages`: the caller should warn."""
        return not self.max_pages or self.pages <= self.max_pages

    @property
    def warning(self) -> str | None:
        if self.fits:
            return None
        return (f"Il report occupa {self.pages} pagine anche col testo rimpicciolito "
                f"(massimo {self.max_pages}): accorcia testi o tabelle.")


def build_pdf(blocks: list[dict[str, Any]], path: Path, title: str, footer: str, max_pages: int | None = None) -> PdfResult:
    """Writes the PDF atomically (no half-written file if something fails) and says how it went.

    With `max_pages`, a report that runs longer is set again a little smaller
    (text, images, then the longest tables) until it fits, in a few steps; if
    it still does not, the last attempt is kept and `fits` is False.
    Thread-safe: nothing shared is changed. Bad blocks raise PdfInputError,
    layouts ReportLab cannot make PdfLayoutError (both ValueError, messages in Italian).
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.stem}.{uuid.uuid4().hex}.tmp.pdf")
    regular, _ = fonts()
    footer_text = _clean(footer)

    def decorate(canvas, doc):  # noqa: ANN001 - reportlab callback
        canvas.saveState()
        canvas.setStrokeColor(ACCENT)
        canvas.setLineWidth(1.2)
        canvas.line(18 * mm, A4[1] - 12 * mm, A4[0] - 18 * mm, A4[1] - 12 * mm)
        canvas.setFont(regular, 7.5)
        canvas.setFillColor(MUTED)
        canvas.drawString(18 * mm, 10 * mm, footer_text)
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, f"{doc.page}")
        canvas.restoreState()

    pages, scale = 0, 1.0
    try:
        for scale, image, rows in FIT_STEPS if max_pages else FIT_STEPS[:1]:
            layout = Layout.at(scale, image, rows)
            doc = SimpleDocTemplate(str(tmp), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                                    topMargin=18 * mm, bottomMargin=18 * mm, title=_clean(title), author="MatchMind",
                                    initialFontName=regular)
            try:
                doc.build(flowables(blocks, layout), onFirstPage=decorate, onLaterPages=decorate)
            except LayoutError as exc:
                raise PdfLayoutError("Il report non si impagina: un blocco (tabella o testo) è più alto di una pagina") from exc
            pages = doc.page
            if not max_pages or pages <= max_pages:
                break
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return PdfResult(path=path, pages=pages, max_pages=max_pages, scale=scale)


def build(blocks: list[dict[str, Any]], path: Path, title: str, footer: str, max_pages: int | None = None) -> Path:
    """As build_pdf(), returning only the path (kept for older callers; build_pdf() tells whether it fits)."""
    return build_pdf(blocks, path, title, footer, max_pages).path


def page_count(path: Path) -> int:
    """Pages of a PDF written by build() (for tests and checks)."""
    import re as _re

    return len(_re.findall(rb"/Type\s*/Page[^s]", path.read_bytes()))
