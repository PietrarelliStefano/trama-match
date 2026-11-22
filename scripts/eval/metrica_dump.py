"""Dumps the app's Metrica sample (Sample_Game_3) for scripts/eval/patterns.ts.

    engine/.venv/bin/python scripts/eval/metrica_dump.py <cartella di uscita>

Downloads the sample (Internet, or the copy already in $MATCHMIND_HOME/dati-aperti) and writes:
- analysis.json.gz: the analysis document the app makes from it (external/convert.py, one video for the
  whole match: 1st half from 0 s, 2nd half from the end of the 1st + 10 s, as samples.create_sample_project);
- events.json: {second_half, team_map, events: [{t, team, type, result, set_piece, x, y, end_x, end_y}]},
  every Metrica event on the same clock and in the same coordinates (105×68 m, home attacks right in the 1st half).
"""

from __future__ import annotations

import gzip
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.external import convert, samples  # noqa: E402
from trama_match.external.load import _read, _seconds, _xy, load  # noqa: E402


def main(out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    home = Path(os.environ.get("MATCHMIND_HOME", Path.home() / "MatchMind")).expanduser()
    files = samples.download("metrica3", home)
    match = load("metrica_epts", files)
    lengths = {p: max(f.t for f in match.frames if f.period == p) for p in (1, 2)}
    second = lengths[1] + samples.HALF_TIME_GAP_S
    starts = {1: ("v", 0.0), 2: ("v", second)}
    doc = convert.analysis_documents(match, starts)["v"]
    with gzip.open(out / "analysis.json.gz", "wt") as f:
        json.dump(doc, f)
    _, events = _read("metrica_epts", files)
    rows = []
    for ev in events.records:
        if ev.period.id not in starts:
            continue
        side = ev.team.ground.value if ev.team is not None else None
        quals = getattr(ev, "qualifiers", None) or []
        set_piece = next((q.value.name for q in quals if type(q).__name__ == "SetPieceQualifier"), None)
        xy = _xy(ev.coordinates) if getattr(ev, "coordinates", None) is not None else None
        end = getattr(ev, "receiver_coordinates", None) or getattr(ev, "end_coordinates", None)
        exy = _xy(end) if end is not None else None
        rows.append({
            "t": round(starts[ev.period.id][1] + _seconds(ev.timestamp), 2), "team": side,
            "type": ev.event_type.name, "result": ev.result.name if getattr(ev, "result", None) is not None else "",
            "set_piece": set_piece, "x": xy[0] if xy else None, "y": xy[1] if xy else None,
            "end_x": exy[0] if exy else None, "end_y": exy[1] if exy else None,
        })
    rows.sort(key=lambda r: r["t"])
    (out / "events.json").write_text(json.dumps({"second_half": second, "team_map": convert.team_map(match), "events": rows}))
    print(f"{len(doc['samples'])} campioni, {len(rows)} eventi, 2° tempo da {second:.1f} s → {out}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
