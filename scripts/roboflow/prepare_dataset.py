"""Prepara i fotogrammi per Roboflow (etichettare = correggere) in formato COCO, con le 4 classi di Trama Match.

Uso (dalla cartella del programma, con il Python del motore):

  1) Set d'oro (per MISURARE, mai per addestrare), dalla cartella scritta da scripts/eval/golden_frames.py:
     engine/.venv/bin/python scripts/roboflow/prepare_dataset.py oro <cartella set_oro> --uscita <cartella>

  2) Fotogrammi per ADDESTRARE, da più gare già pre-analizzate (una gara = una partita):
     engine/.venv/bin/python scripts/roboflow/prepare_dataset.py gare <Dati/progetti/A> <Dati/progetti/B> ... \\
         --uscita <cartella> [--per-gara 300] [--valid <A>] [--test <B>] [--escludi <set_oro.json>] [--rileva] [--altezza 720]
         [--tiri [--tiri-passo 0.4]]

  Con --tiri, invece dei fotogrammi sparsi su tutta la gara, quelli attorno a ogni tiro (da SHOT_BEFORE_S prima a
  SHOT_AFTER_S dopo, uno ogni --tiri-passo secondi): il pallone in volo, che il rilevatore di oggi vede poco. I tiri
  sono quelli della cronaca ESPN (se la gara è collegata) e i tag «Tiro» confermati dall'analista; --per-gara resta
  il massimo per gara. Le finestre sono larghe perché gli orari ESPN possono essere spostati di qualche secondo.

  In tutti e due i casi, aggiungendo --upload --workspace <ws> --progetto <progetto> i fotogrammi vanno nel progetto
  Roboflow indicato (chiave nella variabile d'ambiente ROBOFLOW_API_KEY, pacchetto `roboflow` installato).

Cosa scrive in <cartella> (lo stesso formato dell'export «COCO» di Roboflow, che `rfdetr` legge così com'è):
  train/ valid/ test/   immagini + _annotations.coco.json (classi: ball, goalkeeper, player, referee)
  manifest.json         da quale gara e da quale istante viene ogni immagine, in quale parte è finita e perché

Regole:
- divisione PER GARA: tutti i fotogrammi di una gara stanno nella stessa parte (train, valid o test), mai a cavallo;
  senza --valid/--test le gare si dividono da sole (circa 70/15/15, almeno una in valid con 3 gare o più);
- il set d'oro va solo in test/ e in un progetto Roboflow separato; con --escludi la sua gara resta fuori dalle gare;
- le pre-annotazioni sono i riquadri del modello di oggi: dalla pre-analisi salvata (predefinito: solo i giocatori
  seguiti e il pallone scelto) oppure, con --rileva, dal rilevatore installato eseguito su ogni fotogramma (tutti i
  riquadri, palloni compresi, con la loro misura vera). Vanno sempre controllate e corrette in Roboflow;
- si scelgono solo inquadrature analizzabili (campo largo e medio): niente replay, primi piani, tribune.
"""

from __future__ import annotations

import argparse
import bisect
import datetime as _dt
import gzip
import hashlib
import json
import os
import random
import shutil
import sqlite3
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine"))

CLASSES = ["ball", "goalkeeper", "player", "referee"]       # as in the public Roboflow football datasets (alphabetical)
KIND_TO_CLASS = {0: "player", 1: "goalkeeper", 2: "referee"}  # pipeline kinds of the analysis objects
GOLDEN_TO_CLASS = {"giocatore": "player", "portiere": "goalkeeper", "arbitro": "referee", "pallone": "ball"}
ANALYSABLE = ("campo_largo", "campo_medio")
MIN_GAP_S = 2.0
BALL_BOX_PX = 9.0    # side of the pre-annotated ball box when only its centre is known (1280×720)
SPLITS = ("train", "valid", "test")
SHOT_BEFORE_S = 2.0
SHOT_AFTER_S = 3.0
SHOT_KINDS = ("gol", "tiro_porta", "tiro_fuori", "tiro_respinto")


def coco_doc(images: list[dict[str, Any]], boxes: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "info": {"description": "Trama Match: fotogrammi da correggere", "date_created": _dt.date.today().isoformat()},
        "licenses": [],
        "categories": [{"id": k + 1, "name": name, "supercategory": "none"} for k, name in enumerate(CLASSES)],
        "images": images,
        "annotations": boxes,
    }


