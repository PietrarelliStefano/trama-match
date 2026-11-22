"""Installa in MatchMind un rilevatore RF-DETR esportato in ONNX (da train_rfdetr.py o scaricato da Roboflow).

  engine/.venv/bin/python scripts/roboflow/install_model.py <modello.onnx> --dataset "<dataset e licenza>"
      [--classi ball,goalkeeper,player,referee | --classi classi.json] [--conf 0.3] [--palla 0.15] [--attiva] [--home <Dati>]

- copia l'ONNX in <Dati>/models/detector_rfdetr.onnx (il file .onnx.data accanto, se c'è) e scrive in models.json la voce
  `detector_rfdetr` (backend rfdetr, dimensione d'ingresso letta dal modello, classi, fonte e licenza);
- controlla che si apra con ONNX Runtime, che le uscite siano quelle di RF-DETR (`dets` e `labels`) e lo esegue su un
  fotogramma finto, con i millisecondi;
- il rilevatore di oggi resta com'è e resta quello usato: con --attiva si scrive "detector": "rfdetr" in visione.json
  (toglierlo, o metterlo a "yolo", torna al rilevatore di prima). Prima di attivarlo: scripts/eval/compare_detectors.py.

Classi: l'ordine delle uscite del modello. Senza --classi si legge `classi.json` accanto all'ONNX (scritto da
train_rfdetr.py); se non c'è, si assume l'ordine alfabetico ball, goalkeeper, player, referee (quello di rfdetr per un
dataset Roboflow con queste 4 classi). Nomi riconosciuti: ball, goalkeeper, player, referee (e person / sports ball
dei modelli COCO, solo per prove).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine"))

DEFAULT_CLASSES = ["ball", "goalkeeper", "player", "referee"]
TARGET = "detector_rfdetr.onnx"


def default_home() -> Path:
    if os.environ.get("MATCHMIND_HOME"):
        return Path(os.environ["MATCHMIND_HOME"])
    sibling = ROOT.parent / "Dati"
    return sibling if sibling.is_dir() else Path.home() / "MatchMind"


def read_classes(arg: str | None, onnx: Path) -> dict[int, str]:
    if arg and Path(arg).is_file():
        return {int(k): v for k, v in json.loads(Path(arg).read_text(encoding="utf-8")).items()}
    if arg:
        return dict(enumerate(n.strip() for n in arg.split(",") if n.strip()))
    sidecar = onnx.parent / "classi.json"
    if sidecar.is_file():
        data = {int(k): v for k, v in json.loads(sidecar.read_text(encoding="utf-8")).items()}
        if data:
            print(f"Classi da {sidecar}: {data}")
            return data
    print(f"Classi non indicate: assumo l'ordine {DEFAULT_CLASSES} (controllalo con compare_detectors.py).")
    return dict(enumerate(DEFAULT_CLASSES))


def check(path: Path, names: dict[int, str], conf: float, ball_conf: float) -> tuple[int, float]:
    """Opens the model and runs it on a fake 1280×720 frame: (input size, ms per frame)."""
    try:
        import numpy as np
        import onnxruntime as ort
    except ImportError:
        raise SystemExit("Manca onnxruntime: lancia lo script con il Python del motore (engine/.venv/bin/python).") from None
    from trama_match.vision.detect import KINDS, RfDetrDetector

    s = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    inputs, outputs = s.get_inputs(), s.get_outputs()
    shape = inputs[0].shape
    if len(shape) != 4 or not isinstance(shape[2], int) or shape[2] != shape[3]:
        raise SystemExit(f"Ingresso inatteso {shape}: serve un modello RF-DETR esportato con dimensione fissa e quadrata.")
    out_names = [o.name for o in outputs]
    if not {"dets", "labels"} <= set(out_names):
        shapes = [o.shape for o in outputs]
        if not any(sh and sh[-1] == 4 for sh in shapes):
            raise SystemExit(f"Uscite inattese {out_names} {shapes}: non sembra un RF-DETR (servono dets 1×Q×4 e labels 1×Q×C).")
        print(f"Attenzione: uscite chiamate {out_names}, non dets/labels; le riconosco dalla forma.")
    n_classes = outputs[out_names.index("labels")].shape[-1] if "labels" in out_names else None
    if isinstance(n_classes, int) and max(names) >= n_classes:
        raise SystemExit(f"Il modello ha {n_classes} classi in uscita, ma le classi indicate arrivano all'indice {max(names)}.")
    size = int(shape[2])
    det = RfDetrDetector(path, names, size, conf=conf, ball_conf=ball_conf)
    mapped = {KINDS[k] for k in det.class_map.values()}
    if not {"player", "ball"} <= mapped:
        raise SystemExit(f"Tra le classi {names} mancano giocatore e/o pallone: nomi validi {', '.join(KINDS)}.")
    frame = (np.random.default_rng(0).random((720, 1280, 3)) * 255).astype(np.uint8)
    frame[200:] = (40, 140, 60)   # mostly grass
    det(frame)
    times = []
    for _ in range(5):
        t = time.perf_counter()
        out = det(frame)
        times.append((time.perf_counter() - t) * 1000)
    print(f"Modello aperto: ingresso {size}×{size}, uscite {out_names}, classi riconosciute {sorted(mapped)}; "
          f"sul fotogramma finto {len(out)} riquadri, {sorted(times)[2]:.0f} ms (CPU, senza Core ML).")
    return size, sorted(times)[2]


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="install_model.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("onnx", type=Path, nargs="?")
    p.add_argument("--dataset", default="", help="da quali dati è addestrato e con che licenza (es. «Universe … CC BY 4.0 + fotogrammi propri»)")
    p.add_argument("--classi", default=None)
    p.add_argument("--conf", type=float, default=0.3, help="soglia per le persone")
    p.add_argument("--palla", type=float, default=0.15, help="soglia per il pallone")
    p.add_argument("--home", type=Path, default=None, help="cartella dati di MatchMind (predefinita: Dati accanto al programma, o ~/MatchMind)")
    p.add_argument("--attiva", action="store_true", help="scrive \"detector\": \"rfdetr\" in visione.json")
    a = p.parse_args(argv)
    if a.onnx is None:
        p.print_help()
        return 1
    if not a.onnx.is_file():
        print(f"File non trovato: {a.onnx}")
        return 1
    names = read_classes(a.classi, a.onnx)
    size, ms = check(a.onnx, names, a.conf, a.palla)
    home = a.home or default_home()
    folder = home / "models"
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy2(a.onnx, folder / TARGET)
    data = a.onnx.with_name(a.onnx.name + ".data")
    if data.is_file():
        # External weights keep the file name written inside the ONNX: copied under the same name.
        shutil.copy2(data, folder / data.name)
        print(f"Attenzione: il modello ha i pesi in un file a parte ({data.name}), copiato accanto.")
    index = folder / "models.json"
    try:
        info = json.loads(index.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        info = {}
    licence = "Apache-2.0 (RF-DETR)" + (f" — dataset: {a.dataset}" if a.dataset else " — dataset: da indicare")
    info["detector_rfdetr"] = {"file": TARGET, "backend": "rfdetr", "imgsz": size, "resize": "stretch",
                               "names": {str(k): v for k, v in names.items()}, "conf": a.conf, "ball_conf": a.palla,
                               "source": f"RF-DETR addestrato con Roboflow / rfdetr ({a.onnx.name})", "license": licence,
                               "installed": time.strftime("%Y-%m-%d")}
    index.write_text(json.dumps(info, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Installato in {folder / TARGET} e scritto in {index} (voce detector_rfdetr). Licenza: {licence}")
    if not a.dataset:
        print("Ricorda --dataset con nome e licenza dei dati (CC BY 4.0 vuole la citazione dell'autore).")
    if a.attiva:
        vis = home / "visione.json"
        try:
            opts = json.loads(vis.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            opts = {}
        opts["detector"] = "rfdetr"
        vis.write_text(json.dumps(opts, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Attivato: \"detector\": \"rfdetr\" in {vis}. Le prossime pre-analisi useranno RF-DETR (le vecchie restano come sono).")
    else:
        print("Non attivato: il rilevatore di oggi resta quello usato. Confronta prima con scripts/eval/compare_detectors.py, poi --attiva.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
