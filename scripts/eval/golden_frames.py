"""Estrae il «set d'oro»: circa 200 fotogrammi di una gara già pre-analizzata, con ciò che il modello ha visto
(riquadri, pallone, calibrazione), da correggere a mano in CVAT o Label Studio e poi misurare con golden_score.py.

    engine/.venv/bin/python scripts/eval/golden_frames.py <Dati/progetti/<gara>> [video=<id>] [n=200] [uscita=<cartella>] [seme=1]

Legge `project.db` (percorso del video, calcio d'inizio, gara ESPN), `cache/analysis/<video>.json.gz` e il video.
Non scrive nulla nella gara: solo nella cartella di uscita (predefinita: `set_oro` accanto alla cartella della gara).
I fotogrammi sono letti come li legge la pre-analisi (`read_frames`, dall'inizio del video: con `ffmpeg -ss` non
sarebbero gli stessi), quindi lo script scorre tutto il video: qualche minuto.

Scelta dei fotogrammi (docs/ANALISI_UX_ALGORITMO.md, parte 4), solo tra le inquadrature analizzabili:
- 40% a caso;
- 20% entro ±3 s da tiri e corner della cronaca ESPN (se la gara è collegata e la cronaca è in cache o scaricabile);
- 20% con meno di 16 persone viste o senza pallone;
- 10% subito dopo uno stacco o durante una panoramica veloce;
- 10% con calibrazione di qualità bassa (solo punti, portata dalla camera, punteggio basso).
Le quote senza candidati passano al gruppo «a caso». Due fotogrammi scelti distano almeno 1 s.

Scrive:
- `fotogrammi/<n>_<secondi>.png` (1280×720, come li vede la pre-analisi);
- `set_oro.json`: per ogni fotogramma perché è stato scelto, i riquadri del modello in pixel con tipo, squadra (0/1 =
  colore di maglia, non la squadra vera), traccia e fiducia, il pallone, l'omografia immagine → campo e i 29 punti
  del campo dove il modello li mette (`pitch_points`: [indice, x, y]);
- `coco_riquadri.json`: gli stessi riquadri in formato COCO (CVAT: «COCO 1.0»; Label Studio: importabile dopo
  conversione), categorie giocatore_0, giocatore_1, giocatore_ignoto, portiere_0, portiere_1, portiere_ignoto, arbitro, pallone;
- `coco_campo.json`: i punti del campo come «COCO Keypoints 1.0» (categoria `campo`, 29 punti, nomi `p00`…`p28`
  nell'ordine di `vision/pitch.py`), per correggere la calibrazione spostando i punti sulle intersezioni vere.
"""

from __future__ import annotations

import gzip
import json
import random
import sqlite3
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision.frames import read_frames  # noqa: E402
from trama_match.vision.pitch import VERTICES  # noqa: E402

W, H = 1280, 720
ANALYSABLE = ("campo_largo", "campo_medio")
MIX = (("caso", 0.40), ("espn", 0.20), ("poche_persone_o_senza_palla", 0.20), ("stacco_o_panoramica", 0.10), ("calibrazione_debole", 0.10))
KINDS = ("giocatore", "portiere", "arbitro")
CATEGORIES = ["giocatore_0", "giocatore_1", "giocatore_ignoto", "portiere_0", "portiere_1", "portiere_ignoto", "arbitro", "pallone"]
MIN_GAP_S = 1.0
FAST_PAN_PX = 40.0   # movement of the picture between two samples (0.2 s) that counts as a fast pan


def category(kind: int, team: int) -> str:
    if kind == 2 or team == -3:
        return "arbitro"
    return f"{KINDS[kind] if kind in (0, 1) else 'giocatore'}_{team if team in (0, 1) else 'ignoto'}"


def pan_px(a: dict[str, Any], b: dict[str, Any]) -> float | None:
    """How far the picture moved between two calibrated samples: where the pitch point under the centre of a went."""
    if "H" not in a or "H" not in b:
        return None
    Ha, Hb = np.array(a["H"]).reshape(3, 3), np.array(b["H"]).reshape(3, 3)
    p = Ha @ np.array([W / 2, H * 0.6, 1.0])
    try:
        q = np.linalg.inv(Hb) @ p
    except np.linalg.LinAlgError:
        return None
    if abs(q[2]) < 1e-9:
        return None
    return float(np.hypot(q[0] / q[2] - W / 2, q[1] / q[2] - H * 0.6))


