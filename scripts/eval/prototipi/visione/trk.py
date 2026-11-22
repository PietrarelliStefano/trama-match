"""track.Tracker on Metrica players seen by a synthetic panning camera: how long do ids live, at which sampling rate?"""
import sys, gzip, json, numpy as np, cv2, collections
sys.path.insert(0, "/tmp/claude-0/vis/scripts"); sys.path.insert(0, "/home/user/matchmind/engine")
import synth
from trama_match.vision import track
from trama_match.vision.onnx import nms
doc = json.load(gzip.open("/tmp/claude-0/vis/metrica/metrica1/analysis.json.gz"))
S = doc["samples"][:9000]   # 30 minutes
GRID = np.array([[x, y] for x in range(0, 106, 7) for y in range(0, 69, 7)], float)

def run(step_hz, miss=0.0, occl=True, seed=0, max_distance=0.9, max_age=1.5, jit=1.5):
    r = np.random.default_rng(seed)
    # build the time base: 5 Hz native, 10 Hz by linear interpolation, 2.5 Hz by skipping
    seq = []
    for i in range(len(S) - 1):
        a, b = S[i], S[i + 1]
        if step_hz == 2.5 and i % 2: continue
        seq.append((a["t"], {o[0]: o[7] for o in a["objs"] if o[7]}, a["ball"][3] if a["ball"] else None))
        if step_hz == 10 and b["t"] - a["t"] < 0.3:
            pa = {o[0]: o[7] for o in a["objs"] if o[7]}; pb = {o[0]: o[7] for o in b["objs"] if o[7]}
            ba, bb = (a["ball"][3] if a["ball"] else None), (b["ball"][3] if b["ball"] else None)
            seq.append(((a["t"] + b["t"]) / 2, {k: [(pa[k][0] + pb[k][0]) / 2, (pa[k][1] + pb[k][1]) / 2] for k in pa if k in pb},
                        [(ba[0] + bb[0]) / 2, (ba[1] + bb[1]) / 2] if ba and bb else ba))
    tr = track.Tracker(max_distance=max_distance, max_age=max_age)
    cam_x, prevG, prev_t = 52.5, None, None
    owner = {}           # track id -> real ids seen
    life = collections.defaultdict(list)
    switches = 0; dets = 0; untracked = 0
    for t, pos, ball in seq:
        if prev_t is not None and t - prev_t > 1.0: tr.reset(); prevG = None
        if ball: cam_x = 0.85 * cam_x + 0.15 * ball[0] if step_hz != 10 else 0.922 * cam_x + 0.078 * ball[0]
        pan = np.degrees(np.arctan2(cam_x - 52.5, 45 + 34))
        G = synth.camera_G(pan, 1.0)
        ids = list(pos); P = np.array([pos[k] for k in ids], float)
        if not len(P): prev_t = t; continue
        foot = synth.project(G, P); sc = np.linalg.norm(synth.project(G, P + [1, 0]) - foot, axis=1)
        h, w = 1.8 * sc * 0.95, 0.6 * sc
        boxes = np.c_[foot[:, 0] - w / 2, foot[:, 1] - h, foot[:, 0] + w / 2, foot[:, 1]] + r.normal(0, jit, (len(P), 4))
        vis = (foot[:, 0] > 0) & (foot[:, 0] < 1280) & (foot[:, 1] > 0) & (foot[:, 1] < 720) & (r.random(len(P)) >= miss)
        idx = np.where(vis)[0]
        if occl and len(idx):
            keep = nms(boxes[idx], foot[idx, 1], 0.5)      # the nearer player hides the other (class-agnostic NMS at 0.5)
            idx = idx[keep]
        A = None
        if prevG is not None:
            A, _ = cv2.estimateAffinePartial2D(synth.project(prevG, GRID).astype(np.float32), synth.project(G, GRID).astype(np.float32))
        out = tr.update(t, boxes[idx].astype(np.float32), np.full(len(idx), 0.8, np.float32), A.astype(np.float32) if A is not None else None)
        for k, tid in zip(idx, out):
            dets += 1
            if not tid: untracked += 1; continue
            real = ids[k]
            if tid in owner and owner[tid] != real: switches += 1
            owner[tid] = real
            life[tid].append(t)
        prevG, prev_t = G, t
    d = np.array([v[-1] - v[0] for v in life.values()])
    wl = np.array([len(v) for v in life.values()])
    minutes = (seq[-1][0] - seq[0][0]) / 60
    return f"{step_hz:>4} Hz miss {miss:.2f} maxd {max_distance} age {max_age}: tracks {len(d)} ({len(d)/minutes:.0f}/min), life median {np.median(d):.1f} s, detection-weighted median {np.median(np.repeat(d, wl)):.0f} s, id switches {switches} ({switches/minutes:.1f}/min)"

