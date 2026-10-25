"""xG, xG against and PPDA per match from understat.com.

Understat has no official API. Its league data is read either from the JSON
endpoint the site itself loads, or (older layout) from the `teamsData`
variable embedded in the league page. If both fail the report simply goes
without xG, saying so.
"""

from __future__ import annotations

import codecs
import json
import re
from pathlib import Path
from typing import Any

from . import LEAGUES, SourceError, fetch

BASE = "https://understat.com"


def _teams_from_html(html: str) -> dict[str, Any]:
    m = re.search(r"var\s+teamsData\s*=\s*JSON\.parse\('(.+?)'\)", html, re.S)
    if not m:
        raise SourceError("Understat: dati delle squadre non trovati nella pagina")
    return json.loads(codecs.decode(m.group(1), "unicode_escape"))


def parse(data: bytes) -> dict[str, list[dict[str, Any]]]:
    """Team name -> its matches: date, venue, xG, xGA, PPDA (own pressing), deep completions."""
    text = data.decode("utf-8", errors="replace").strip()
    if text.startswith("{"):
        raw = json.loads(text)
        teams = raw.get("teams", raw)
    else:
        teams = _teams_from_html(text)
    out: dict[str, list[dict[str, Any]]] = {}
    for team in teams.values():
        rows = []
        for h in team.get("history", []):
            ppda = h.get("ppda") or {}
            rows.append({
                "date": str(h.get("date", ""))[:10],
                "venue": "casa" if h.get("h_a") == "h" else "trasferta",
                "xg": round(float(h.get("xG", 0)), 2),
                "xga": round(float(h.get("xGA", 0)), 2),
                "ppda": round(ppda["att"] / ppda["def"], 1) if ppda.get("def") else None,
                "deep": h.get("deep"),
            })
        out[team["title"]] = rows
    return out


def league_data(league: str, start: int, cache_dir: Path) -> tuple[dict[str, list[dict[str, Any]]], bool]:
    slug = LEAGUES[league].understat
    cache = cache_dir / f"understat_{slug}_{start}"
    try:
        # The endpoint the league page itself calls: it answers only to the page's own requests.
        page = f"{BASE}/league/{slug}/{start}"
        xhr = {"X-Requested-With": "XMLHttpRequest", "Referer": page}
        data, cached = fetch(f"{BASE}/getLeagueData/{slug}/{start}", cache.with_suffix(".json"), headers=xhr)
        return parse(data), cached
    except (SourceError, ValueError, KeyError):
        data, cached = fetch(f"{BASE}/league/{slug}/{start}", cache.with_suffix(".html"))
        return parse(data), cached
