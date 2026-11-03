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
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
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

INK = colors.HexColor("#16191d")
MUTED = colors.HexColor("#5f6873")
LINE = colors.HexColor("#d5d9de")
ACCENT = colors.HexColor("#c98a1b")
HEAD_BG = colors.HexColor("#f1f3f5")

def _make_styles(scale: float = 1.0) -> dict[str, ParagraphStyle]:
    """Text styles at a scale: a report that does not fit its pages is set a little smaller."""
    def z(v: float) -> float:
        return round(v * scale, 2)

    base = ParagraphStyle("base", fontName="Helvetica", fontSize=z(9.5), leading=z(13.5), textColor=INK, alignment=TA_LEFT)
    return {
        "title": ParagraphStyle("title", parent=base, fontName="Helvetica-Bold", fontSize=z(22), leading=z(26), spaceAfter=z(4)),
        "subtitle": ParagraphStyle("subtitle", parent=base, fontSize=z(11), leading=z(15), textColor=MUTED, spaceAfter=z(10)),
        "heading": ParagraphStyle("heading", parent=base, fontName="Helvetica-Bold", fontSize=z(13), leading=z(17), spaceBefore=z(10),
                                  spaceAfter=z(5), textColor=INK, keepWithNext=1),
        "paragraph": ParagraphStyle("paragraph", parent=base, spaceAfter=z(6)),
        "note": ParagraphStyle("note", parent=base, fontSize=z(8), leading=z(11), textColor=MUTED, spaceAfter=z(6)),
        "cell": ParagraphStyle("cell", parent=base, fontSize=z(8.5), leading=z(11)),
        "cellhead": ParagraphStyle("cellhead", parent=base, fontName="Helvetica-Bold", fontSize=z(8.5), leading=z(11)),
        "caption": ParagraphStyle("caption", parent=base, fontSize=z(8), leading=z(10), textColor=MUTED, spaceBefore=2),
    }


STYLES = _make_styles()
# Set by build() for each attempt: smaller images and shorter tables when the report must fit its pages.
_FIT = {"image": 1.0, "rows": 0}
FRAME_W = A4[0] - 36 * mm


def _p(text: Any, style: str) -> Paragraph:
    # Helvetica covers Latin-1: characters outside it (arrows, ≥) are replaced by plain ones.
    clean = str(text).replace("≥", ">=").replace("≤", "<=").replace("→", "->").replace("←", "<-").replace("⇄", "<->")
    return Paragraph(escape(clean).replace("\n", "<br/>"), STYLES[style])


def _image(src: str, width_frac: float, caption: str | None) -> list[Any]:
    if "," not in src:
        return []
    data = base64.b64decode(src.split(",", 1)[1])
    reader = ImageReader(io.BytesIO(data))
    iw, ih = reader.getSize()
    w = FRAME_W * max(0.1, min(1.0, width_frac)) * _FIT["image"]
    flow: list[Any] = [Image(io.BytesIO(data), width=w, height=w * ih / iw)]
    if caption:
        flow.append(_p(caption, "caption"))
    return flow


def _table(block: dict[str, Any]) -> Table:
    columns = block.get("columns") or []
    rows = block.get("rows") or []
    if _FIT["rows"] and len(rows) > _FIT["rows"]:
        rows = rows[: _FIT["rows"] - 1] + [["…"] + [""] * (len(rows[0]) - 1)]
    data = [[_p(c, "cellhead") for c in columns]] if columns else []
    data += [[_p(c, "cell") for c in row] for row in rows]
    n = max((len(r) for r in data), default=1)
    widths = block.get("widths")
    col_w = [FRAME_W * w for w in widths] if widths and len(widths) == n else [FRAME_W / n] * n
    table = Table(data, colWidths=col_w, repeatRows=1 if columns else 0)
    style = [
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


def flowables(blocks: list[dict[str, Any]]) -> list[Any]:
    out: list[Any] = []
    for b in blocks:
        kind = b.get("type")
        if kind == "title":
            text = [_p(b.get("text", ""), "title")] + ([_p(b["subtitle"], "subtitle")] if b.get("subtitle") else [])
            logo = b.get("logo")
            if logo and "," in logo:
                # Team logo beside the title.
                data = base64.b64decode(logo.split(",", 1)[1])
                size = 17 * mm * _FIT["image"]
                row = Table([[Image(io.BytesIO(data), width=size, height=size), text]], colWidths=[size + 4 * mm, FRAME_W - size - 4 * mm])
                row.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
                out.append(row)
            else:
                out.extend(text)
        elif kind in ("heading", "paragraph", "note"):
            if b.get("text"):
                out.append(_p(b["text"], kind))
        elif kind == "bullets":
            items = [ListItem(_p(i, "paragraph"), leftIndent=10) for i in b.get("items", []) if i]
            if items:
                out.append(ListFlowable(items, bulletType="bullet", start="•", leftIndent=10, bulletFontSize=8))
        elif kind == "table":
            out.append(_table(b))
            out.append(Spacer(1, 6))
        elif kind == "image":
            out.append(KeepTogether(_image(b.get("src", ""), float(b.get("width", 1.0)), b.get("caption"))))
            out.append(Spacer(1, 6))
        elif kind == "images":
            items = b.get("items", [])
            if items:
                frac = 1.0 / len(items)
                cells = [_image(i.get("src", ""), frac * 0.96, i.get("caption")) for i in items]
                row = Table([cells], colWidths=[FRAME_W * frac] * len(items))
                row.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 2)]))
                out.append(row)
                out.append(Spacer(1, 6))
        elif kind == "pagebreak":
            out.append(PageBreak())
    return out


# Attempts to fit the page limit: text scale, image scale, longest table.
FIT_STEPS = ((1.0, 1.0, 0), (0.93, 0.9, 0), (0.86, 0.8, 16), (0.8, 0.7, 12), (0.75, 0.6, 10))


def build(blocks: list[dict[str, Any]], path: Path, title: str, footer: str, max_pages: int | None = None) -> Path:
    """Writes the PDF atomically (no half-written file if something fails).

    With `max_pages`, a report that runs longer is set again a little smaller
    (text, images, then the longest tables) until it fits, in a few steps.
    """
    global STYLES
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp.pdf")

    def decorate(canvas, doc):  # noqa: ANN001 - reportlab callback
        canvas.saveState()
        canvas.setStrokeColor(ACCENT)
        canvas.setLineWidth(1.2)
        canvas.line(18 * mm, A4[1] - 12 * mm, A4[0] - 18 * mm, A4[1] - 12 * mm)
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(MUTED)
        canvas.drawString(18 * mm, 10 * mm, footer)
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, f"{doc.page}")
        canvas.restoreState()

    try:
        for scale, image, rows in FIT_STEPS if max_pages else FIT_STEPS[:1]:
            STYLES = _make_styles(scale)
            _FIT.update(image=image, rows=rows)
            doc = SimpleDocTemplate(str(tmp), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                                    topMargin=18 * mm, bottomMargin=18 * mm, title=title, author="MatchMind")
            doc.build(flowables(blocks), onFirstPage=decorate, onLaterPages=decorate)
            if not max_pages or doc.page <= max_pages:
                break
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)
        STYLES = _make_styles()
        _FIT.update(image=1.0, rows=0)
    return path


def page_count(path: Path) -> int:
    """Pages of a PDF written by build() (for tests and checks)."""
    import re as _re

    return len(_re.findall(rb"/Type\s*/Page[^s]", path.read_bytes()))
