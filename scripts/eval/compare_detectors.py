"""Rilevatore di oggi (YOLO) contro RF-DETR, fianco a fianco. Non tocca gare né impostazioni: misura e stampa.

  1) Sul set d'oro corretto (fotogrammi di golden_frames.py, verità corretta a mano o in Roboflow):
     engine/.venv/bin/python scripts/eval/compare_detectors.py oro <set_oro.json> --riquadri <coco corretto.json> [--ritagli]
         (oppure --corretto <set_oro corretto.json>)
  2) Su un tratto di partita (10 minuti, come compare_options.py), con l'intera pre-analisi:
     engine/.venv/bin/python scripts/eval/compare_detectors.py tratto <video> [--inizio 600] [--durata 600]

  Opzioni comuni: --home <Dati> (dove sono i modelli), --onnx <modello.onnx> --classi <…> per provare un RF-DETR non
  ancora installato (altrimenti si usa la voce detector_rfdetr di models.json, scritta da install_model.py).

Numeri (oro): per classe trovati % e giusti % (riquadri sovrapposti almeno IoU 0,5), pallone entro 10 px, persone per
fotogramma, fotogrammi col pallone %, ms per fotogramma del solo rilevatore (CPU o Core ML, come nel programma).
Qui si guarda il rilevatore da solo, senza tracciamento: il pallone è il candidato più sicuro del fotogramma.
Numeri (tratto): quelli di compare_options.py (palla vista %, persone per campione, tracce, tempi) per i due rilevatori.
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

ITALIAN = {"player": "giocatore", "goalkeeper": "portiere", "referee": "arbitro"}


def default_home() -> Path:
    if os.environ.get("MATCHMIND_HOME"):
        return Path(os.environ["MATCHMIND_HOME"])
    sibling = ROOT.parent / "Dati"
    return sibling if sibling.is_dir() else Path.home() / "MatchMind"


def detectors(home: Path, onnx: Path | None, classes: str | None) -> list[tuple[str, Any]]:
    from trama_match.vision import models as vision_models
    from trama_match.vision.detect import RfDetrDetector

    folder = vision_models.models_dir(home)
    try:
        info = json.loads((folder / "models.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise SystemExit(f"Modelli non trovati in {folder}: indica --home, o installali con ./scripts/install-ai.sh.") from None
    out = []
    if "detector" in info and (folder / info["detector"]["file"]).is_file():
        out.append(("YOLO (oggi)", vision_models.detector_from(folder, info["detector"])))
    if onnx is not None:
        sys.path.insert(0, str(ROOT / "scripts" / "roboflow"))
        from install_model import read_classes

        names = read_classes(classes, onnx)
        import onnxruntime as ort

        size = int(ort.InferenceSession(str(onnx), providers=["CPUExecutionProvider"]).get_inputs()[0].shape[2])
        out.append((f"RF-DETR ({onnx.name})", RfDetrDetector(onnx, names, size)))
    elif isinstance(info.get(vision_models.RFDETR_KEY), dict):
        out.append(("RF-DETR", vision_models.detector_from(folder, info[vision_models.RFDETR_KEY])))
    if len(out) < 2:
        print("Attenzione: c'è un solo rilevatore da misurare (manca " + ("YOLO" if out and out[0][0].startswith("RF") else "RF-DETR: install_model.py o --onnx") + ").")
    if not out:
        raise SystemExit(1)
    return out


def detect_frame(detector, frame, tiles: bool):
    from trama_match.vision.detect import detect_tiles

    return detect_tiles(detector, frame) if tiles else detector(frame)


def golden_run(name: str, detector, golden: dict[str, Any], folder: Path, tiles: bool) -> tuple[dict[str, Any], list[float]]:
    """The golden set's frames as this detector alone sees them, in the shape golden_score.score reads."""
    import cv2

    from trama_match.vision.detect import KINDS

    frames, times = [], []
    for f in golden["frames"]:
        picture = cv2.imread(str(folder / f["file"]))
        if picture is None:
            continue
        if picture.shape[:2] != (720, 1280):
            picture = cv2.resize(picture, (1280, 720), interpolation=cv2.INTER_AREA)
        t = time.perf_counter()
        det = detect_frame(detector, picture, tiles)
        times.append((time.perf_counter() - t) * 1000)
        objs, ball, best = [], None, -1.0
        for box, score, kind in zip(det.boxes, det.scores, det.kinds):
            k = KINDS[kind]
            if k == "ball":
                if score > best:
                    best, ball = float(score), [float((box[0] + box[2]) / 2), float((box[1] + box[3]) / 2)]
            else:
                objs.append({"box": [float(v) for v in box], "category": f"{ITALIAN[k]}_ignoto" if k != "referee" else "arbitro"})
        frames.append({"file": f["file"], "objs": objs, "ball": ball, "H": None})
    print(f"  {name}: {len(frames)} fotogrammi, {statistics.median(times) if times else 0:.0f} ms ciascuno", flush=True)
    return {"frames": frames}, times


