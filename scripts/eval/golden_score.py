"""Misura la pre-analisi sul «set d'oro» corretto a mano (vedi golden_frames.py).

    engine/.venv/bin/python scripts/eval/golden_score.py <set_oro.json> [riquadri=<coco corretto.json>] [campo=<coco keypoints corretto.json>]
        [corretto=<set_oro corretto.json>] [fotogrammi=1-100,120] [iou=0.5] [palla_px=10]

Il modello è ciò che sta in `set_oro.json` (scritto da golden_frames.py). La verità può arrivare in due modi:
- `riquadri=`: i riquadri corretti in COCO (un file, oppure la cartella dell'export di Roboflow decompresso: si leggono
  tutti i suoi `_annotations.coco.json`, uno per parte) (esportati da CVAT «COCO 1.0», stesse categorie e stessi nomi dei file);
  oppure l'export «COCO» di Roboflow con le 4 classi ball / goalkeeper / player / referee (docs/ROBOFLOW.md: nomi dei
  file e immagini ridimensionate vanno bene, senza squadra);
  `campo=`: i punti del campo corretti in «COCO Keypoints 1.0» (categoria `campo`, punti `p00`…`p28`);
- `corretto=`: un file con la stessa forma di `set_oro.json` (per ogni fotogramma `objs` con `box` e `category`,
  `ball`, `pitch_points`), per chi corregge con un altro strumento.
`fotogrammi=`: solo questi fotogrammi (il numero all'inizio del nome del file, 0001…), per misurare solo quelli già
corretti quando l'export ne contiene anche di non corretti. Lo script avvisa se nella verità ci sono fotogrammi uguali
in tutto a ciò che ha visto il modello: di solito sono quelli caricati e non ancora corretti.
Si possono dare anche solo i riquadri o solo il campo (la versione ridotta: 60 fotogrammi coi riquadri, 200 con la
sola calibrazione): si misura ciò che c'è, sui soli fotogrammi presenti nella verità.

Stampa (e scrive in `<set_oro>.misure.json`):
- per classe (persone tutte insieme, giocatore, portiere, arbitro): trovati (richiamo) e giusti (precisione), con
  un riquadro abbinato a uno vero quando si sovrappongono almeno `iou`;
- pallone: trovato entro `palla_px` pixel (richiamo e precisione), su immagini 1280×720;
- squadra giusta tra i giocatori abbinati (i colori 0/1 del modello si abbinano alle squadre vere nel modo migliore);
- calibrazione: errore in metri di ogni punto del campo corretto, passato per l'omografia del modello (mediana, 90°
  percentile, quota oltre 3 m), e gli stessi numeri per fotogramma (mediana dei suoi punti), divisi per origine.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision.pitch import VERTICES  # noqa: E402


def iou(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    x1, y1 = np.maximum(a[:, None, 0], b[None, :, 0]), np.maximum(a[:, None, 1], b[None, :, 1])
    x2, y2 = np.minimum(a[:, None, 2], b[None, :, 2]), np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area = lambda v: (v[:, 2] - v[:, 0]) * (v[:, 3] - v[:, 1])  # noqa: E731
    return inter / (area(a)[:, None] + area(b)[None] - inter + 1e-9)


# The four classes of a Roboflow project (docs/ROBOFLOW.md) are accepted for the truth too, without the team.
ENGLISH = {"player": "giocatore", "goalkeeper": "portiere", "referee": "arbitro", "ball": "pallone"}
SIZE = (1280, 720)


def split(category: str) -> tuple[str, int]:
    """("giocatore" | "portiere" | "arbitro" | "pallone", team 0 / 1 / -1)."""
    if category.lower() in ENGLISH:
        return ENGLISH[category.lower()], -1
    kind, _, team = category.partition("_")
    return kind, int(team) if team in ("0", "1") else -1


def frame_key(name: str) -> str:
    """The same frame whatever the tool did to its name: golden_frames.py names start with a 4-digit number
    (`0001_00012.3.png`), which Roboflow keeps while renaming the rest (`0001_00012-3_png.rf.<hash>.jpg`)."""
    base = Path(name).name
    head = base.split("_", 1)[0]
    return head if len(head) == 4 and head.isdigit() else base


def from_coco(boxes: dict[str, Any] | None, pitch: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """{file name: {"objs": [...], "ball": [x, y] | None, "pitch_points": [...]}} with only what the files hold."""
    out: dict[str, dict[str, Any]] = {}
    if boxes is not None:
        names = {c["id"]: c["name"] for c in boxes["categories"]}
        files = {im["id"]: im["file_name"] for im in boxes["images"]}
        # Pictures resized by the labelling tool: boxes back to 1280×720.
        scale = {im["id"]: (SIZE[0] / im["width"], SIZE[1] / im["height"]) if im.get("width") and im.get("height") else (1.0, 1.0)
                 for im in boxes["images"]}
        for name in files.values():
            out.setdefault(frame_key(name), {})["objs"] = []
            out[frame_key(name)]["ball"] = None
        for a in boxes["annotations"]:
            if a["category_id"] not in names or split(names[a["category_id"]])[0] not in ("giocatore", "portiere", "arbitro", "pallone"):
                continue   # e.g. the parent category of a Roboflow export
            frame = out[frame_key(files[a["image_id"]])]
            sx, sy = scale[a["image_id"]]
            x, y, w, h = a["bbox"]
            x, y, w, h = x * sx, y * sy, w * sx, h * sy
            if split(names[a["category_id"]])[0] == "pallone":
                frame["ball"] = [x + w / 2, y + h / 2]
            else:
                frame["objs"].append({"box": [x, y, x + w, y + h], "category": names[a["category_id"]]})
    if pitch is not None:
        files = {im["id"]: im["file_name"] for im in pitch["images"]}
        order = {}
        for c in pitch["categories"]:
            order[c["id"]] = [int(n[1:]) if n[:1] == "p" and n[1:].isdigit() else k for k, n in enumerate(c.get("keypoints", []))]
        for a in pitch["annotations"]:
            kp = a["keypoints"]
            idx = order.get(a["category_id"]) or list(range(len(kp) // 3))
            points = [[idx[k], kp[3 * k], kp[3 * k + 1]] for k in range(len(kp) // 3) if kp[3 * k + 2] > 0]
            out.setdefault(frame_key(files[a["image_id"]]), {})["pitch_points"] = points
    return out


def parse_frames(spec: str) -> set[str]:
    """"1-100,120" → {"0001", …, "0100", "0120"} (the keys of `frame_key`)."""
    keys: set[str] = set()
    for part in spec.replace(" ", "").split(","):
        if not part:
            continue
        lo, _, hi = part.partition("-")
        for n in range(int(lo), int(hi or lo) + 1):
            keys.add(f"{n:04d}")
    return keys


def same_as_model(model: dict[str, Any], truth: dict[str, dict[str, Any]], px: float = 2.0) -> list[str]:
    """Truth frames whose boxes and ball are those the model saw, within `px`: most likely uploaded with the model's
    boxes and never corrected (a frame where the model got all 20-odd people and the ball right is rare)."""
    out = []
    for f in model["frames"]:
        key = frame_key(f["file"])
        t = truth.get(key)
        if t is None or "objs" not in t or len(t["objs"]) != len(f["objs"]) or not f["objs"]:
            continue
        if (t.get("ball") is None) != (f["ball"] is None):
            continue
        if f["ball"] is not None and np.hypot(f["ball"][0] - t["ball"][0], f["ball"][1] - t["ball"][1]) > px:
            continue
        mine = sorted(tuple(o["box"]) for o in f["objs"])
        theirs = sorted(tuple(o["box"]) for o in t["objs"])
        if all(max(abs(a - b) for a, b in zip(m, n)) <= px for m, n in zip(mine, theirs)):
            out.append(key)
    return out


def score(model: dict[str, Any], truth: dict[str, dict[str, Any]], min_iou: float = 0.5, ball_px: float = 10.0) -> dict[str, Any]:
    counts = {k: {"tp": 0, "model": 0, "truth": 0} for k in ("persone", "giocatore", "portiere", "arbitro", "pallone")}
    team_pairs: list[tuple[int, int]] = []
    point_err: list[float] = []
    frame_err: list[tuple[float, str]] = []
    used = {"riquadri": 0, "campo": 0}
    for f in model["frames"]:
        t = truth.get(frame_key(f["file"]))
        if t is None:
            continue
        if "objs" in t:
            used["riquadri"] += 1
            mo = [(np.array(o["box"], float), *split(o["category"])) for o in f["objs"]]
            to = [(np.array(o["box"], float), *split(o["category"])) for o in t["objs"]]
            counts["persone"]["model"] += len(mo)
            counts["persone"]["truth"] += len(to)
            for _, kind, _ in mo:
                counts[kind]["model"] += 1
            for _, kind, _ in to:
                counts[kind]["truth"] += 1
            if mo and to:
                overlap = iou(np.array([m[0] for m in mo]), np.array([x[0] for x in to]))
                rows, cols = linear_sum_assignment(-overlap)
                for r, c in zip(rows, cols):
                    if overlap[r, c] < min_iou:
                        continue
                    counts["persone"]["tp"] += 1
                    if mo[r][1] == to[c][1]:
                        counts[mo[r][1]]["tp"] += 1
                    if mo[r][1] != "arbitro" and to[c][1] != "arbitro" and mo[r][2] in (0, 1) and to[c][2] in (0, 1):
                        team_pairs.append((mo[r][2], to[c][2]))
            counts["pallone"]["model"] += f["ball"] is not None
            counts["pallone"]["truth"] += t.get("ball") is not None
            if f["ball"] is not None and t.get("ball") is not None:
                counts["pallone"]["tp"] += float(np.hypot(f["ball"][0] - t["ball"][0], f["ball"][1] - t["ball"][1])) <= ball_px
        if t.get("pitch_points") and f.get("H"):
            used["campo"] += 1
            Hm = np.array(f["H"], float).reshape(3, 3)
            errs = []
            for idx, x, y in t["pitch_points"]:
                p = Hm @ np.array([x, y, 1.0])
                if abs(p[2]) < 1e-9 or not 0 <= int(idx) < len(VERTICES):
                    continue
                errs.append(float(np.hypot(p[0] / p[2] - VERTICES[int(idx)][0], p[1] / p[2] - VERTICES[int(idx)][1])))
            if errs:
                point_err += errs
                frame_err.append((float(np.median(errs)), f.get("cs") or "?"))
    out: dict[str, Any] = {"fotogrammi": used, "classi": {}}
    for name, c in counts.items():
        out["classi"][name] = {"veri": c["truth"], "del_modello": c["model"],
                               "richiamo": round(c["tp"] / c["truth"], 3) if c["truth"] else None,
                               "precisione": round(c["tp"] / c["model"], 3) if c["model"] else None}
    if team_pairs:
        same = sum(1 for a, b in team_pairs if a == b)
        out["squadra"] = {"abbinati": len(team_pairs), "giusta": round(max(same, len(team_pairs) - same) / len(team_pairs), 3)}

    def summary(values: list[float]) -> dict[str, float]:
        v = np.array(values)
        return {"n": len(v), "mediana_m": round(float(np.median(v)), 2), "p90_m": round(float(np.quantile(v, 0.9)), 2),
                "oltre_3_m": round(float(np.mean(v > 3)), 3)}

    if point_err:
        out["calibrazione"] = {"punti": summary(point_err), "fotogrammi": summary([e for e, _ in frame_err]),
                               "per_origine": {src: summary([e for e, s in frame_err if s == src]) for src in sorted({s for _, s in frame_err})}}
    return out


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    args = dict(a.split("=", 1) for a in sys.argv[2:] if "=" in a)
    path = Path(sys.argv[1])
    model = json.loads(path.read_text(encoding="utf-8"))
    load = lambda key: json.loads(Path(args[key]).read_text(encoding="utf-8")) if args.get(key) else None  # noqa: E731
    if args.get("corretto"):
        truth = {frame_key(f["file"]): f for f in load("corretto")["frames"]}
    elif args.get("riquadri") and Path(args["riquadri"]).is_dir():
        # A Roboflow export unzipped: one _annotations.coco.json per part (train / valid / test), all of them count.
        files = sorted(Path(args["riquadri"]).rglob("_annotations.coco.json"))
        if not files:
            print(f"Nessun _annotations.coco.json in {args['riquadri']}: è la cartella dell'export COCO di Roboflow?")
            return 1
        truth = {}
        for file in files:
            part = from_coco(json.loads(file.read_text(encoding="utf-8")), None)
            print(f"  {file.relative_to(args['riquadri'])}: {len(part)} fotogrammi")
            truth.update(part)
        if args.get("campo"):
            for key, value in from_coco(None, load("campo")).items():
                truth.setdefault(key, {}).update(value)
    elif args.get("riquadri") or args.get("campo"):
        truth = from_coco(load("riquadri"), load("campo"))
    else:
        print("Indica la verità: riquadri=<coco.json> e/o campo=<coco keypoints.json>, oppure corretto=<set_oro corretto.json>.")
        return 1
    if args.get("fotogrammi"):
        keep = parse_frames(args["fotogrammi"])
        truth = {k: v for k, v in truth.items() if k in keep}
    untouched = same_as_model(model, truth)
    if untouched:
        print(f"Attenzione: {len(untouched)} fotogrammi della verità sono uguali a ciò che ha visto il modello, forse non ancora"
              f" corretti ({', '.join(sorted(untouched)[:12])}{'…' if len(untouched) > 12 else ''}). Se è così, misura solo quelli"
              " corretti con fotogrammi=<da-a>.")
    result = score(model, truth, float(args.get("iou", 0.5)), float(args.get("palla_px", 10)))
    print(f"Fotogrammi coi riquadri corretti: {result['fotogrammi']['riquadri']}, con il campo corretto: {result['fotogrammi']['campo']}")
    for name, c in result["classi"].items():
        if c["veri"] or c["del_modello"]:
            pct = lambda v: "—" if v is None else f"{v:.1%}"  # noqa: E731
            print(f"  {name:10s} veri {c['veri']:5d} · del modello {c['del_modello']:5d} · trovati {pct(c['richiamo'])} · giusti {pct(c['precisione'])}")
    if "squadra" in result:
        print(f"  squadra giusta: {result['squadra']['giusta']:.1%} di {result['squadra']['abbinati']} giocatori abbinati")
    if "calibrazione" in result:
        c = result["calibrazione"]
        print(f"  calibrazione, per punto: mediana {c['punti']['mediana_m']} m, p90 {c['punti']['p90_m']} m, oltre 3 m {c['punti']['oltre_3_m']:.1%} ({c['punti']['n']} punti)")
        print(f"  calibrazione, per fotogramma: mediana {c['fotogrammi']['mediana_m']} m, p90 {c['fotogrammi']['p90_m']} m, oltre 3 m {c['fotogrammi']['oltre_3_m']:.1%}")
        names = {"l": "linee", "k": "solo punti", "p": "portata dalla camera", "b": "a ritroso", "r": "sostituita", "?": "non nota"}
        for src, v in c["per_origine"].items():
            print(f"     {names.get(src, src)}: {v['n']} fotogrammi, mediana {v['mediana_m']} m, oltre 3 m {v['oltre_3_m']:.1%}")
    out = path.with_suffix(".misure.json")
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Scritto {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