def candidates(doc: dict[str, Any], event_times: list[float]) -> dict[str, list[int]]:
    samples = doc["samples"]
    usable = [i for i, s in enumerate(samples) if s["shot"] in ANALYSABLE]
    out: dict[str, list[int]] = {name: [] for name, _ in MIX}
    out["caso"] = usable
    times = np.array([s["t"] for s in samples])
    for t in event_times:
        lo, hi = np.searchsorted(times, t - 3), np.searchsorted(times, t + 3, side="right")
        out["espn"] += [i for i in range(lo, hi) if samples[i]["shot"] in ANALYSABLE]
    last_cut = -1e9
    for i in usable:
        s = samples[i]
        people = sum(1 for o in s["objs"] if o[1] != 2)
        if people < 16 or not s["ball"]:
            out["poche_persone_o_senza_palla"].append(i)
        if "H" not in s or s.get("cs") in ("k", "p", "b", "r") or s.get("q", 0) < 0.3 or s.get("back"):
            out["calibrazione_debole"].append(i)
    for i, s in enumerate(samples):
        if s["cut"]:
            last_cut = s["t"]
        if s["shot"] not in ANALYSABLE:
            continue
        moved = pan_px(samples[i - 1], s) if i and not s["cut"] else None
        if 0 < s["t"] - last_cut <= 1.0 or (i and s["cut"]) or (moved is not None and moved >= FAST_PAN_PX):
            out["stacco_o_panoramica"].append(i)
    return out


def choose(doc: dict[str, Any], event_times: list[float], n: int, seed: int) -> list[tuple[int, str]]:
    """[(sample index, reason)] in order of time."""
    r = random.Random(seed)
    pools = candidates(doc, event_times)
    samples = doc["samples"]
    chosen: dict[int, str] = {}
    taken: list[float] = []

    def free(i: int) -> bool:
        return i not in chosen and all(abs(samples[i]["t"] - t) >= MIN_GAP_S for t in taken)

    def take(name: str, quota: int) -> int:
        pool = list(dict.fromkeys(pools[name]))
        r.shuffle(pool)
        got = 0
        for i in pool:
            if got >= quota:
                break
            if free(i):
                chosen[i] = name
                taken.append(samples[i]["t"])
                got += 1
        return got

    missing = 0
    for name, share in MIX[1:]:
        quota = round(n * share)
        missing += quota - take(name, quota)
    take("caso", n - len(chosen))
    return sorted(chosen.items())


def describe(sample: dict[str, Any], reason: str, index: int, file: str) -> dict[str, Any]:
    objs = [{"box": [round(o[3] * W, 1), round(o[4] * H, 1), round(o[5] * W, 1), round(o[6] * H, 1)],
             "kind": KINDS[o[1]] if o[1] in (0, 1, 2) else "giocatore", "team": o[2], "track": o[0],
             "conf": o[8] if len(o) > 8 else None, "category": category(o[1], o[2])} for o in sample["objs"]]
    ball = [round(sample["ball"][0] * W, 1), round(sample["ball"][1] * H, 1)] if sample["ball"] else None
    points = []
    if "H" in sample:
        try:
            G = np.linalg.inv(np.array(sample["H"]).reshape(3, 3))
            p = np.c_[VERTICES, np.ones(len(VERTICES))] @ G.T
            for k, (x, y, z) in enumerate(p):
                if abs(z) > 1e-9 and 0 <= x / z < W and 0 <= y / z < H:
                    points.append([k, round(float(x / z), 1), round(float(y / z), 1)])
        except np.linalg.LinAlgError:
            pass
    return {"file": file, "t": sample["t"], "index": index, "why": reason, "shot": sample["shot"], "objs": objs, "ball": ball,
            "H": sample.get("H"), "cs": sample.get("cs"), "q": sample.get("q"), "pitch_points": points}


def coco(frames: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]]:
    images = [{"id": k + 1, "file_name": f["file"], "width": W, "height": H} for k, f in enumerate(frames)]
    boxes, annotation = [], 1
    for k, f in enumerate(frames):
        entries = [(o["box"], o["category"], o["conf"]) for o in f["objs"]]
        if f["ball"]:
            entries.append(([f["ball"][0] - 5, f["ball"][1] - 5, f["ball"][0] + 5, f["ball"][1] + 5], "pallone", None))
        for (x1, y1, x2, y2), name, conf in entries:
            item = {"id": annotation, "image_id": k + 1, "category_id": CATEGORIES.index(name) + 1,
                    "bbox": [x1, y1, round(x2 - x1, 1), round(y2 - y1, 1)], "area": round((x2 - x1) * (y2 - y1), 1), "iscrowd": 0}
            if conf is not None:
                item["score"] = conf
            boxes.append(item)
            annotation += 1
    boxes_doc = {"images": images, "categories": [{"id": k + 1, "name": name} for k, name in enumerate(CATEGORIES)], "annotations": boxes}
    names = [f"p{k:02d}" for k in range(len(VERTICES))]
    pitch = []
    for k, f in enumerate(frames):
        if not f["pitch_points"]:
            continue
        flat = [0.0] * (3 * len(names))
        for idx, x, y in f["pitch_points"]:
            flat[3 * idx:3 * idx + 3] = [x, y, 2]
        xs, ys = [p[1] for p in f["pitch_points"]], [p[2] for p in f["pitch_points"]]
        pitch.append({"id": len(pitch) + 1, "image_id": k + 1, "category_id": 1, "keypoints": flat, "num_keypoints": len(xs),
                      "bbox": [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)], "area": (max(xs) - min(xs)) * (max(ys) - min(ys)), "iscrowd": 0})
    pitch_doc = {"images": images, "categories": [{"id": 1, "name": "campo", "keypoints": names, "skeleton": []}], "annotations": pitch}
    return boxes_doc, pitch_doc


