"""Colours of the Trama suite for what the engine draws (the PDF report), copied from `vendor/trama/tokens.ts`.

The engine cannot read the TypeScript tokens at run time (it ships without `vendor/`), so the values are written here
once and `tests/test_brand.py` checks them against the vendored file after every `pnpm sync:match`.
"""

from __future__ import annotations

# `ui.light`: the paper of the analyst (identity 3.0, BRAND §13), its ink and quieter ink.
PAPER_INK = "#1D1C19"
PAPER_MUTED = "#5B574E"
PAPER_RULE = "#CFC8B8"

# `card`: the graphite of the export frame (BRAND e1), used for the cover and the page header.
CARD_BASE = "#111213"
CARD_BAR = "#1F2023"
CARD_TITLE = "#F2F6FA"
CARD_EYEBROW = "#9FB0C2"
CARD_BODY = "#B4BFCC"
CARD_FAINT = "#7A8A9C"
CARD_PHASE_BLOCK = "#F2F4F6"
CARD_PHASE_INK = "#0F1215"

# `field.trama`: the Trama pitch (BRAND §13).
PITCH_GRASS = "#14281A"
PITCH_LINE = "#899589"
PITCH_LINE_WEIGHT = 0.7
PITCH_TEAM_B = "#D9502C"

# `field.paper`.
PAPER = "#FFFFFF"

# Where each constant comes from in tokens.ts: (object, key).
SOURCES: dict[str, tuple[str, str]] = {
    "PAPER_INK": ("ui.light", "text"),
    "PAPER_MUTED": ("ui.light", "textMuted"),
    "PAPER_RULE": ("ui.light", "line"),
    "CARD_BASE": ("card", "base"),
    "CARD_BAR": ("card", "bar"),
    "CARD_TITLE": ("card", "title"),
    "CARD_EYEBROW": ("card", "eyebrow"),
    "CARD_BODY": ("card", "body"),
    "CARD_FAINT": ("card", "faint"),
    "CARD_PHASE_BLOCK": ("card", "phaseBlock"),
    "CARD_PHASE_INK": ("card", "phaseInk"),
    "PITCH_GRASS": ("field.trama", "grass"),
    "PITCH_LINE": ("field.trama", "line"),
    "PITCH_LINE_WEIGHT": ("field.trama", "lineWeight"),
    "PITCH_TEAM_B": ("field.trama", "teamB"),
    "PAPER": ("field", "paper"),
}
