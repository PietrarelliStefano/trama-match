"""Cosa dice una pre-analisi già fatta: stacchi al minuto, persone per campione, buchi del pallone, origine e qualità
delle calibrazioni, durata delle tracce. Legge solo il file, non modifica nulla; funziona anche sulle analisi vecchie
(i numeri che richiedono i campi nuovi mancano).

    engine/.venv/bin/python scripts/eval/diagnose.py <Dati/progetti/<gara>/cache/analysis/<video>.json.gz> [...]

I numeri da mandare: tutto ciò che stampa.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision import pipeline  # noqa: E402


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    for arg in sys.argv[1:]:
        path = Path(arg)
        if not path.is_file():
            print(f"File non trovato: {path}")
            continue
        doc = pipeline.load(path)
        s = pipeline.summary(doc, diagnose=True)
        analysable = max(1, s["analysable"])
        print(f"{path.name}: {s['samples']} campioni, {s['analysable']} analizzabili ({s['analysable'] / max(1, s['samples']):.0%}), "
              f"calibrati {s['calibrated'] / analysable:.1%}, palla vista {s['with_ball'] / analysable:.1%}, tempo {s['elapsed']} s")
        print(f"   inquadrature: {s['shots']}")
        print(f"   stacchi: {s.get('cuts', 0)} ({s.get('cuts_per_min', 0)} al minuto)")
        people = s.get("persons_per_sample")
        if people:
            print(f"   persone per campione: mediana {people['median']:.0f}, media {people['mean']}, meno di 16 nel {people['under_16']:.1%} dei campioni")
        print(f"   tracce: {s['tracks']}, durata mediana {s.get('track_median_s', 0)} s" + (f"; ricollegamento: {json.dumps(s['relinked'])}" if s.get("relinked") else ""))
        print(f"   buchi del pallone (da quando sparisce a quando torna): {json.dumps(s.get('ball_gaps', {}), ensure_ascii=False)}; palloni di riserva scartati {s.get('spare_balls', 0)}")
        for key, label in (("calibration", "origine delle calibrazioni"), ("keypoints_only_share", "quota solo punti"), ("align", "punteggio sulle linee"),
                           ("confidence", "fiducia dei riquadri"), ("ball_estimated", "pallone stimato (campioni)"), ("ball_between_samples", "pallone visto tra due campioni"),
                           ("smoothed", "levigatura"), ("calibration_checked", "calibrazioni controllate"), ("options", "opzioni diverse dai predefiniti")):
            if key in s:
                print(f"   {label}: {json.dumps(s[key], ensure_ascii=False)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
