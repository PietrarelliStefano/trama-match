import sys, time, numpy as np, cv2
sys.path.insert(0, "/tmp/claude-0/vis/scripts"); sys.path.insert(0, "/home/user/matchmind/engine")
import synth
from trama_match.vision import lines, shots, teams, track, overlay, pitch
from trama_match.vision.pipeline import Calibrator, propagate
from trama_match.vision.pitch import Calibration

def timeit(f, n=20):
    t = time.perf_counter(); out = None
    for _ in range(n): out = f()
    return (time.perf_counter() - t) / n * 1000, out

pos, vel = synth.players()
frames = []
for i in range(12):
    G = synth.camera_G(-12 + i * 0.8, 1.0)
    img, boxes = synth.render(G, pos + vel * 0.2 * i, seed=i)
    frames.append((G, img, boxes))
cv2.imwrite("/tmp/claude-0/vis/synth0.jpg", frames[0][1])
G, img, boxes = frames[0]
print("boxes", len(boxes))
res = {}
res["histogram"], _ = timeit(lambda: shots.histogram(img))
res["grass_ratio"], _ = timeit(lambda: shots.grass_ratio(img))
res["pitch_region"], region = timeit(lambda: lines.pitch_region(img))
res["line_mask"], mask = timeit(lambda: lines.line_mask(img, region))
res["grass_reference"], grass = timeit(lambda: teams.grass_reference(img, region))
res["jersey_color x22"], _ = timeit(lambda: [teams.jersey_color(img, b, grass) for b in boxes])
rf = overlay.ReplayFinder(); rf.boxes = [(10, 10, 60, 20)]; rf.patches = [[]]
res["replay.update"], _ = timeit(lambda: rf.update(img))
cm = track.CameraMotion()
cm.update(frames[0][1], frames[0][2])
ts = []
for G2, im2, b2 in frames[1:]:
    t = time.perf_counter(); A = cm.update(im2, b2); ts.append((time.perf_counter() - t) * 1000)
res["camera_motion"] = float(np.median(ts))
Htrue = np.linalg.inv(G); Htrue /= Htrue[2, 2]
print("align true H", lines.alignment(G, np.minimum(cv2.distanceTransform(255 - mask, cv2.DIST_L2, 5), 25).astype(np.float32)))
# refine from previous frame's H moved by camera (as the pipeline does)
ts1, ts2, errs = [], [], []
prev = Htrue
cm = track.CameraMotion(); cm.update(frames[0][1], frames[0][2])
for G2, im2, b2 in frames[1:]:
    A = cm.update(im2, b2)
    reg = lines.pitch_region(im2); m = lines.line_mask(im2, reg)
    moved = propagate(Calibration(prev, 10, 0.0, 0.5), A, 0.2)
    t = time.perf_counter(); r = lines.refine(moved.H, im2, None, m, passes=1, region=reg); ts1.append((time.perf_counter() - t) * 1000)
    Ht = np.linalg.inv(G2); Ht /= Ht[2, 2]
    # perturbed keypoint-like start: passes=2
    noisy = Ht @ np.array([[1, 0.01, 6], [0.0, 1.02, -5], [0, 0, 1.0]])
    t = time.perf_counter(); r2 = lines.refine(noisy, im2, None, m, passes=2, region=reg); ts2.append((time.perf_counter() - t) * 1000)
    if r is not None:
        prev = r[0]
        feet = np.stack([(b2[:, 0] + b2[:, 2]) / 2, b2[:, 3]], 1)
        e = np.linalg.norm(Calibration(r[0], 0, 0).to_pitch(feet) - Calibration(Ht, 0, 0).to_pitch(feet), axis=1)
        em = np.linalg.norm(Calibration(moved.H, 0, 0).to_pitch(feet) - Calibration(Ht, 0, 0).to_pitch(feet), axis=1)
        errs.append((r[1], float(np.median(em)), float(np.median(e)), float(e.max())))
res["refine passes=1"] = float(np.median(ts1)); res["refine passes=2"] = float(np.median(ts2))
print("refine (align, err moved med, err refined med, max) m:", errs[:4], "...", errs[-1])
tr = track.Tracker()
sc = np.full(len(boxes), 0.8, np.float32)
ts = []
for k, (G2, im2, b2) in enumerate(frames):
    t = time.perf_counter(); tr.update(k * 0.2, b2, np.full(len(b2), 0.8, np.float32)); ts.append((time.perf_counter() - t) * 1000)
res["tracker.update"] = float(np.median(ts))
tot = 0
for k, v in res.items():
    print(f"{k:22s} {v:8.2f} ms"); 
per = res["histogram"] + res["grass_ratio"] + res["pitch_region"] + res["line_mask"] + res["grass_reference"] + res["jersey_color x22"] + res["replay.update"] + res["camera_motion"] + res["refine passes=1"] + res["tracker.update"]
print("non-neural per sample (refine 1 pass):", round(per, 1), "ms ->", round(per * 28850 / 60000, 1), "min per 28,850 samples")
