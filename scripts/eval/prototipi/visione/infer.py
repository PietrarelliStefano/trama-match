import sys, time, numpy as np, cv2, json
sys.path.insert(0, "/home/user/matchmind/engine")
from pathlib import Path
import onnxruntime as ort
from trama_match.vision import models, pipeline
from trama_match.vision.detect import ball_tiles
from trama_match.vision.frames import read_frames
home = Path("/tmp/claude-0/vis/home")
M = models.load(home)
print("providers", M.detector.session.get_providers(), "threads default; cores", __import__("os").cpu_count())
for name, s in (("detector", M.detector.session), ("pitch", M.pitch.session)):
    print(name, [(i.name, i.shape) for i in s.get_inputs()], [(o.name, o.shape) for o in s.get_outputs()])
frames = [f for _, f in read_frames(Path("/tmp/claude-0/vis/synth.mp4"), 5, 1280, 720)][:40]
def tm(f, n=12):
    f(); ts = []
    for i in range(n):
        t = time.perf_counter(); f(i); ts.append((time.perf_counter() - t) * 1000)
    return np.median(ts)
print("detector full frame ms", round(tm(lambda i=0: M.detector(frames[i])), 1))
print("ball_tiles (2 inferences) ms", round(tm(lambda i=0: ball_tiles(M.detector, frames[i])), 1))
print("pitch keypoints ms", round(tm(lambda i=0: M.pitch.keypoints(frames[i])), 1))
d = M.detector(frames[0]); print("detections on a synthetic frame:", len(d), "kinds", np.bincount(d.kinds, minlength=4))
kp = M.pitch.keypoints(frames[0]); print("pitch keypoints on synthetic:", None if kp is None else (round(kp.score, 2), int((kp.conf > .5).sum())))
t = time.perf_counter(); res = pipeline.analyze(Path("/tmp/claude-0/vis/synth.mp4"), M, fps=5.0, duration=30.0); e = time.perf_counter() - t
s = pipeline.summary(res); print("pipeline on 30 s synthetic (150 samples):", round(e, 1), "s =", round(e / 150 * 1000), "ms/sample", {k: s[k] for k in ("analysable", "calibrated", "with_ball", "detections", "shots")})
