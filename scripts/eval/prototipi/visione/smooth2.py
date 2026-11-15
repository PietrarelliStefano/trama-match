import sys, gzip, json, copy, numpy as np
sys.path.insert(0, "/tmp/claude-0/vis/scripts"); sys.path.insert(0, "/home/user/matchmind/engine"); sys.path.insert(0, "/home/user/matchmind/scripts/eval")
from degrade_tracks import degrade
from smooth import rts
doc = json.load(gzip.open("/tmp/claude-0/vis/metrica/metrica1/analysis.json.gz")); doc["samples"] = doc["samples"][:6000]
clean = {(i, o[0]): o[7] for i, s in enumerate(doc["samples"]) for o in s["objs"] if o[7]}
for label, kw in (("default (drift 1, jitter 1)", {}), ("no drift", {"drift_m": 0.0}), ("no jumps", {"jump": 0.0})):
    deg, truth = degrade(copy.deepcopy(doc), 1, **kw)
    tracks = {}
    for i, s in enumerate(deg["samples"]):
        for o in s["objs"]:
            if o[7] and (i, truth[o[0]]) in clean: tracks.setdefault(o[0], []).append((s["t"], o[7], clean[(i, truth[o[0]])]))
    for sa, sm, gate in ((3, .8, 3.5), (3, .8, 1e9), (2, .6, 5), (4, .6, 5)):
        er, es = [], []
        for pts in tracks.values():
            if len(pts) < 5: continue
            ts = np.array([p[0] for p in pts]); z = np.array([p[1] for p in pts]); g = np.array([p[2] for p in pts])
            ps, _ = rts(ts, z, sa, sm, gate)
            er += list(np.linalg.norm(z - g, axis=1)); es += list(np.linalg.norm(ps - g, axis=1))
        r = lambda a: (float(np.sqrt(np.mean(np.square(a)))), float(np.median(a)), float(np.quantile(a, .99)))
        print(label, (sa, sm, gate), "raw rmse/med/p99 %.2f %.2f %.2f" % r(er), "→ RTS %.2f %.2f %.2f" % r(es))