for hz in (2.5, 5, 10):
    print(run(hz, 0.0)); print(run(hz, 0.1))
print(run(5, 0.1, max_distance=1.5)); print(run(5, 0.1, max_age=3.0)); print(run(5, 0.1, occl=False))

# --- how much of this is cross-team, and what a team term in the association cost would buy
TEAM = {o[0]: o[2] for s in S for o in s["objs"]}
def run2(team_cost, team_noise=0.15, miss=0.1, seed=0):
    r = np.random.default_rng(seed)
    orig = track.distance_cost
    tr = track.Tracker(); cam_x, prevG, prev_t = 52.5, None, None
    owner = {}; sw = cross = 0; votes = collections.defaultdict(list); n = 0
    track_team = {}
    for s in S:
        t = s["t"]; pos = {o[0]: o[7] for o in s["objs"] if o[7]}; ball = s["ball"][3] if s["ball"] else None
        if prev_t is not None and t - prev_t > 1.0: tr.reset(); prevG = None
        if ball: cam_x = 0.85 * cam_x + 0.15 * ball[0]
        G = synth.camera_G(np.degrees(np.arctan2(cam_x - 52.5, 79)), 1.0)
        ids = list(pos); P = np.array([pos[k] for k in ids], float)
        if not len(P): prev_t = t; continue
        foot = synth.project(G, P); sc = np.linalg.norm(synth.project(G, P + [1, 0]) - foot, axis=1)
        h, w = 1.71 * sc, 0.6 * sc
        boxes = np.c_[foot[:, 0] - w / 2, foot[:, 1] - h, foot[:, 0] + w / 2, foot[:, 1]] + r.normal(0, 1.5, (len(P), 4))
        idx = np.where((foot[:, 0] > 0) & (foot[:, 0] < 1280) & (foot[:, 1] > 0) & (foot[:, 1] < 720) & (r.random(len(P)) >= miss))[0]
        if len(idx): idx = idx[nms(boxes[idx], foot[idx, 1], 0.5)]
        seen_team = np.array([TEAM[ids[k]] if r.random() >= team_noise else (1 - TEAM[ids[k]] if r.random() < .5 else -1) for k in idx])
        A = None
        if prevG is not None:
            A, _ = cv2.estimateAffinePartial2D(synth.project(prevG, GRID).astype(np.float32), synth.project(G, GRID).astype(np.float32))
        if team_cost:
            cur = boxes[idx].astype(np.float32)
            def cost(pred, b, _tr=tr, _cur=cur, _st=seen_team):
                c = orig(pred, b)
                # rows = pending tracks in order; recover them by matching predicted boxes is fragile: use running team per track box
                rows = [min(_tr.tracks, key=lambda x: float(np.abs(x.predicted(t) - p).sum())) for p in pred]
                cols = [int(np.argmin(np.abs(_cur - bb).sum(1))) for bb in b]
                for i, trk in enumerate(rows):
                    tt = track_team.get(trk.id)
                    if tt is None: continue
                    for j, cj in enumerate(cols):
                        if _st[cj] in (0, 1) and abs(tt) > 0.3 and (tt > 0) != (_st[cj] == 1): c[i, j] += team_cost
                return c
            track.distance_cost = cost
        out = tr.update(t, boxes[idx].astype(np.float32), np.full(len(idx), 0.8, np.float32), A.astype(np.float32) if A is not None else None)
        track.distance_cost = orig
        for k, tid, st in zip(idx, out, seen_team):
            if not tid: continue
            real = ids[k]; n += 1
            if st in (0, 1): track_team[tid] = 0.9 * track_team.get(tid, 0.0) + 0.1 * (1 if st == 1 else -1)
            if tid in owner and owner[tid] != real:
                sw += 1; cross += TEAM[owner[tid]] != TEAM[real]
            owner[tid] = real; votes[tid].append((TEAM[real], st))
        prevG, prev_t = G, t
    wrong = 0
    for v in votes.values():
        tv = [st for _, st in v if st in (0, 1)]
        maj = max(set(tv), key=tv.count) if tv else -1
        wrong += sum(1 for real_team, _ in v if real_team != maj)
    return f"team term {team_cost}: id switches {sw} of which between opponents {cross}; detections with the wrong team after the per-track vote {wrong/n:.3%} (single-frame colour noise {team_noise:.0%})"
print(run2(0.0)); print(run2(0.6)); print(run2(1.5))
