"""Tracking and event data from outside providers (or open datasets), for post-match analysis.

Files are read with kloppy, which knows the common formats (Metrica, SkillCorner,
StatsBomb, Sportec/DFL, TRACAB, Second Spectrum, Wyscout, Opta…), and turned into
Trama Match's own forms:

- the tracking becomes an analysis document like the one the AI pre-analysis
  writes (same samples at 5 per second, positions in metres on 105×68), so the
  2D view, heat maps, proposals and quality figures work on it unchanged;
- the events become tags (neutral, `origin: "import"`), placed on the video by
  the kickoff marks of the Gara page.
"""

from .model import ExtEvent, ExtFrame, ExtMatch, ExtPlayer  # noqa: F401
