import sys; sys.argv=["x"]
exec(open("/tmp/claude-0/vis/scripts/calib.py").read().split("cv2.imwrite(\"/tmp/claude-0/vis/calib0.jpg\"")[0])
G = synth.camera_G(10, 1.2, 17); img, boxes = frame(G, synth.players(22, 3)[0], 0)
fp = FakePitch(2.0); fp.G = G; kp = fp.keypoints(img); print("visible kp", (kp.conf > .5).sum())
found = pitch.calibrate(kp); print("calibrate", found)
region = lines.pitch_region(img); print("region share", (region > 0).mean()); mask = lines.line_mask(img, region); print("mask px", mask.sum() / 255)
Ht = np.linalg.inv(G); Ht /= Ht[2, 2]; print("sane(true)", lines.sane(Ht, region))
if found is not None:
    print("sane(found)", lines.sane(found.H, region)); r = lines.refine(found.H, img, (VERTICES[kp.conf > .5], kp.xy[kp.conf > .5]), mask, region=region); print("refine", None if r is None else r[1])
m = kp.conf >= .5; src = kp.xy[m].astype(np.float32); dst = VERTICES[m]
Hh, inl = cv2.findHomography(src, dst, cv2.RANSAC, 1.5); print("inliers", inl.sum(), "of", m.sum())
inl = inl.ravel().astype(bool); print("spread", pitch._well_spread(dst[inl]), "plausible", pitch._plausible(Hh, kp.xy[m][inl]))
x0, y0 = kp.xy[m][inl].min(0); x1, y1 = kp.xy[m][inl].max(0); box = np.array([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], np.float32).reshape(-1, 1, 2)
print(box.reshape(-1, 2), cv2.perspectiveTransform(box, Hh).reshape(-1, 2))