class Writer:
    """Collects images and boxes per split and writes the Roboflow-style COCO folders."""

    def __init__(self, out: Path):
        self.out = out
        self.images: dict[str, list[dict[str, Any]]] = {s: [] for s in SPLITS}
        self.boxes: dict[str, list[dict[str, Any]]] = {s: [] for s in SPLITS}
        self.manifest: list[dict[str, Any]] = []
        for s in SPLITS:
            (out / s).mkdir(parents=True, exist_ok=True)

    def add(self, split: str, name: str, width: int, height: int, objects: list[tuple[str, list[float]]], meta: dict[str, Any]) -> None:
        image_id = len(self.images[split]) + 1
        self.images[split].append({"id": image_id, "file_name": name, "width": width, "height": height})
        for cls, (x1, y1, x2, y2) in objects:
            x1, y1 = max(0.0, x1), max(0.0, y1)
            x2, y2 = min(float(width), x2), min(float(height), y2)
            if x2 - x1 < 1 or y2 - y1 < 1:
                continue
            self.boxes[split].append({"id": len(self.boxes[split]) + 1, "image_id": image_id, "category_id": CLASSES.index(cls) + 1,
                                      "bbox": [round(x1, 1), round(y1, 1), round(x2 - x1, 1), round(y2 - y1, 1)],
                                      "area": round((x2 - x1) * (y2 - y1), 1), "iscrowd": 0})
        self.manifest.append({"file": f"{split}/{name}", "split": split, **meta})

    def finish(self, extra: dict[str, Any]) -> dict[str, int]:
        counts = {}
        for s in SPLITS:
            if self.images[s]:
                (self.out / s / "_annotations.coco.json").write_text(json.dumps(coco_doc(self.images[s], self.boxes[s])), encoding="utf-8")
            elif not any((self.out / s).iterdir()):
                (self.out / s).rmdir()
            counts[s] = len(self.images[s])
        doc = {"creato": _dt.datetime.now().isoformat(timespec="seconds"), "classi": CLASSES, "conteggi": counts, **extra, "immagini": self.manifest}
        (self.out / "manifest.json").write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        return counts


# ---------------------------------------------------------------- golden set

def golden(folder: Path, out: Path) -> dict[str, int]:
    data = json.loads((folder / "set_oro.json").read_text(encoding="utf-8"))
    width, height = data.get("size", [1280, 720])
    writer = Writer(out)
    for f in data["frames"]:
        src = folder / f["file"]
        if not src.is_file():
            continue
        name = Path(f["file"]).name
        shutil.copy2(src, out / "test" / name)
        objects = [(GOLDEN_TO_CLASS.get(o["kind"], "player") if o.get("category") != "arbitro" else "referee", o["box"]) for o in f["objs"]]
        if f.get("ball"):
            x, y = f["ball"]
            objects.append(("ball", [x - BALL_BOX_PX / 2, y - BALL_BOX_PX / 2, x + BALL_BOX_PX / 2, y + BALL_BOX_PX / 2]))
        writer.add("test", name, width, height, objects, {"gara": "set_oro", "t": f["t"], "perche": f["why"], "inquadratura": f.get("shot")})
    return writer.finish({"set_oro": True, "video": data.get("video"), "nota": "Solo per misurare: mai nel train di un progetto di addestramento."})


# ---------------------------------------------------------------- training frames

