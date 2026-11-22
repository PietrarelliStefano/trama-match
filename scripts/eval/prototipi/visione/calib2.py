"""The real Calibrator (pipeline.py) on a synthetic panning/zooming sequence with known truth: error in metres, jitter, cost."""
import sys, time, numpy as np, cv2
sys.path.insert(0, "/tmp/claude-0/vis/scripts"); sys.path.insert(0, "/home/user/matchmind/engine")
import synth
from trama_match.vision import lines, track, pitch
from trama_match.vision.pipeline import Calibrator
from trama_match.vision.pitch import LENGTH, WIDTH, VERTICES, PitchKeypoints
W, H = 1280, 720
PPM, M = 12, 6   # px per metre, margin m
def topdown():
    img = np.zeros((int((WIDTH + 2 * M) * PPM), int((LENGTH + 2 * M) * PPM), 3), np.uint8)
    for k in range(-1, 21):
        c = (58, 138, 48) if k % 2 else (66, 150, 56)
        cv2.rectangle(img, (int((M + k * 5.25) * PPM), 0), (int((M + (k + 1) * 5.25) * PPM), img.shape[0]), c, -1)
    pts = ((lines.MODEL + M) * PPM)
    dense = np.vstack([np.linspace(lines.MODEL[i], lines.MODEL[i + 1], 14) for i in range(len(lines.MODEL) - 1) if np.linalg.norm(lines.MODEL[i] - lines.MODEL[i + 1]) < 1.6])
    for p in (dense + M) * PPM: cv2.circle(img, (int(round(p[0])), int(round(p[1]))), 1, (238, 238, 238), -1)
    return img
TOP = topdown()
T = np.array([[1 / PPM, 0, -M], [0, 1 / PPM, -M], [0, 0, 1.0]])   # topdown px → metres
def frame(G, pos, seed):
    r = np.random.default_rng(seed)
    img = cv2.warpPerspective(TOP, G @ T, (W, H), flags=cv2.INTER_AREA, borderValue=(90, 80, 80))
    boxes = []
    for k, (x, y) in enumerate(pos):
        foot = synth.project(G, np.array([[x, y]]))[0]; s = np.linalg.norm(synth.project(G, np.array([[x + 1, y]]))[0] - foot)
        h, w = 1.71 * s, 0.6 * s; x1, y1, x2, y2 = foot[0] - w / 2, foot[1] - h, foot[0] + w / 2, foot[1]
        if x2 < 0 or x1 > W or y2 < 0 or y1 > H: continue
        cv2.rectangle(img, (int(x1), int(y1 + .15 * h)), (int(x2), int(y1 + .55 * h)), ((40, 40, 220), (240, 240, 240))[k % 2], -1)
        cv2.rectangle(img, (int(x1), int(y1 + .55 * h)), (int(x2), int(y2)), (30, 30, 30), -1)
        boxes.append([x1, y1, x2, y2])
    img = np.clip(img.astype(np.int16) + r.integers(-5, 6, img.shape), 0, 255).astype(np.uint8)
    return cv2.GaussianBlur(img, (3, 3), 0), np.array(boxes, np.float32).reshape(-1, 4)

class FakePitch:
    """Keypoints = truth + noise (σ px), visible ones only: stands in for the keypoint network."""
    def __init__(self, sigma): self.sigma, self.G, self.r, self.calls = sigma, None, np.random.default_rng(1), 0
    def keypoints(self, frame):
        self.calls += 1
        xy = synth.project(self.G, VERTICES.astype(float)); vis = (xy[:, 0] > 5) & (xy[:, 0] < W - 5) & (xy[:, 1] > 5) & (xy[:, 1] < H - 5)
        return PitchKeypoints(xy=(xy + self.r.normal(0, self.sigma, xy.shape)).astype(np.float32), conf=np.where(vis, 0.9, 0.05).astype(np.float32), score=0.9)

def run(sigma, n=150, label=""):
    pos, vel = synth.players(22, 3)
    fp = FakePitch(sigma); cal = Calibrator(fp); cm = track.CameraMotion()
    errs, ts, got, static, Gs = [], [], 0, [], []
    for i in range(n):
        ph = i / n * 2 * np.pi
        G = synth.camera_G(26 * np.sin(ph), ZOOM + 0.2 * np.sin(2.3 * ph), TILT)
        p = np.clip(pos + vel * 0.2 * i * 0.3, [2, 2], [103, 66])
        img, boxes = frame(G, p, i); fp.G = G
        cam = cm.update(img, boxes); region = lines.pitch_region(img)
        t0 = time.perf_counter(); c = cal(i * 0.2, img, cam, region); ts.append((time.perf_counter() - t0) * 1000)
        if c is None: errs.append(None); static.append(None); continue
        got += 1
        # truth: where grid points of the pitch that are in view really are
        grid = np.array([[x, y] for x in range(2, 104, 6) for y in range(2, 67, 6)], float)
        im = synth.project(G, grid); v = (im[:, 0] > 0) & (im[:, 0] < W) & (im[:, 1] > 0) & (im[:, 1] < H)
        est = c.to_pitch(im[v]); e = np.linalg.norm(est - grid[v], axis=1); errs.append(e)
        static.append(dict(zip(map(tuple, grid[v]), est - grid[v])))
        Gs.append((i, c.H))
    allv = np.concatenate([e for e in errs if e is not None])
    per = np.array([np.median(e) for e in errs if e is not None])
    jit = []
    for a, b in zip(static, static[1:]):
        if a and b: jit += [np.linalg.norm(b[k] - a[k]) for k in a if k in b]
    print(f"{label} kp σ={sigma}px: calibrated {got}/{n}, keypoint-net calls {fp.calls}, error m median {np.median(allv):.2f} p90 {np.quantile(allv,.9):.2f} p99 {np.quantile(allv,.99):.2f}; frames with median error >1 m {np.mean(per>1):.0%}, >3 m {np.mean(per>3):.0%};"
          f" frame-to-frame jump of a fixed pitch point median {np.median(jit):.2f} p90 {np.quantile(jit,.9):.2f} m; calibrator {np.median(ts):.0f} ms median, {np.mean(ts):.0f} mean")
    return errs
cv2.imwrite("/tmp/claude-0/vis/calib0.jpg", frame(synth.camera_G(10, 1.2, 17), synth.players(22, 3)[0], 0)[0])
ZOOM, TILT = 2.3, 20
run(4.0, 80, "zoom stretto 2.3")
ZOOM, TILT = 1.7, 24
run(4.0, 80, "zoom 1.7 lato vicino")
