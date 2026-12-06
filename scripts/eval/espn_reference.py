"""Reference for tuning the AI proposals: ESPN's events of a match, placed on the video's clock.

    engine/.venv/bin/python scripts/eval/espn_reference.py <progetto>/project.db riferimento.json

Reads the ESPN match linked to the project (Gara → ESPN), and the kickoff and 2nd-half marks
of its whole-match video (part ALTRO). Writes a JSON list of {kind, side, t, text}:
- shots: gol, tiro_porta, tiro_fuori, tiro_respinto (from match_events, seconds placed on the video);
- stoppages from the commentary: fallo, punizione, fuorigioco, cambio, ritardo, gol, corner,
  cartellino, var — play was certainly stopped around them (ESPN times are good to ±15-30 s).
Needs Internet (ESPN), or the match already in the opendata cache of $TRAMA_MATCH_HOME.
"""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.opendata import espn  # noqa: E402

STOPS = (("Foul by", "fallo"), ("wins a free kick", "punizione"), ("Offside", "fuorigioco"), ("Substitution", "cambio"),
         ("Delay in match", "ritardo"), ("Goal!", "gol"), ("Corner", "corner"), ("card", "cartellino"), ("VAR", "var"))


def shot_class(text: str, kind: str) -> dict[str, str]:
    """How ESPN's commentary describes a shot: outcome (porta, fuori, alto, respinto) and type (piede, testa, rigore,
    punizione). Only the English words ESPN uses for every match; names are never kept."""
    t = text.lower()
    if kind == "tiro_respinto" or "is blocked" in t:
        outcome = "respinto"
    elif kind in ("gol", "tiro_porta"):
        outcome = "porta"
    elif "too high" in t or "high and wide" in t or "over the bar" in t:
        outcome = "alto"
    else:
        outcome = "fuori"
    if "penalty" in t:
        how = "rigore"
    elif "free kick" in t:
        how = "punizione"
    elif "header" in t:
        how = "testa"
    else:
        how = "piede"
    return {"outcome": outcome, "how": how}


class NoReference(Exception):
    """The match cannot give an ESPN reference; the message is for the analyst."""


def reference(db: str) -> list[dict]:
    """ESPN's shots and stoppages of the project's match, in seconds of its whole-match video."""
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    project = con.execute("select espn_league, espn_event from project").fetchone()
    if not project or not project["espn_event"]:
        raise NoReference("La gara non è collegata a una partita ESPN (Gara → ESPN).")
    videos = con.execute("select id, part, kickoff_offset, second_half from video where part = 'ALTRO'").fetchall()
    if len(videos) != 1 or videos[0]["kickoff_offset"] is None or videos[0]["second_half"] is None:
        raise NoReference("Serve un solo video della partita intera (parte Altro) con calcio d'inizio e inizio del 2° tempo.")
    starts = {1: videos[0]["kickoff_offset"], 2: videos[0]["second_half"]}
    from trama_match.config import load_settings

    cache = load_settings().home / "cache" / "opendata"
    cache.mkdir(parents=True, exist_ok=True)
    doc = espn.summary(project["espn_league"], project["espn_event"], cache)

    rows = []
    for e in espn.match_events(doc, espn.home_team(doc)):
        if e["period"] in starts and e["kind"] in ("gol", "tiro_porta", "tiro_fuori", "tiro_respinto"):
            rows.append({"kind": e["kind"], "side": e["side"], "t": round(starts[e["period"]] + e["seconds"], 1), "text": e["text"],
                         **shot_class(e["text"], e["kind"])})
    home = espn.home_team(doc)
    for c in doc.get("commentary", []):
        play = c.get("play") or {}
        period = (play.get("period") or {}).get("number")
        clock = (c.get("time") or {}).get("value")
        text = c.get("text", "")
        kind = next((k for key, k in STOPS if key in text), None)
        if period not in starts or clock is None or not kind:
            continue
        # The commentary clock runs from the match start: the 2nd half starts at 45'.
        team = (play.get("team") or {}).get("displayName")
        rows.append({"kind": "stop:" + kind, "side": "" if not team else ("home" if team == home["name"] else "away"),
                     "t": round(starts[period] + clock - (2700 if period == 2 else 0), 1), "text": text})
    rows.sort(key=lambda r: r["t"])
    return rows


def main(db: str, out: str) -> None:
    try:
        rows = reference(db)
    except NoReference as exc:
        sys.exit(str(exc))
    Path(out).write_text(json.dumps(rows, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"{sum(1 for r in rows if not r['kind'].startswith('stop:'))} tiri e gol, "
          f"{sum(1 for r in rows if r['kind'].startswith('stop:'))} interruzioni → {out}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
