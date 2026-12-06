"""Builds the reference set ("banco") for tuning the AI proposals on more than one match.

    engine/.venv/bin/python scripts/eval/banco_prepara.py [--ruolo <id progetto>=taratura|verifica …]

Goes through every match in $TRAMA_MATCH_HOME/progetti with a whole-match video (part ALTRO) and a finished
pre-analysis, and writes for each one $TRAMA_MATCH_HOME/banco/<progetto>/:
- gara.json: name, video, path of the pre-analysis, kickoff, start of the 2nd half, team map, analysed team;
- espn.json: ESPN's shots and stoppages on the video's clock, when the match is linked to ESPN (without texts; shots
  with their outcome and type read from the commentary, see espn_reference.shot_class);
- decisioni.json: the analyst's tags on that video, with only what the figures need (type, times, origin,
  status, what the AI proposed): notes, players and free labels never leave the project.
Then banco.json lists the matches with their role: "taratura" (rules are tuned on it) or "verifica" (a rule
change must hold there too). Roles already chosen are kept; a new match with ESPN goes to "taratura" only if
there is none yet, everything else to "verifica". Re-run it after new analyses or decisions: it only reads the
projects. banco.ts measures the proposals on the whole set.
"""

from __future__ import annotations

import json
import os
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / "engine"))
# Like start.sh: the data are in the Dati folder next to the program, when there is one.
if "TRAMA_MATCH_HOME" not in os.environ and (HERE.parents[2] / "Dati").is_dir():
    os.environ["TRAMA_MATCH_HOME"] = str(HERE.parents[2] / "Dati")

from decisions_dump import _read  # noqa: E402
from espn_reference import NoReference, reference  # noqa: E402
from trama_match.config import load_settings  # noqa: E402

ROLES = ("taratura", "verifica")


def _match(project_dir: Path) -> dict | None:
    """What banco.ts needs about one project, or None when it has no whole-match video with a finished analysis."""
    db = project_dir / "project.db"
    if not db.is_file():
        return None
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        project = con.execute("select * from project limit 1").fetchone()
        rows = con.execute(
            "select v.id, v.kickoff_offset, v.second_half, a.team_map from video v join analysis a on a.video_id = v.id "
            "where v.part = 'ALTRO' and a.status = 'done'").fetchall()
    except sqlite3.DatabaseError:
        return None
    finally:
        con.close()
    if not project or len(rows) != 1:
        return None
    video = rows[0]
    analysis = project_dir / "cache" / "analysis" / f"{video['id']}.json.gz"
    if not analysis.is_file() or video["second_half"] is None:
        return None
    return {
        "project": project_dir.name,
        "name": project["name"],
        "video": video["id"],
        "analysis": str(analysis),
        "kickoff": video["kickoff_offset"],
        "second_half": video["second_half"],
        "team_map": json.loads(video["team_map"] or "{}"),
        "analysis_team": project["analysis_team"] or "",
    }


def main(argv: list[str]) -> int:
    chosen: dict[str, str] = {}
    args = list(argv)
    while args:
        if args[0] == "--ruolo" and len(args) > 1 and "=" in args[1]:
            pid, role = args[1].split("=", 1)
            if role not in ROLES:
                print(f"Ruolo sconosciuto «{role}»: usa taratura o verifica.", file=sys.stderr)
                return 2
            chosen[pid] = role
            args = args[2:]
        else:
            print(__doc__, file=sys.stderr)
            return 2

    home = load_settings().home
    out = home / "banco"
    out.mkdir(exist_ok=True)
    listing = out / "banco.json"
    before = {m["project"]: m.get("role") for m in json.loads(listing.read_text(encoding="utf-8"))["matches"]} if listing.is_file() else {}

    found = []
    for project_dir in sorted((home / "progetti").iterdir()):
        match = _match(project_dir) if project_dir.is_dir() else None
        if not match:
            continue
        folder = out / match["project"]
        folder.mkdir(exist_ok=True)
        try:
            # Never the commentary's text (players' names): only what the figures need.
            espn = [{k: r[k] for k in ("kind", "side", "t", "outcome", "how") if k in r} for r in reference(str(project_dir / "project.db"))]
        except (NoReference, OSError, ValueError) as exc:
            espn = None
            why = str(exc)
        if espn is not None:
            (folder / "espn.json").write_text(json.dumps(espn, indent=0), encoding="utf-8")
        else:
            (folder / "espn.json").unlink(missing_ok=True)
        decided = _read(project_dir / "project.db", {})
        events = [e for e in decided["events"] if e["video_id"] == match["video"]]
        (folder / "decisioni.json").write_text(json.dumps(events, indent=0), encoding="utf-8")
        match["espn"] = espn is not None
        match["reviewed"] = sum(1 for e in events if e["origin"] == "ai" and e["status"] != "proposed")
        match["manual"] = sum(1 for e in events if e["origin"] == "manual" and e["status"] == "confirmed")
        (folder / "gara.json").write_text(json.dumps(match, indent=1, ensure_ascii=False), encoding="utf-8")
        found.append(match)
        source = "ESPN" if espn is not None else f"senza ESPN: {why}"
        print(f"{match['name']}: {source}, {match['reviewed']} proposte decise, {match['manual']} tag a mano")

    listed = []
    for m in found:
        role = chosen.get(m["project"]) or before.get(m["project"])
        if role not in ROLES:
            role = "taratura" if m["espn"] and not any(x["role"] == "taratura" for x in listed) else "verifica"
        listed.append({"project": m["project"], "name": m["name"], "role": role})
    listing.write_text(json.dumps({"version": 1, "matches": listed}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\n{len(listed)} gare nel banco → {listing}")
    for m in listed:
        print(f"  {m['role']:<9} {m['name']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
