"""A team's recent matches from the open sources, joined by date."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from . import LEAGUES, SourceError, football_data, understat
from .names import best_match


def recent(league: str, start: int, team: str, cache_dir: Path, n: int = 5, before: str | None = None) -> dict[str, Any]:
    """The team's last `n` matches with results, statistics and (when available) xG and PPDA.

    `team` is a football-data.co.uk name (see `teams`). Problems with a source
    are reported in `warnings`, never raised, except when no results exist at all.
    """
    if league not in LEAGUES:
        raise KeyError(league)
    warnings: list[str] = []
    all_matches, cached = football_data.matches(league, start, cache_dir)
    if cached:
        warnings.append("Risultati letti dall'ultima copia scaricata (nessuna connessione o dati recenti già presenti).")
    rows = football_data.last_matches(all_matches, team, n, before)
    xg_team = None
    try:
        xg, _ = understat.league_data(league, start, cache_dir)
        xg_team = best_match(team, list(xg))
        if xg_team is None:
            warnings.append(f"xG: squadra «{team}» non trovata su Understat.")
        else:
            by_date = {r["date"]: r for r in xg[xg_team]}
            for row in rows:
                u = by_date.get(row["date"])
                if u:
                    row["xg"], row["xga"], row["ppda"] = u["xg"], u["xga"], u["ppda"]
    except SourceError:
        warnings.append("xG e PPDA non disponibili: Understat non raggiungibile (serve Internet la prima volta).")
    except (ValueError, KeyError):
        warnings.append("xG e PPDA non disponibili: il sito Understat ha cambiato formato.")
    return {
        "league": league,
        "season": f"{start}/{(start + 1) % 100:02d}",
        "team": team,
        "understat_team": xg_team,
        "matches": rows,
        "warnings": warnings,
        "sources": ["football-data.co.uk"] + (["understat.com"] if xg_team else []),
    }


def teams(league: str, start: int, cache_dir: Path) -> list[str]:
    all_matches, _ = football_data.matches(league, start, cache_dir)
    return football_data.teams(all_matches)
