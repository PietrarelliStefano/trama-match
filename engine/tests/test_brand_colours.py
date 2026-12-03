"""The engine's copy of the suite colours (trama_match/brand.py) must match vendor/trama/tokens.ts."""

from __future__ import annotations

import re
from pathlib import Path

from trama_match import brand

TOKENS = Path(__file__).resolve().parents[2] / "vendor" / "trama" / "tokens.ts"


def _block(text: str, start: str) -> str:
    """The body of the object literal that opens at `start` (braces balanced)."""
    i = text.index("{", text.index(start))
    depth = 0
    for j in range(i, len(text)):
        if text[j] == "{":
            depth += 1
        elif text[j] == "}":
            depth -= 1
            if depth == 0:
                return text[i + 1 : j]
    raise AssertionError(f"{start} not closed")


def _value(path: str, key: str) -> str:
    text = TOKENS.read_text(encoding="utf-8")
    top, *inner = path.split(".")
    body = _block(text, f"export const {top} = ")
    for name in inner:
        body = _block(body, f"{name}: ")
    # Only the object's own keys: nested objects are cut out first.
    while re.search(r"\{[^{}]*\}", body):
        body = re.sub(r"\{[^{}]*\}", "", body)
    m = re.search(rf"^\s*{key}: (\"[^\"]+\"|[\d.]+),", body, re.M)
    assert m, f"{path}.{key} missing in tokens.ts"
    return m.group(1).strip('"')


def test_brand_colours_match_the_vendored_tokens():
    for name, (path, key) in brand.SOURCES.items():
        expected = _value(path, key)
        actual = getattr(brand, name)
        if isinstance(actual, float):
            assert actual == float(expected), name
        else:
            assert actual.upper() == expected.upper(), f"{name}: {actual} != {path}.{key} {expected}"
