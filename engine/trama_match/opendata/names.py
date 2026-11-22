"""Matching team names across sources and the analyst's own spelling.

football-data.co.uk, Understat and the names typed in Trama Match differ
("Bayern Monaco", "Bayern Munich", "FC Bayern München"): names are compared
after normalising accents, club prefixes and a few Italian exonyms.
"""

from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher

# Words that do not identify a club.
NOISE = {"fc", "ac", "as", "ss", "us", "sc", "cf", "afc", "ssc", "acf", "calcio", "club", "de", "di", "fk", "sv", "vfb", "vfl", "rc", "cd", "ud", "sd", "ogc", "stade", "1"}

# Spellings that share no letters with the others (Italian names, abbreviations).
ALIASES = {
    "bayern monaco": "bayern munich",
    "fc bayern munchen": "bayern munich",
    "bayern munchen": "bayern munich",
    "borussia dortmund": "dortmund",
    "borussia monchengladbach": "monchengladbach",
    "m gladbach": "monchengladbach",
    "inter milan": "inter",
    "internazionale": "inter",
    "ac milan": "milan",
    "manchester united": "man united",
    "manchester city": "man city",
    "siviglia": "sevilla",
    "atletico madrid": "ath madrid",
    "atletico": "ath madrid",
    "athletic club": "ath bilbao",
    "athletic bilbao": "ath bilbao",
    "real sociedad": "sociedad",
    "paris saint germain": "paris sg",
    "psg": "paris sg",
    "marsiglia": "marseille",
    "nizza": "nice",
    "lione": "lyon",
    "colonia": "fc koln",
    "cologne": "fc koln",
    "fc cologne": "fc koln",
    "rasenballsport leipzig": "rb leipzig",
    "lipsia": "rb leipzig",
    "borussia m gladbach": "monchengladbach",
    "mainz 05": "mainz",
    "werder brema": "werder bremen",
    "amburgo": "hamburg",
    "hamburger sv": "hamburg",
    "koln": "fc koln",
    "eintracht francoforte": "ein frankfurt",
    "eintracht frankfurt": "ein frankfurt",
    "bayer leverkusen": "leverkusen",
    "tottenham hotspur": "tottenham",
    "wolverhampton wanderers": "wolves",
    "newcastle united": "newcastle",
    "west ham united": "west ham",
    "nottingham forest": "nott m forest",
    "hellas verona": "verona",
}


def normalise(name: str) -> str:
    text = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    text = re.sub(r"[^a-z0-9 ]+", " ", text)
    text = " ".join(text.split())
    if text in ALIASES:
        return ALIASES[text]
    words = [w for w in text.split() if w not in NOISE]
    short = " ".join(words) or text
    return ALIASES.get(short, short)


def similarity(a: str, b: str) -> float:
    na, nb = normalise(a), normalise(b)
    if na == nb:
        return 1.0
    ta, tb = set(na.split()), set(nb.split())
    overlap = len(ta & tb) / max(1, min(len(ta), len(tb)))
    return max(SequenceMatcher(None, na, nb).ratio(), 0.9 * overlap)


def best_match(name: str, candidates: list[str], threshold: float = 0.72) -> str | None:
    scored = sorted(((similarity(name, c), c) for c in candidates), reverse=True)
    return scored[0][1] if scored and scored[0][0] >= threshold else None