def golden_table(results: list[tuple[str, dict[str, Any], dict[str, Any], list[float]]]) -> None:
    pct = lambda v: "—" if v is None else f"{v:.1%}"  # noqa: E731
    head = f"{'':30s}" + "".join(f"{n[:24]:>26s}" for n, *_ in results)
    print("\n" + head)
    for cls, label in (("persone", "persone"), ("giocatore", "giocatore"), ("portiere", "portiere"), ("arbitro", "arbitro"), ("pallone", "pallone (entro 10 px)")):
        row_r = f"{label + ' trovati':30s}" + "".join(f"{pct(s['classi'][cls]['richiamo']):>26s}" for _, s, _, _ in results)
        row_p = f"{label + ' giusti':30s}" + "".join(f"{pct(s['classi'][cls]['precisione']):>26s}" for _, s, _, _ in results)
        print(row_r + "\n" + row_p)
    print(f"{'persone per fotogramma':30s}" + "".join(f"{sum(len(f['objs']) for f in m['frames']) / max(1, len(m['frames'])):>26.1f}" for _, _, m, _ in results))
    print(f"{'fotogrammi col pallone':30s}" + "".join(f"{pct(sum(f['ball'] is not None for f in m['frames']) / max(1, len(m['frames']))):>26s}" for _, _, m, _ in results))
    print(f"{'ms per fotogramma (mediana)':30s}" + "".join(f"{(statistics.median(t) if t else 0):>26.0f}" for *_, t in results))
    truth_n = results[0][1]["classi"]["persone"]["veri"]
    print(f"\nVerità: {results[0][1]['fotogrammi']['riquadri']} fotogrammi, {truth_n} persone, {results[0][1]['classi']['pallone']['veri']} palloni.")


def cmd_golden(a) -> int:
    import golden_score

    path = Path(a.set_oro)
    golden = json.loads(path.read_text(encoding="utf-8"))
    if a.corretto:
        truth = {golden_score.frame_key(f["file"]): f for f in json.loads(Path(a.corretto).read_text(encoding="utf-8"))["frames"]}
    elif a.riquadri:
        truth = golden_score.from_coco(json.loads(Path(a.riquadri).read_text(encoding="utf-8")), None)
    else:
        print("Indica la verità: --riquadri <coco corretto.json> oppure --corretto <set_oro corretto.json>.")
        return 1
    results = []
    for name, det in detectors(a.home or default_home(), a.onnx, a.classi):
        model, times = golden_run(name, det, golden, path.parent, a.ritagli)
        results.append((name, golden_score.score(model, truth, a.iou, a.palla_px), model, times))
    golden_table(results)
    out = path.with_suffix(".rilevatori.json")
    out.write_text(json.dumps({n: s for n, s, _, _ in results}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Scritto {out}")
    return 0


def cmd_clip(a) -> int:
    import compare_options

    from trama_match.vision import models as vision_models
    from trama_match.vision import pipeline

    video = Path(a.video)
    if not video.is_file():
        print(f"Video non trovato: {video}")
        return 1
    home = a.home or default_home()
    if not vision_models.describe(home)["installed"]:
        print(f"Modelli AI non trovati in {home / 'models'}.")
        return 1
    pitch = vision_models.load(home).pitch
    rows = []
    for name, det in detectors(home, a.onnx, a.classi):
        began = time.monotonic()
        doc = pipeline.analyze(video, pipeline.Models(det, pitch), fps=5.0, duration=a.durata, start=a.inizio,
                               options={"detect_tiles": True} if a.ritagli else None)
        rows.append((name, compare_options.figures(doc, time.monotonic() - began)))
        print(compare_options.line(name, rows[-1][1]), flush=True)
    if len(rows) == 2:
        (n0, f0), (n1, f1) = rows
        print(f"\nIn breve: palla vista {f0['palla']:.1%} → {f1['palla']:.1%} · persone per campione {f0['persone'][1]:.1f} → {f1['persone'][1]:.1f}"
              f" · meno di 16 persone {f0['persone'][2]:.1%} → {f1['persone'][2]:.1%} · traccia {f0['traccia'][0]:.1f} → {f1['traccia'][0]:.1f} s"
              f" · ms a campione {f0['ms']:.0f} → {f1['ms']:.0f}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="compare_detectors.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd")
    g = sub.add_parser("oro", help="sul set d'oro corretto")
    g.add_argument("set_oro")
    g.add_argument("--riquadri")
    g.add_argument("--corretto")
    g.add_argument("--iou", type=float, default=0.5)
    g.add_argument("--palla-px", type=float, default=10.0)
    c = sub.add_parser("tratto", help="pre-analisi intera su un tratto di video")
    c.add_argument("video")
    c.add_argument("--inizio", type=float, default=600.0)
    c.add_argument("--durata", type=float, default=600.0)
    for s in (g, c):
        s.add_argument("--home", type=Path)
        s.add_argument("--onnx", type=Path)
        s.add_argument("--classi")
        s.add_argument("--ritagli", action="store_true", help="tutti e due con i due ritagli (opzione detect_tiles)")
    a = p.parse_args(argv)
    if a.cmd == "oro":
        return cmd_golden(a)
    if a.cmd == "tratto":
        return cmd_clip(a)
    p.print_help()
    return 1


if __name__ == "__main__":
    sys.exit(main())