def choose_samples(doc: dict[str, Any], n: int, seed: int) -> list[tuple[int, str]]:
    """About n analysable samples: 75% spread over the whole match (one per stretch), 25% hard cases
    (few people or no ball). Two picks are at least MIN_GAP_S apart."""
    samples = doc["samples"]
    usable = [i for i, s in enumerate(samples) if s.get("shot") in ANALYSABLE]
    if not usable:
        return []
    r = random.Random(seed)
    chosen: dict[int, str] = {}
    taken: list[float] = []

    def free(i: int) -> bool:
        return i not in chosen and all(abs(samples[i]["t"] - t) >= MIN_GAP_S for t in taken)

    spread = max(1, round(n * 0.75))
    bins = [usable[k * len(usable) // spread:(k + 1) * len(usable) // spread] for k in range(spread)]
    for b in bins:
        b = [i for i in b if free(i)]
        if b:
            i = r.choice(b)
            chosen[i] = "distribuito"
            taken.append(samples[i]["t"])
    hard = [i for i in usable if (sum(1 for o in samples[i]["objs"] if o[1] != 2) < 16 or not samples[i].get("ball"))]
    r.shuffle(hard)
    for i in hard:
        if len(chosen) >= n:
            break
        if free(i):
            chosen[i] = "difficile"
            taken.append(samples[i]["t"])
    return sorted(chosen.items())


def shot_times(project: Path, video_id: str) -> list[float]:
    """Seconds of the video where a shot is: ESPN's shots (on the whole-match video of a match linked to ESPN) and
    the analyst's confirmed «Tiro» tags. Without either, an empty list."""
    db = project / "project.db"
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        whole = conn.execute("SELECT id FROM video WHERE part = 'ALTRO'").fetchall()
        rows = conn.execute("SELECT t_at, t_start FROM event WHERE video_id = ? AND code = 'tiro' AND status = 'confirmed'",
                            (video_id,)).fetchall()
    finally:
        conn.close()
    times = [at if at is not None else start for at, start in rows]
    if len(whole) == 1 and whole[0][0] == video_id:
        sys.path.insert(0, str(ROOT / "scripts" / "eval"))
        try:
            from espn_reference import NoReference, reference

            times += [r["t"] for r in reference(str(db)) if r["kind"] in SHOT_KINDS]
        except (NoReference, OSError, ValueError) as exc:
            print(f"  {project.name}: tiri ESPN non disponibili ({exc})")
        finally:
            sys.path.pop(0)
    return sorted(times)


def choose_shot_samples(doc: dict[str, Any], times: list[float], n: int, step: float) -> list[tuple[int, str]]:
    """Analysable samples from SHOT_BEFORE_S before to SHOT_AFTER_S after each shot, one every `step` s, at most n.
    Taken shot by shot in turn, so that the cap keeps every shot rather than the first ones whole."""
    samples = doc["samples"]
    ts = [s["t"] for s in samples]
    per_shot: list[list[int]] = []
    for t in times:
        picks = []
        for k in range(round((SHOT_BEFORE_S + SHOT_AFTER_S) / step) + 1):
            want = t - SHOT_BEFORE_S + k * step
            j = bisect.bisect_left(ts, want)
            near = [i for i in (j - 1, j) if 0 <= i < len(samples)]
            if not near:
                continue
            i = min(near, key=lambda i: abs(ts[i] - want))
            if abs(ts[i] - want) <= step / 2 and samples[i].get("shot") in ANALYSABLE:
                picks.append(i)
        per_shot.append(picks)
    chosen: dict[int, str] = {}
    for depth in range(max((len(p) for p in per_shot), default=0)):
        for p in per_shot:
            if depth < len(p) and len(chosen) < n:
                chosen.setdefault(p[depth], "tiro")
    return sorted(chosen.items())


def objects_from_sample(sample: dict[str, Any], width: int, height: int) -> list[tuple[str, list[float]]]:
    out = []
    for o in sample["objs"]:
        cls = "referee" if o[2] == -3 else KIND_TO_CLASS.get(o[1], "player")
        out.append((cls, [o[3] * width, o[4] * height, o[5] * width, o[6] * height]))
    if sample.get("ball"):
        x, y = sample["ball"][0] * width, sample["ball"][1] * height
        half = BALL_BOX_PX / 2 * width / 1280
        out.append(("ball", [x - half, y - half, x + half, y + half]))
    return out


def objects_from_detector(detector, frame) -> list[tuple[str, list[float]]]:
    from trama_match.vision.detect import KINDS

    det = detector(frame)
    return [(KINDS[k] if KINDS[k] in CLASSES else "player", [float(v) for v in b]) for b, k in zip(det.boxes, det.kinds)]


def assign_splits(names: list[str], valid: list[str], test: list[str]) -> dict[str, str]:
    """{match: split}. Named matches first; the others by a stable hash, about 70/15/15."""
    out = {m: "valid" for m in valid}
    out.update({m: "test" for m in test})
    rest = sorted((m for m in names if m not in out), key=lambda m: hashlib.sha1(m.encode()).hexdigest())
    if not valid and not test and len(rest) >= 3:
        n_valid = max(1, round(len(rest) * 0.15))
        n_test = max(1, round(len(rest) * 0.15)) if len(rest) >= 4 else 0
        for m in rest[:n_valid]:
            out[m] = "valid"
        for m in rest[n_valid:n_valid + n_test]:
            out[m] = "test"
    for m in rest:
        out.setdefault(m, "train")
    return out


def project_video(project: Path) -> tuple[sqlite3.Row | None, list[sqlite3.Row], str]:
    conn = sqlite3.connect(f"file:{project / 'project.db'}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT * FROM project").fetchone()
    videos = [v for v in conn.execute("SELECT * FROM video WHERE part != 'CLIP' ORDER BY position").fetchall()
              if (project / "cache" / "analysis" / f"{v['id']}.json.gz").is_file()]
    conn.close()
    title = (row["name"] if row is not None and "name" in row.keys() else None) or project.name
    return row, videos, str(title)


def training(projects: list[Path], out: Path, per_match: int, valid: list[str], test: list[str], exclude: Path | None,
             use_detector: bool, height: int, seed: int, shots: bool = False, shot_step: float = 0.4) -> dict[str, int]:
    from trama_match.vision.frames import read_frames

    import cv2

    width = 1920 if height == 1080 else 1280
    excluded_video = None
    if exclude is not None:
        excluded_video = json.loads(exclude.read_text(encoding="utf-8")).get("video")
    detector = None
    if use_detector:
        from trama_match.vision import models as vision_models

        from trama_match.config import load_settings

        home = load_settings().home   # as the program: $TRAMA_MATCH_HOME, Dati next to it, ~/TramaMatch
        if not vision_models.describe(home)["installed"]:
            raise SystemExit(f"Modelli AI non trovati in {home / 'models'}: senza --rileva si usano i riquadri della pre-analisi.")
        detector = vision_models.load(home).detector
    matches: list[tuple[str, Path, sqlite3.Row]] = []
    for project in projects:
        if not (project / "project.db").is_file():
            raise SystemExit(f"Non trovo project.db in {project}: indica la cartella della gara (Dati/progetti/<gara>).")
        _, videos, _ = project_video(project)
        if not videos:
            print(f"  {project.name}: nessun video con la pre-analisi, saltata.")
            continue
        for v in videos:
            if excluded_video and str(Path(v["path"])) == str(Path(excluded_video)):
                print(f"  {project.name}: è la gara del set d'oro, resta fuori (serve a misurare).")
                break
        else:
            matches.append((project.name, project, videos))
    keys = [m[0] for m in matches]
    unknown = [m for m in valid + test if m not in keys]
    if unknown:
        raise SystemExit(f"Gare non trovate tra quelle indicate: {', '.join(unknown)} (usa il nome della cartella).")
    splits = assign_splits(keys, valid, test)
    if len(keys) < 3:
        print("Attenzione: con meno di 3 gare non c'è una gara intera per valid/test. Aggiungine altre, o usa i dati pubblici solo nel train.")
    writer = Writer(out)
    for name, project, videos in matches:
        split = splits[name]
        per_video = max(1, per_match // len(videos))
        got = 0
        for v in videos:
            video = Path(v["path"])
            if not video.is_file():
                print(f"  {name}: video non trovato ({video}), saltato.")
                continue
            with gzip.open(project / "cache" / "analysis" / f"{v['id']}.json.gz", "rt", encoding="utf-8") as fh:
                doc = json.load(fh)
            if shots:
                times = shot_times(project, v["id"])
                picks = choose_shot_samples(doc, times, per_video, shot_step)
                print(f"  {name}: {len(times)} tiri, {len(picks)} fotogrammi attorno ai tiri")
            else:
                picks = choose_samples(doc, per_video, seed)
            if not picks:
                continue
            fps = float(doc["fps"])
            samples = doc["samples"]
            wanted = {round(samples[i]["t"] * fps): (i, why) for i, why in picks}
            last = max(wanted)
            print(f"  {name} ({split}): leggo {video.name} per {len(picks)} fotogrammi…", flush=True)
            for t, frame in read_frames(video, fps, width, height, duration=(last + 1) / fps + 1):
                k = round(t * fps)
                if k in wanted:
                    i, why = wanted[k]
                    file = f"{name}_{v['id']}_{samples[i]['t']:08.1f}.jpg".replace(" ", "_")
                    cv2.imwrite(str(out / split / file), frame, [cv2.IMWRITE_JPEG_QUALITY, 95])
                    if detector is not None:
                        small = cv2.resize(frame, (1280, 720), interpolation=cv2.INTER_AREA) if height != 720 else frame
                        objs = [(c, [x * width / 1280 for x in b]) for c, b in objects_from_detector(detector, small)]
                    else:
                        objs = objects_from_sample(samples[i], width, height)
                    writer.add(split, file, width, height, objs, {"gara": name, "video": v["id"], "t": samples[i]["t"], "perche": why,
                                                                  "inquadratura": samples[i].get("shot")})
                    got += 1
                if k >= last:
                    break
        print(f"  {name}: {got} fotogrammi in {split}")
    return writer.finish({"set_oro": False, "divisione_per_gara": splits, "preannotazioni": "rilevatore" if detector else "pre-analisi",
                          "altezza": height, "scelta": "attorno ai tiri" if shots else "sparsi sulla gara"})


# ---------------------------------------------------------------- upload

def upload(out: Path, workspace: str, project: str, batch: str) -> None:
    key = os.environ.get("ROBOFLOW_API_KEY")
    if not key:
        raise SystemExit("Manca la chiave: imposta la variabile d'ambiente ROBOFLOW_API_KEY (vedi docs/ROBOFLOW.md). Non scriverla mai in chat.")
    try:
        from roboflow import Roboflow
    except ImportError:
        raise SystemExit("Manca il pacchetto «roboflow»: engine/.venv/bin/pip install roboflow (oppure carica la cartella dal sito).") from None
    rf = Roboflow(api_key=key)
    ws = rf.workspace(workspace)
    print(f"Carico {out} in {workspace}/{project} (lotto «{batch}»)…")
    ws.upload_dataset(str(out), project, project_type="object-detection", batch_name=batch)
    print("Caricato. Apri il progetto su Roboflow: le immagini sono in «Annotate», con i riquadri da correggere.")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="prepare_dataset.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd")
    g = sub.add_parser("oro", help="set d'oro da golden_frames.py (solo test, per misurare)")
    g.add_argument("cartella", type=Path)
    t = sub.add_parser("gare", help="fotogrammi per addestrare da più gare")
    t.add_argument("gare", type=Path, nargs="+")
    t.add_argument("--per-gara", type=int, default=300)
    t.add_argument("--valid", action="append", default=[], help="gara (nome della cartella) da mettere in valid")
    t.add_argument("--test", action="append", default=[], help="gara (nome della cartella) da mettere in test")
    t.add_argument("--escludi", type=Path, help="set_oro.json: la sua gara resta fuori")
    t.add_argument("--rileva", action="store_true", help="pre-annotazioni dal rilevatore installato invece che dalla pre-analisi")
    t.add_argument("--altezza", type=int, choices=(720, 1080), default=720)
    t.add_argument("--seme", type=int, default=1)
    t.add_argument("--tiri", action="store_true", help="fotogrammi attorno ai tiri (ESPN e tag «Tiro» confermati) invece che sparsi")
    t.add_argument("--tiri-passo", type=float, default=0.4, help="secondi tra due fotogrammi dello stesso tiro")
    for s in (g, t):
        s.add_argument("--uscita", type=Path, required=True)
        s.add_argument("--upload", action="store_true", help="carica su Roboflow (ROBOFLOW_API_KEY)")
        s.add_argument("--workspace")
        s.add_argument("--progetto")
        s.add_argument("--lotto", default=None, help="nome del lotto in Roboflow")
    a = p.parse_args(argv)
    if a.cmd is None:
        p.print_help()
        return 1
    if a.upload and not (a.workspace and a.progetto):
        print("Con --upload servono --workspace e --progetto (come appaiono nell'indirizzo del progetto su Roboflow).")
        return 1
    if a.uscita.exists() and any(a.uscita.iterdir()):
        print(f"La cartella {a.uscita} non è vuota: scegline una nuova.")
        return 1
    if a.cmd == "oro":
        if not (a.cartella / "set_oro.json").is_file():
            print(f"Non trovo set_oro.json in {a.cartella}: prima scripts/eval/golden_frames.py.")
            return 1
        counts = golden(a.cartella, a.uscita)
    else:
        counts = training([x.resolve() for x in a.gare], a.uscita, a.per_gara, a.valid, a.test, a.escludi, a.rileva, a.altezza, a.seme,
                          a.tiri, a.tiri_passo)
    print(f"Scritto {a.uscita}: train {counts['train']}, valid {counts['valid']}, test {counts['test']} immagini (manifest.json).")
    if a.upload:
        upload(a.uscita, a.workspace, a.progetto, a.lotto or ("set-oro" if a.cmd == "oro" else "trama-match-" + _dt.date.today().isoformat()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
