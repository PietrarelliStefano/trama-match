import sys, cProfile, pstats
exec(open("/tmp/claude-0/vis/scripts/calib.py").read().split("cv2.imwrite(\"/tmp/claude-0/vis/calib0.jpg\"")[0])
G = synth.camera_G(10, 1.2, 17); img, boxes = frame(G, synth.players(22, 3)[0], 0)
region = lines.pitch_region(img); mask = lines.line_mask(img, region)
Ht = np.linalg.inv(G); Ht /= Ht[2, 2]; start = Ht @ np.array([[1, 0, 3.0], [0, 1, -2], [0, 0, 1]])
pr = cProfile.Profile(); pr.enable()
for _ in range(10): lines.refine(start, img, None, mask, passes=1, region=region)
pr.disable(); pstats.Stats(pr).sort_stats("cumulative").print_stats(14)
