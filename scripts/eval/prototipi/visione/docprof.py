import sys, gzip, json, time, copy, tracemalloc, os, resource
sys.path.insert(0, "/home/user/matchmind/engine"); sys.path.insert(0, "/home/user/matchmind/scripts/eval")
from trama_match.vision import pipeline, relink, teams
from degrade_tracks import degrade
import numpy as np
rss = lambda: resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
r0 = rss()
doc = json.load(gzip.open("/tmp/claude-0/vis/metrica/metrica1/analysis.json.gz"))
deg, _ = degrade(doc, 1, view_m=22.0, team_noise=0.1); del doc
print("samples", len(deg["samples"]), "objs", sum(len(s["objs"]) for s in deg["samples"]), "RSS MB", round(rss()))
for s in deg["samples"]:
    for o in s["objs"]: o[3:7] = [0.4, 0.4, 0.42, 0.47]
    s["H"] = [1.234567, 0.1, 0.2, 0.3, 1.1, 2, 1e-4, 2e-4, 1]
S = copy.deepcopy(deg["samples"])
t = time.perf_counter(); st = relink.relink(S); print("relink s", round(time.perf_counter() - t, 2), st["joined"], st["tracks_before"])
refs = [(i, j) for i, s in enumerate(deg["samples"]) for j in range(len(s["objs"]))]
cols = [np.array([120 + 60 * (deg["samples"][i]["objs"][j][2] == 1), 128, 128], np.float32) + np.random.randn(3).astype(np.float32) * 6 for i, j in refs]
print("colours", len(cols), "RSS MB", round(rss()))
t = time.perf_counter(); model = teams.fit(np.array(cols)); print("teams.fit s", round(time.perf_counter() - t, 2))
t = time.perf_counter(); pipeline._assign_teams(deg["samples"], model, cols, refs, relink_tracks=True); print("_assign_teams (with relink) s", round(time.perf_counter() - t, 2))
t = time.perf_counter(); pipeline.save(deg, __import__("pathlib").Path("/tmp/claude-0/vis/out.json.gz")); print("save s", round(time.perf_counter() - t, 2), "MB", round(os.path.getsize("/tmp/claude-0/vis/out.json.gz") / 1e6, 1))
print("peak RSS MB", round(rss()))
