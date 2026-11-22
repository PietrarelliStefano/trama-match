"""Reading a Sportscode / Hudl XML timeline: the analyst's own tags of one video file.

The format: <file><ALL_INSTANCES><instance>(ID, start, end, code, label*)</instance>…</ALL_INSTANCES>
<ROWS><row>(code, R, G, B)</row>…</ROWS></file>. Times are seconds from the start of the tagged file.
Files are written by hand or by many tools, so the reader is tolerant: unknown elements are ignored,
times may use a decimal comma, instances with the end before the start are swapped.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

MAX_BYTES = 50 * 1024 * 1024
MAX_INSTANCES = 50_000


class SportscodeError(ValueError):
    """A file that cannot be read as a Sportscode timeline (message in Italian, for the interface)."""


_DECL = re.compile(rb"^\s*<\?xml[^>]*\?>", re.S)
_ENCODING = re.compile(rb"encoding\s*=\s*[\"']([A-Za-z0-9._-]+)[\"']")


def _decode(data: bytes) -> str:
    """Bytes → text, by BOM, then the declared encoding, then UTF-8, then Windows-1252."""
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    declared = _DECL.match(data)
    names = []
    if declared and (enc := _ENCODING.search(declared.group(0))):
        names.append(enc.group(1).decode("ascii"))
    for name in [*names, "utf-8", "cp1252"]:
        try:
            return data.decode(name)
        except (LookupError, UnicodeDecodeError):
            continue
    return data.decode("utf-8", errors="replace")


def _number(text: str | None) -> float | None:
    if text is None:
        return None
    s = text.strip().replace(",", ".")
    if not s:
        return None
    try:
        value = float(s)
    except ValueError:
        return None
    return value if value == value and abs(value) != float("inf") else None


def _text(el: ET.Element | None) -> str:
    return " ".join("".join(el.itertext()).split()) if el is not None else ""


def _child(el: ET.Element, name: str) -> ET.Element | None:
    """First child by name, ignoring case (hand-made files are not consistent)."""
    low = name.lower()
    for c in el:
        if isinstance(c.tag, str) and c.tag.lower() == low:
            return c
    return None


def _children(el: ET.Element, name: str) -> list[ET.Element]:
    low = name.lower()
    return [c for c in el if isinstance(c.tag, str) and c.tag.lower() == low]


def _color(row: ET.Element) -> str:
    values = [_number(_text(_child(row, k))) for k in ("R", "G", "B")]
    if any(v is None for v in values):
        return ""
    nums = [max(0.0, float(v)) for v in values]  # type: ignore[arg-type]
    # Sportscode writes 16-bit channels (0–65535); some tools write 0–255.
    scale = 257.0 if max(nums) > 255 else 1.0
    return "#" + "".join(f"{min(255, round(v / scale)):02x}" for v in nums)


def parse(data: bytes | str) -> dict[str, Any]:
    """The instances (sorted by start) and the code colours of a Sportscode XML file."""
    if isinstance(data, bytes):
        if len(data) > MAX_BYTES:
            raise SportscodeError("File troppo grande per una timeline di Sportscode (oltre 50 MB)")
        text = _decode(data)
    else:
        text = data.lstrip("﻿")
    # Entities and DTDs are never needed and are the door to the XML bombs: refused outright.
    if re.search(r"<!DOCTYPE|<!ENTITY", text, re.I):
        raise SportscodeError("File XML non accettato: contiene una dichiarazione DOCTYPE o ENTITY")
    text = re.sub(r"^\s*<\?xml[^>]*\?>", "", text.lstrip("﻿"), count=1)
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise SportscodeError(f"File XML non valido: {exc}") from exc

    holder = _child(root, "ALL_INSTANCES")
    nodes = _children(holder, "instance") if holder is not None else [el for el in root.iter() if isinstance(el.tag, str) and el.tag.lower() == "instance"]
    if not nodes:
        raise SportscodeError("Nessuna clip trovata: il file non sembra una timeline di Sportscode (manca ALL_INSTANCES/instance)")
    if len(nodes) > MAX_INSTANCES:
        raise SportscodeError(f"Troppe clip nel file ({len(nodes)}, massimo {MAX_INSTANCES})")

    instances: list[dict[str, Any]] = []
    skipped = 0
    for i, node in enumerate(nodes):
        code = _text(_child(node, "code"))
        start, end = _number(_text(_child(node, "start"))), _number(_text(_child(node, "end")))
        if not code or start is None or end is None:
            skipped += 1
            continue
        if end < start:
            start, end = end, start
        start, end = max(0.0, start), max(0.0, end)
        labels = []
        for label in _children(node, "label"):
            text_value = _text(_child(label, "text"))
            if not text_value and _child(label, "group") is None and len(label) == 0:
                text_value = _text(label)   # <label>testo</label>
            if text_value:
                labels.append({"group": _text(_child(label, "group")), "text": text_value})
        notes = [t for t in (_text(n) for n in _children(node, "free_text")) if t]
        instances.append({
            "id": _text(_child(node, "ID")) or str(i + 1),
            "start": round(start, 3), "end": round(end, 3), "code": code, "labels": labels, "note": " · ".join(notes),
        })
    if not instances:
        raise SportscodeError("Nessuna clip leggibile: alle clip mancano codice, inizio o fine")
    instances.sort(key=lambda x: (x["start"], x["end"]))

    rows: list[dict[str, str]] = []
    seen: set[str] = set()
    rows_el = _child(root, "ROWS")
    for row in _children(rows_el, "row") if rows_el is not None else []:
        code = _text(_child(row, "code"))
        if code and code not in seen:
            seen.add(code)
            rows.append({"code": code, "color": _color(row)})
    return {"instances": instances, "rows": rows, "skipped": skipped}


def parse_file(path: Path) -> dict[str, Any]:
    path = path.expanduser()
    if not path.is_file():
        raise SportscodeError(f"File non trovato: {path}")
    if path.stat().st_size > MAX_BYTES:
        raise SportscodeError("File troppo grande per una timeline di Sportscode (oltre 50 MB)")
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise SportscodeError(f"File non leggibile: {exc}") from exc
    return parse(data) | {"file": path.name}
