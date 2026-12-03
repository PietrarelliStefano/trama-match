"""Addestra RF-DETR (Apache-2.0) su un dataset COCO esportato da Roboflow e lo esporta in ONNX per Trama Match.

Gira in un ambiente Python a parte con `rfdetr` (porta con sé PyTorch, qualche GB): sul Mac, su un computer con
scheda NVIDIA o su Google Colab. Non serve al programma: serve solo per addestrare.

  python3 -m venv ~/rfdetr-venv && ~/rfdetr-venv/bin/pip install "rfdetr[train,onnx]"
  ~/rfdetr-venv/bin/python scripts/roboflow/train_rfdetr.py <cartella dataset> [--modello medium] [--risoluzione 768]
      [--epoche 60] [--batch 4] [--accumula 4] [--uscita runs/rfdetr]
  ~/rfdetr-venv/bin/python scripts/roboflow/train_rfdetr.py --solo-export <checkpoint.pth> --modello medium --risoluzione 768

<cartella dataset>: l'export «COCO» di Roboflow decompresso (train/ valid/ test/ con _annotations.coco.json), o la
cartella scritta da prepare_dataset.py dopo la correzione. Modelli: nano, small, medium, base, large (quelli che la
versione di rfdetr installata conosce). La risoluzione deve essere un multiplo di 32 (di 56 per «base»): più alta =
pallone più visibile ma più lento (circa il quadrato del rapporto).

Alla fine stampa dove sono l'ONNX, la sua dimensione d'ingresso e le classi nell'ordine delle uscite, e scrive
accanto all'ONNX `classi.json` ({indice: nome}), che scripts/roboflow/install_model.py legge da solo.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SIZES = {"nano": "RFDETRNano", "small": "RFDETRSmall", "medium": "RFDETRMedium", "base": "RFDETRBase", "large": "RFDETRLarge"}


def need_rfdetr():
    try:
        import rfdetr
    except ImportError:
        raise SystemExit("Manca il pacchetto «rfdetr». In un ambiente a parte (non quello del motore):\n"
                         "  python3 -m venv ~/rfdetr-venv && ~/rfdetr-venv/bin/pip install \"rfdetr[train,onnx]\"\n"
                         "poi rilancia lo script con ~/rfdetr-venv/bin/python. Su Colab: !pip install \"rfdetr[train,onnx]\"") from None
    return rfdetr


def model_class(rfdetr, size: str):
    name = SIZES[size]
    cls = getattr(rfdetr, name, None)
    if cls is None:
        have = [k for k, v in SIZES.items() if hasattr(rfdetr, v)]
        raise SystemExit(f"Questa versione di rfdetr non ha il modello «{size}». Disponibili: {', '.join(have)}")
    return cls


def check_dataset(folder: Path) -> list[str]:
    """Class names in the order rfdetr gives them (categories by id, without Roboflow's parent category)."""
    ann = folder / "train" / "_annotations.coco.json"
    if not ann.is_file():
        raise SystemExit(f"Non trovo {ann}: indica la cartella dell'export COCO di Roboflow (con train/ valid/ test/).")
    if not (folder / "valid" / "_annotations.coco.json").is_file():
        raise SystemExit("Manca valid/: in Roboflow crea la versione con una parte «Valid» (una gara intera, mai fotogrammi della stessa gara del train).")
    doc = json.loads(ann.read_text(encoding="utf-8"))
    used = {a["category_id"] for a in doc["annotations"]}
    cats = sorted(doc["categories"], key=lambda c: c["id"])
    parents = {c.get("supercategory") for c in cats if c.get("supercategory") not in (None, "none", "") and c.get("supercategory") != c["name"]}
    names = [c["name"] for c in cats if not (c["name"] in parents and c["id"] not in used)]
    print(f"Dataset {folder}: {len(doc['images'])} immagini di train, classi {names}")
    return names


def export(model, out: Path, resolution: int) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    path = model.export(output_dir=str(out), verbose=False)
    path = Path(path) if path else next(out.glob("*.onnx"))
    names = list(getattr(model, "class_names", []) or [])
    (path.parent / "classi.json").write_text(json.dumps({str(k): v for k, v in enumerate(names)}, ensure_ascii=False, indent=1), encoding="utf-8")
    try:
        import onnxruntime as ort

        s = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        shape = s.get_inputs()[0].shape
        outs = ", ".join(f"{o.name} {o.shape}" for o in s.get_outputs())
    except ImportError:
        shape, outs = [1, 3, resolution, resolution], "(onnxruntime non installato: non controllate)"
    print(f"\nONNX: {path}\n  ingresso {shape} · uscite {outs}\n  classi (indice → nome): {dict(enumerate(names))}")
    print(f"Poi, con il Python del motore:\n  engine/.venv/bin/python scripts/roboflow/install_model.py {path} --dataset \"<nome e licenza del dataset>\"")
    return path


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="train_rfdetr.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("dataset", type=Path, nargs="?")
    p.add_argument("--modello", choices=tuple(SIZES), default="medium")
    p.add_argument("--risoluzione", type=int, default=None, help="lato dell'ingresso in pixel (predefinito: quello del modello)")
    p.add_argument("--epoche", type=int, default=60)
    p.add_argument("--batch", type=int, default=4)
    p.add_argument("--accumula", type=int, default=4, help="passi accumulati (batch effettivo = batch × accumula)")
    p.add_argument("--lr", type=float, default=1e-4)
    p.add_argument("--uscita", type=Path, default=Path("runs/rfdetr"))
    p.add_argument("--da-zero", action="store_true", help="senza i pesi preaddestrati (solo per provare lo script)")
    p.add_argument("--solo-export", type=Path, metavar="CHECKPOINT", help="esporta in ONNX un checkpoint già addestrato")
    a = p.parse_args(argv)
    if a.dataset is None and a.solo_export is None:
        p.print_help()
        return 1
    rfdetr = need_rfdetr()
    cls = model_class(rfdetr, a.modello)
    kwargs = {"resolution": a.risoluzione} if a.risoluzione else {}
    if a.solo_export:
        model = cls(pretrain_weights=str(a.solo_export), **kwargs)
        export(model, a.uscita / "onnx", a.risoluzione or 0)
        return 0
    check_dataset(a.dataset)
    model = cls(**kwargs, **({"pretrain_weights": None} if a.da_zero else {}))
    model.train(dataset_dir=str(a.dataset), epochs=a.epoche, batch_size=a.batch, grad_accum_steps=a.accumula, lr=a.lr,
                output_dir=str(a.uscita))
    best = next((a.uscita / n for n in ("checkpoint_best_total.pth", "checkpoint_best_ema.pth", "checkpoint_best_regular.pth")
                 if (a.uscita / n).is_file()), None)
    if best is not None:
        model = cls(pretrain_weights=str(best), **kwargs)
        print(f"Miglior checkpoint: {best}")
    export(model, a.uscita / "onnx", a.risoluzione or 0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