def extract(doc: dict[str, Any], video: Path, out: Path, event_times: list[float], n: int = 200, seed: int = 1) -> list[dict[str, Any]]:
    """Writes pictures and JSON files into `out`; returns the frames' descriptions."""
    picks = choose(doc, event_times, n, seed)
    if not picks:
        return []
    samples, fps = doc["samples"], float(doc["fps"])
    wanted = {round(samples[i]["t"] * fps): (i, why) for i, why in picks}
    last = max(wanted)
    (out / "fotogrammi").mkdir(parents=True, exist_ok=True)
    frames = []
    for t, frame in read_frames(video, fps, W, H, duration=(last + 1) / fps + 1):
        k = round(t * fps)
        if k in wanted:
            i, why = wanted[k]
            name = f"fotogrammi/{len(frames) + 1:04d}_{samples[i]['t']:08.1f}.png"
            cv2.imwrite(str(out / name), frame)
            frames.append(describe(samples[i], why, i, name))
        if k >= last:
            break
    boxes_doc, pitch_doc = coco(frames)
    (out / "set_oro.json").write_text(json.dumps({"video": str(video), "fps": fps, "size": [W, H], "categories": CATEGORIES, "frames": frames}, ensure_ascii=False), encoding="utf-8")
    (out / "coco_riquadri.json").write_text(json.dumps(boxes_doc), encoding="utf-8")
    (out / "coco_campo.json").write_text(json.dumps(pitch_doc), encoding="utf-8")
    return frames


def espn_times(project: Path, row: sqlite3.Row, videos: list[sqlite3.Row], video_id: str) -> tuple[list[float], str]:
    """Video times of the shots and corners of the ESPN commentary, and a note on how it went."""
    if row is None or not row["espn_event"]:
        return [], "gara non collegata a ESPN"
    try:
        from trama_match.opendata import espn

        doc = espn.summary(row["espn_league"], row["espn_event"], project.parents[1] / "cache" / "opendata")
        events = espn.match_events(doc, espn.home_team(doc))
    except Exception as exc:  # noqa: BLE001 - no commentary: the quota goes to the random frames
        return [], f"cronaca ESPN non disponibile ({type(exc).__name__})"
    parts = {1: "1T", 2: "2T"}
    out = []
    for e in events:
        if not (str(e.get("kind", "")).startswith("tiro") or e.get("kind") in ("gol", "corner")):
            continue
        for v in videos:
            start = None
            if v["part"] == parts.get(e["period"]) and v["kickoff_offset"] is not None:
                start = v["kickoff_offset"]
            elif v["part"] == "ALTRO":
                start = v["kickoff_offset"] if e["period"] == 1 else v["second_half"] if e["period"] == 2 else None
            if start is not None and v["id"] == video_id:
                out.append(float(start) + float(e["seconds"]))
    return out, f"{len(out)} tiri e corner dalla cronaca ESPN"


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    project = Path(sys.argv[1]).resolve()
    args = dict(a.split("=", 1) for a in sys.argv[2:] if "=" in a)
    if not (project / "project.db").is_file():
        print(f"Non trovo project.db in {project}: indica la cartella della gara (Dati/progetti/<gara>).")
        return 1
    conn = sqlite3.connect(f"file:{project / 'project.db'}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    videos = conn.execute("SELECT * FROM video WHERE part != 'CLIP' ORDER BY position").fetchall()
    row = conn.execute("SELECT * FROM project").fetchone()
    with_analysis = [v for v in videos if (project / "cache" / "analysis" / f"{v['id']}.json.gz").is_file()]
    video = next((v for v in with_analysis if v["id"] == args.get("video")), None) if args.get("video") else (with_analysis[0] if with_analysis else None)
    if video is None:
        print("Nessun video con la pre-analisi" + (f" e id {args['video']}" if args.get("video") else "") + ". Video della gara: "
              + ", ".join(f"{v['id']} ({v['part']})" for v in videos))
        return 1
    if not Path(video["path"]).is_file():
        print(f"Il video non è più dov'era: {video['path']}")
        return 1
    with gzip.open(project / "cache" / "analysis" / f"{video['id']}.json.gz", "rt", encoding="utf-8") as fh:
        doc = json.load(fh)
    times, note = espn_times(project, row, videos, video["id"])
    out = Path(args["uscita"]) if args.get("uscita") else project.parent / f"set_oro_{project.name}"
    print(f"Video {video['id']} ({video['part']}), {len(doc['samples'])} campioni; {note}. Leggo il video…")
    frames = extract(doc, Path(video["path"]), out, times, int(args.get("n", 200)), int(args.get("seme", 1)))
    counts: dict[str, int] = {}
    for f in frames:
        counts[f["why"]] = counts.get(f["why"], 0) + 1
    print(f"{len(frames)} fotogrammi in {out}: " + ", ".join(f"{k} {v}" for k, v in counts.items()))
    print("Da correggere: i riquadri (coco_riquadri.json) e i punti del campo (coco_campo.json). Poi: golden_score.py")
    return 0


if __name__ == "__main__":
    sys.exit(main())
