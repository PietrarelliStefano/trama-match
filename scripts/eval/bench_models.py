"""Tempi dei modelli AI su questo computer, con i diversi modi in cui ONNX Runtime può eseguirli.

    engine/.venv/bin/python scripts/eval/bench_models.py [cartella dei modelli] [giri=20]

Senza argomenti cerca i modelli dove li cerca MatchMind (`Dati/models` accanto al programma, oppure
`~/MatchMind/models`, o `$MATCHMIND_HOME/models`). Non modifica nulla e funziona anche senza modelli (lo dice ed esce).

Per rilevatore (`detector`), rilevatore RF-DETR se installato (`detector_rfdetr`, docs/ROBOFLOW.md) e punti del campo (`pitch`) stampa i millisecondi per immagine (mediana e minimo su
`giri` esecuzioni, dopo 3 di riscaldamento) con:
- CPUExecutionProvider;
- CoreMLExecutionProvider (com'è usato oggi dal programma, se disponibile);
- CoreMLExecutionProvider con {"ModelFormat": "MLProgram"} (e con "MLComputeUnits": "ALL").
In fondo: quanto durerebbe la pre-analisi di una partita (28.850 campioni) con 1, 2 e 3 esecuzioni del rilevatore
per campione, cioè com'è oggi, con i due ritagli sempre, e con ritagli + immagine intera.
I numeri da mandare: tutto ciò che stampa (sono poche righe).
"""

from __future__ import annotations

import json
import os
import platform
import statistics
import sys
import time
from pathlib import Path

SAMPLES = 28_850   # a whole match at 5 samples a second


def models_dir() -> Path:
    args = [a for a in sys.argv[1:] if "=" not in a]
    if args:
        return Path(args[0])
    if os.environ.get("MATCHMIND_HOME"):
        return Path(os.environ["MATCHMIND_HOME"]) / "models"
    sibling = Path(__file__).resolve().parents[3] / "Dati"
    return (sibling if sibling.is_dir() else Path.home() / "MatchMind") / "models"


def main() -> int:
    runs = next((int(a.split("=")[1]) for a in sys.argv[1:] if a.startswith("giri=")), 20)
    folder = models_dir()
    try:
        import numpy as np
        import onnxruntime as ort
    except ImportError as exc:
        print(f"Manca un pacchetto del motore ({exc.name}): lancia lo script con engine/.venv/bin/python.")
        return 1
    print(f"Computer: {platform.platform()} · {platform.machine()} · {os.cpu_count()} core · onnxruntime {ort.__version__}")
    available = ort.get_available_providers()
    print("Modi disponibili:", ", ".join(available))
    try:
        info = json.loads((folder / "models.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        print(f"Modelli non trovati in {folder}: installali con ./scripts/install-ai.sh, oppure indica la cartella come primo argomento.")
        return 0
    configs: list[tuple[str, list]] = [("CPU", ["CPUExecutionProvider"])]
    if "CoreMLExecutionProvider" in available:
        configs += [
            ("CoreML (come oggi)", ["CoreMLExecutionProvider", "CPUExecutionProvider"]),
            ("CoreML MLProgram", [("CoreMLExecutionProvider", {"ModelFormat": "MLProgram"}), "CPUExecutionProvider"]),
            ("CoreML MLProgram, tutte le unità", [("CoreMLExecutionProvider", {"ModelFormat": "MLProgram", "MLComputeUnits": "ALL"}), "CPUExecutionProvider"]),
        ]
    else:
        print("CoreML non è disponibile qui (non è un Mac, o onnxruntime senza CoreML): solo CPU.")
    best: dict[str, float] = {}
    for name in ("detector", "detector_rfdetr", "pitch"):
        entry = info.get(name)
        path = folder / entry["file"] if entry else None
        if path is None or not path.is_file():
            if name != "detector_rfdetr":
                print(f"{name}: file mancante, saltato.")
            continue
        size = int(entry.get("imgsz", 640))
        blob = np.random.default_rng(0).random((1, 3, size, size), dtype=np.float32)
        print(f"\n{name} ({path.name}, {path.stat().st_size / 1e6:.0f} MB, ingresso {size}×{size})")
        for label, providers in configs:
            try:
                options = ort.SessionOptions()
                options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                started = time.perf_counter()
                session = ort.InferenceSession(str(path), sess_options=options, providers=providers)
                feed = {session.get_inputs()[0].name: blob}
                for _ in range(3):
                    session.run(None, feed)
                ready = time.perf_counter() - started
                times = []
                for _ in range(runs):
                    t = time.perf_counter()
                    session.run(None, feed)
                    times.append((time.perf_counter() - t) * 1000)
                used = session.get_providers()[0]
                median = statistics.median(times)
                print(f"  {label:34s} mediana {median:7.1f} ms · minimo {min(times):7.1f} ms · pronto in {ready:5.1f} s · eseguito con {used}")
                if name.startswith("detector"):
                    best[f"{label} · {name}"] = median
            except Exception as exc:  # noqa: BLE001 - a provider that fails must not hide the others
                print(f"  {label:34s} non riuscito: {type(exc).__name__}: {str(exc)[:160]}")
    for which in ("detector", "detector_rfdetr"):
        mine = {k: v for k, v in best.items() if k.endswith(f"· {which}")}
        if not mine:
            continue
        label, ms = min(mine.items(), key=lambda kv: kv[1])
        print(f"\nPartita intera ({SAMPLES} campioni), solo {which}, col modo più veloce ({label}, {ms:.1f} ms):")
        for n, what in ((1, "com'è oggi (più i ritagli del pallone quando serve)"), (2, "due ritagli sempre"), (3, "due ritagli + immagine intera")):
            print(f"  {n} esecuzion{'e' if n == 1 else 'i'} per campione: {SAMPLES * n * ms / 60000:5.1f} minuti · {what}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
