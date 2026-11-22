"""Prova le opzioni della pre-analisi «da provare sul video» su un tratto di una partita vera: com'è ora contro ogni
variante, con i numeri da confrontare. Non tocca le gare né le impostazioni: analizza e stampa.

    engine/.venv/bin/python scripts/eval/compare_options.py <video> [inizio=600] [durata=600] [prova=<varianti>]
        [modelli=<cartella dei modelli>] [uscita=<cartella>]
    engine/.venv/bin/python scripts/eval/compare_options.py sintetico=1 [durata=30]     (senza video né modelli: prova lo script)

`inizio`, `durata`: il tratto, in secondi (predefinito: 10 minuti dal 10°). Scegli un tratto di gioco normale.
`prova`: le varianti da provare, separate da «;», ognuna una lista di opzioni separate da «,» (vedi
engine/trama_match/vision/options.py). Senza `prova` si provano, una alla volta:
    smooth_positions=false,…         com'era prima di novembre 2026: senza levigatura delle posizioni, pallone stimato,
                                     squadra nel tracciamento e divisione sul colore (ciò che è acceso da allora)
    ball_tiles_after_reject          ritagli del pallone anche quando i candidati dell'immagine intera sono scartati
    ball_fps=10                      pallone cercato anche tra due campioni, quando è veloce o perso
    detect_tiles                     giocatori e pallone da due ritagli dell'immagine 720p (2 esecuzioni del rilevatore)
    detect_tiles,detect_height=1080  lo stesso dall'immagine 1080p
    detect_low_conf=0.1              riquadri deboli usati per continuare le tracce
    track_kalman                     filtro di Kalman nel tracciamento
    calib_check_neighbours           calibrazioni «solo punti» in disaccordo coi vicini sostituite
    calib_smooth                     calibrazioni levigate dentro l'inquadratura
    team_l_weight=0.5,team_window_s=900   colori delle squadre: meno peso alla luminosità, centri ogni 15 minuti
Ogni variante è un'analisi intera del tratto: sul Mac qualche minuto ciascuna (lo script dice quanto manca).
`uscita`: se indicata, ogni analisi viene salvata lì (`<variante>.json.gz`) per guardarla dopo.

Numeri stampati per ogni variante (quelli da mandare):
- tempo totale e millisecondi per campione;
- palla vista % (dei campioni analizzabili), palla stimata, palla vista tra due campioni;
- persone per campione (mediana e media), quota di campioni con meno di 16;
- durata mediana di una traccia prima del ricollegamento e dopo;
- stacchi al minuto; calibrati %, quota «solo punti», calibrazioni sostituite;
- giocatori senza squadra %.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision import options as vision_options  # noqa: E402
from trama_match.vision import pipeline  # noqa: E402

# What November 2026 switched on (validated on simulated data only): all off = the pre-analysis as it was before.
BEFORE = "smooth_positions=false,ball_estimate=false,track_team_weight=0,team_split_on_color=false"
DEFAULT_TRIALS = (BEFORE + ";ball_tiles_after_reject;ball_fps=10;detect_tiles;detect_tiles,detect_height=1080;detect_low_conf=0.1;"
                  "track_kalman;calib_check_neighbours;calib_smooth;team_l_weight=0.5,team_window_s=900")


def parse(trial: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for part in (p.strip() for p in trial.split(",") if p.strip()):
        name, _, value = part.partition("=")
        if not value:
            out[name] = True
        elif value.lower() in ("true", "false", "si", "no"):
            out[name] = value.lower() in ("true", "si")
        else:
            out[name] = float(value) if "." in value else int(value)
    return out


def figures(doc: dict[str, Any], elapsed: float) -> dict[str, Any]:
    s = pipeline.summary(doc, diagnose=True)
    objs = [o for x in doc["samples"] if x["shot"] in pipeline.ANALYSABLE for o in x["objs"] if o[1] != pipeline.REFEREE and o[2] != -3]
    analysable = max(1, s["analysable"])
    people = s.get("persons_per_sample") or {}
    cal = s.get("calibration") or {}
    return {
        "s": elapsed, "ms": elapsed / max(1, s["samples"]) * 1000,
        "palla": s["with_ball"] / analysable, "stimata": s.get("ball_estimated", 0), "tra_campioni": s.get("ball_between_samples", 0),
        "persone": (people.get("median", 0), people.get("mean", 0), people.get("under_16", 0)),
        "traccia": ((doc.get("relinked") or {}).get("median_before_s", 0), s.get("track_median_s", 0)),
        "stacchi": s.get("cuts_per_min", 0), "calibrati": s["calibrated"] / analysable,
        "solo_punti": s.get("keypoints_only_share", 0), "sostituite": cal.get("replaced", 0),
        "senza_squadra": float(np.mean([o[2] not in (0, 1) for o in objs])) if objs else 0.0,
        "analizzabili": s["analysable"], "campioni": s["samples"],
    }


def line(name: str, f: dict[str, Any]) -> str:
    return (f"{name}\n"
            f"   tempo {f['s']:.0f} s ({f['ms']:.0f} ms a campione, {f['campioni']} campioni, {f['analizzabili']} analizzabili)\n"
            f"   palla vista {f['palla']:.1%} · stimata in {f['stimata']} campioni · vista tra due campioni {f['tra_campioni']}\n"
            f"   persone per campione: mediana {f['persone'][0]:.0f}, media {f['persone'][1]:.1f}, meno di 16 nel {f['persone'][2]:.1%}\n"
            f"   traccia: mediana {f['traccia'][0]:.1f} s prima del ricollegamento, {f['traccia'][1]:.1f} s dopo\n"
            f"   stacchi {f['stacchi']:.2f} al minuto · calibrati {f['calibrati']:.1%} · solo punti {f['solo_punti']:.1%} · sostituite {f['sostituite']}\n"
            f"   giocatori senza squadra {f['senza_squadra']:.1%}")


def main() -> int:
    args = dict(a.split("=", 1) for a in sys.argv[1:] if "=" in a)
    paths = [a for a in sys.argv[1:] if "=" not in a]
    synthetic = args.get("sintetico") in ("1", "si", "true")
    if not paths and not synthetic:
        print(__doc__)
        return 1
    start, duration = float(args.get("inizio", 0 if synthetic else 600)), float(args.get("durata", 30 if synthetic else 600))
    trials = [t for t in args.get("prova", DEFAULT_TRIALS).split(";") if t.strip()]
    for t in trials:
        _, unknown = vision_options.resolve(parse(t))
        if unknown:
            print(f"Opzione non riconosciuta in «{t}»: {', '.join(unknown)}. Nomi validi: {', '.join(vision_options.DEFAULTS)}")
            return 1
    if synthetic:
        from trama_match.vision import synthetic as sy

        detector, pitch = sy.FakeDetector(miss=0.08, weak=0.5, ball_seen=0.5, ball_seen_tile=0.8), sy.FakePitch(sigma=3.0)
        models = pipeline.Models(detector, pitch)
        pipeline.read_frames = sy.reader(sy.Scene(), detector, pitch, duration)
        video = Path("sintetico")
        print("Scena sintetica con modelli finti: serve solo a provare lo script, i numeri non dicono nulla del video vero.")
    else:
        import os

        from trama_match.vision import models as vision_models

        video = Path(paths[0])
        if not video.is_file():
            print(f"Video non trovato: {video}")
            return 1
        if args.get("modelli"):
            home = Path(args["modelli"]).parent
        elif os.environ.get("MATCHMIND_HOME"):
            home = Path(os.environ["MATCHMIND_HOME"])
        else:
            sibling = Path(__file__).resolve().parents[3] / "Dati"
            home = sibling if sibling.is_dir() else Path.home() / "MatchMind"
        if not vision_models.describe(home)["installed"]:
            print(f"Modelli AI non trovati in {home / 'models'}: installali con ./scripts/install-ai.sh o indica modelli=<cartella>.")
            return 1
        models = vision_models.load(home)
    out_dir = Path(args["uscita"]) if args.get("uscita") else None
    runs = [("com'è ora", {})] + [(t, parse(t)) for t in trials]
    print(f"{video.name}: da {start:g} s per {duration:g} s, {len(runs)} analisi.")
    results: list[tuple[str, dict[str, Any]]] = []
    for k, (name, options) in enumerate(runs):
        began = time.monotonic()
        doc = pipeline.analyze(video, models, fps=5.0, duration=duration, options=options, start=start)
        took = time.monotonic() - began
        if out_dir is not None:
            safe = "".join(c if c.isalnum() else "_" for c in name)
            pipeline.save(doc, out_dir / f"{k:02d}_{safe}.json.gz")
        results.append((name, figures(doc, took)))
        print(line(name, results[-1][1]), flush=True)
        if k == 0 and len(runs) > 1:
            print(f"   (mancano circa {took * (len(runs) - 1) / 60:.0f} minuti, di più per le varianti coi ritagli)", flush=True)
    base = results[0][1]
    print("\nIn breve, rispetto a com'è ora:")
    for name, f in results[1:]:
        print(f"  {name}: tempo ×{f['s'] / max(base['s'], 1e-6):.2f} · palla vista {base['palla']:.1%} → {f['palla']:.1%} · persone {base['persone'][1]:.1f} → {f['persone'][1]:.1f}"
              f" · traccia prima del ricollegamento {base['traccia'][0]:.1f} → {f['traccia'][0]:.1f} s · senza squadra {base['senza_squadra']:.1%} → {f['senza_squadra']:.1%}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
