import sys
exec(open("/tmp/claude-0/vis/scripts/calib.py").read().split("cv2.imwrite(\"/tmp/claude-0/vis/calib0.jpg\"")[0])
from pathlib import Path
from trama_match.vision import models
M = models.load(Path("/tmp/claude-0/vis/home"))
def tmin(f, n=6):
    f(); ts = []
    for _ in range(n):
        t = time.perf_counter(); f(); ts.append((time.perf_counter() - t) * 1000)
    return min(ts), float(np.median(ts))
img0 = frame(synth.camera_G(10, 1.2, 17), synth.players(22, 3)[0], 0)[0]
print("detector ms (min, median)", tmin(lambda: M.detector(img0))); print("pitch ms (min, median)", tmin(lambda: M.pitch.keypoints(img0)))
pos, vel = synth.players(22, 3); n = 60
cal = Calibrator(M.pitch); cm = track.CameraMotion(); e_kp, e_full, nvis, kp_px = [], [], [], []
grid = np.array([[x, y] for x in range(2, 104, 6) for y in range(2, 67, 6)], float)
for i in range(n):
    ph = i / n * 2 * np.pi
    G = synth.camera_G(26 * np.sin(ph), 1.15 + 0.25 * np.sin(2.3 * ph), 17)
    img, boxes = frame(G, np.clip(pos + vel * 0.2 * i * 0.3, [2, 2], [103, 66]), i)
    im = synth.project(G, grid); v = (im[:, 0] > 0) & (im[:, 0] < W) & (im[:, 1] > 0) & (im[:, 1] < H)
    kp = M.pitch.keypoints(img)
    if kp is not None:
        vis = kp.conf >= 0.5; nvis.append(int(vis.sum()))
        if vis.any(): kp_px += list(np.linalg.norm(kp.xy[vis] - synth.project(G, VERTICES[vis].astype(float)), axis=1))
        c0 = pitch.calibrate(kp)
        e_kp.append(None if c0 is None else float(np.median(np.linalg.norm(c0.to_pitch(im[v]) - grid[v], axis=1))))
    else: e_kp.append(None); nvis.append(0)
    c = cal(i * 0.2, img, cm.update(img, boxes), lines.pitch_region(img))
    e_full.append(None if c is None else float(np.median(np.linalg.norm(c.to_pitch(im[v]) - grid[v], axis=1))))
ok = [e for e in e_kp if e is not None]; okf = [e for e in e_full if e is not None]
print(f"real keypoint net on synthetic frames: keypoints with conf>=0.5 per frame median {np.median(nvis):.0f}; their pixel error median {np.median(kp_px):.1f} p90 {np.quantile(kp_px,.9):.1f} px (1280x720)")
print(f"keypoints only (pitch.calibrate): usable {len(ok)}/{n}, per-frame median error m: median {np.median(ok):.2f} p90 {np.quantile(ok,.9):.2f} max {max(ok):.2f}")
print(f"full Calibrator (keypoints + lines + propagation): {len(okf)}/{n}, median {np.median(okf):.2f} p90 {np.quantile(okf,.9):.2f} max {max(okf):.2f}")
