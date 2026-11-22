"""Dumps the three open Metrica matches (tracking + events) for scripts/eval/rules.ts.

    engine/.venv/bin/python scripts/eval/metrica_matches.py <cartella di uscita> [1 2 3]

Downloads the sample data (Internet the first time, then the copy in <cartella>/raw) and writes, for each
match N, <cartella>/metricaN/:
- analysis.json.gz: the analysis document the app makes from the tracking (external/load.py + convert.py:
  5 samples a second, 105×68 m, one video for the whole match, 2nd half from the end of the 1st + 10 s);
- events.json: {second_half, team_map, events: [{t, end, team, type, sub, x, y, end_x, end_y}]}: every raw
  Metrica event (type and subtype as Metrica writes them, e.g. "BALL LOST" / "CROSS-INTERCEPTION"), on the
  video's clock and in the document's coordinates (home attacks right in the 1st half, then the teams change ends).

Matches 1 and 2 come as CSV, match 3 as EPTS + JSON: the events are read here from the raw files (kloppy keeps
neither the failed crosses nor the end of each event), and placed on the tracking by checking where the ball is.
"""

from __future__ import annotations

import csv
import gzip
import json
import math
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.external import convert  # noqa: E402
from trama_match.external.load import _read, _seconds, load  # noqa: E402

BASE = "https://raw.githubusercontent.com/metrica-sports/sample-data/master/data/"
HALF_TIME_GAP_S = 10.0   # as external/samples.py
FILES = {
    1: {"home": "Sample_Game_1/Sample_Game_1_RawTrackingData_Home_Team.csv",
        "away": "Sample_Game_1/Sample_Game_1_RawTrackingData_Away_Team.csv",
        "events": "Sample_Game_1/Sample_Game_1_RawEventsData.csv"},
    2: {"home": "Sample_Game_2/Sample_Game_2_RawTrackingData_Home_Team.csv",
        "away": "Sample_Game_2/Sample_Game_2_RawTrackingData_Away_Team.csv",
        "events": "Sample_Game_2/Sample_Game_2_RawEventsData.csv"},
    3: {"metadata": "Sample_Game_3/Sample_Game_3_metadata.xml",
        "tracking": "Sample_Game_3/Sample_Game_3_tracking.txt",
        "events": "Sample_Game_3/Sample_Game_3_events.json"},
}


def download(n: int, raw: Path) -> dict[str, Path]:
    out = {}
    for role, rel in FILES[n].items():
        path = raw / rel.rsplit("/", 1)[-1]
        if not path.is_file() or path.stat().st_size == 0:
            raw.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(path.suffix + ".part")
            with urllib.request.urlopen(BASE + rel, timeout=300) as r, open(tmp, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
            tmp.replace(path)
        out[role] = path
    return out


def num(v) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) else f


def raw_events(n: int, path: Path) -> list[dict]:
    """Raw events: period, absolute start/end time (s), team, type, subtype, positions 0..1 (Metrica's frame)."""
    rows = []
    if n == 3:
        for e in json.loads(path.read_text())["data"]:
            st = e["subtypes"]
            names = [st["name"]] if isinstance(st, dict) else [s["name"] for s in st] if isinstance(st, list) else []
            rows.append({"period": e["period"], "t": e["start"]["time"], "end": e["end"]["time"],
                         "team": "home" if e["team"]["id"] == "FIFATMA" else "away",
                         "type": e["type"]["name"], "sub": "-".join(names),
                         "x": num(e["start"]["x"]), "y": num(e["start"]["y"]), "ex": num(e["end"]["x"]), "ey": num(e["end"]["y"])})
    else:
        with open(path, newline="") as f:
            for r in csv.DictReader(f):
                rows.append({"period": int(r["Period"]), "t": float(r["Start Time [s]"]), "end": float(r["End Time [s]"]),
                             "team": r["Team"].lower(), "type": r["Type"], "sub": r["Subtype"] or "",
                             "x": num(r["Start X"]), "y": num(r["Start Y"]), "ex": num(r["End X"]), "ey": num(r["End Y"])})
    return rows


def main(out_dir: str, which: list[int]) -> None:
    out = Path(out_dir)
    for n in which:
        files = download(n, out / "raw")
        provider = "metrica_epts" if n == 3 else "metrica_csv"
        track_files = {k: v for k, v in files.items() if k != "events"}
        match = load(provider, track_files)
        tracking, _ = _read(provider, track_files)
        period_start = {p.id: _seconds(p.start_timestamp) for p in tracking.metadata.periods}
        lengths = {p: max(f.t for f in match.frames if f.period == p) for p in (1, 2)}
        second = round(lengths[1] + HALF_TIME_GAP_S, 2)
        starts = {1: ("v", 0.0), 2: ("v", second)}
        doc = convert.analysis_documents(match, starts)["v"]
        folder = out / f"metrica{n}"
        folder.mkdir(parents=True, exist_ok=True)
        with gzip.open(folder / "analysis.json.gz", "wt") as f:
            json.dump(doc, f)

        events = [e for e in raw_events(n, files["events"]) if e["period"] in starts]
        ball = {(f.period, round(f.t * 5)): f.ball for f in match.frames if f.ball}
        rows = []
        for period in (1, 2):
            evs = [e for e in events if e["period"] == period]
            # How does the document show this period: as Metrica wrote it, or mirrored along x, y or both (kloppy's
            # CSV reader counts y from the other side)? Whichever puts the passes on the ball.
            flips = [(fx, fy) for fx in (False, True) for fy in (False, True)]
            err = {k: [] for k in flips}
            for e in evs:
                b = ball.get((period, round((e["t"] - period_start[period]) * 5)))
                if e["type"] != "PASS" or e["x"] is None or b is None:
                    continue
                for fx, fy in flips:
                    x = 1 - e["x"] if fx else e["x"]
                    y = 1 - e["y"] if fy else e["y"]
                    err[(fx, fy)].append(math.hypot(x * 105 - b[0], y * 68 - b[1]))
            med = {k: sorted(v)[len(v) // 2] for k, v in err.items()}
            flip = min(flips, key=lambda k: med[k])
            print(f"  partita {n}, tempo {period}: specchio x={flip[0]} y={flip[1]}, palla a {med[flip]:.1f} m dagli eventi (mediana, {len(err[flip])} passaggi)")
            for e in evs:
                def xy(x, y):
                    if x is None or y is None:
                        return None, None
                    x = 1 - x if flip[0] else x
                    y = 1 - y if flip[1] else y
                    return round(x * 105, 2), round(y * 68, 2)
                x, y = xy(e["x"], e["y"])
                ex, ey = xy(e["ex"], e["ey"])
                base = starts[period][1] - period_start[period]
                rows.append({"t": round(base + e["t"], 2), "end": round(base + max(e["end"], e["t"]), 2), "team": e["team"],
                             "type": e["type"], "sub": e["sub"], "x": x, "y": y, "end_x": ex, "end_y": ey})
        rows.sort(key=lambda r: r["t"])
        (folder / "events.json").write_text(json.dumps({"second_half": second, "team_map": convert.team_map(match), "events": rows}))
        print(f"partita {n}: {len(doc['samples'])} campioni, {len(rows)} eventi, 2° tempo da {second:.1f} s → {folder}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], [int(a) for a in sys.argv[2:]] or [1, 2, 3])
