import sys, gzip, json, math, copy, numpy as np
sys.path.insert(0, "/home/user/matchmind/engine"); sys.path.insert(0, "/home/user/matchmind/scripts/eval")
from degrade_tracks import degrade
from trama_match.vision import relink

def rts(ts, zs, sa=3.0, sm=0.8, gate=3.5):
    """Constant-velocity Kalman + RTS per axis-pair. ts (n,), zs (n,2). Returns pos (n,2), vel (n,2)."""
    n = len(ts); xs = np.zeros((n, 4)); Ps = np.zeros((n, 4, 4)); xp = np.zeros((n, 4)); Pp = np.zeros((n, 4, 4)); Fs = np.zeros((n, 4, 4))
    x = np.array([zs[0, 0], zs[0, 1], 0, 0.]); P = np.diag([sm**2, sm**2, 16., 16.])
    Hm = np.array([[1, 0, 0, 0], [0, 1, 0, 0.]]); R = np.eye(2) * sm**2
    for k in range(n):
        dt = ts[k] - ts[k - 1] if k else 0.0
        F = np.eye(4); F[0, 2] = F[1, 3] = dt
        q = sa**2; Q = np.zeros((4, 4))
        for a in (0, 1):
            Q[a, a] = q * dt**4 / 4; Q[a, a + 2] = Q[a + 2, a] = q * dt**3 / 2; Q[a + 2, a + 2] = q * dt**2
        x = F @ x; P = F @ P @ F.T + Q
        xp[k], Pp[k], Fs[k] = x, P, F
        y = zs[k] - Hm @ x; S = Hm @ P @ Hm.T + R
        if k == 0 or y @ np.linalg.solve(S, y) < gate**2:
            K = P @ Hm.T @ np.linalg.inv(S); x = x + K @ y; P = (np.eye(4) - K @ Hm) @ P
        xs[k], Ps[k] = x, P
    for k in range(n - 2, -1, -1):
        C = Ps[k] @ Fs[k + 1].T @ np.linalg.inv(Pp[k + 1])
        xs[k] = xs[k] + C @ (xs[k + 1] - xp[k + 1])
    return xs[:, :2], xs[:, 2:]

def run(match, seed):
    doc = json.load(gzip.open(f"/tmp/claude-0/vis/metrica/metrica{match}/analysis.json.gz"))
    clean = {}
    for i, s in enumerate(doc["samples"]):
        for o in s["objs"]:
            if o[7]: clean[(i, o[0])] = o[7]
    deg, truth = degrade(copy.deepcopy(doc), seed)
    relink.relink(deg["samples"])       # as the pipeline: tracks after relinking (map old→new applied in place)
    # truth map per detection: need the real id; degrade's truth is keyed by pre-relink ids, so recompute before relinking
    deg2, truth2 = degrade(copy.deepcopy(doc), seed)
    tracks = {}
    for i, (s, s2) in enumerate(zip(deg["samples"], deg2["samples"])):
        for o, o2 in zip(s["objs"], s2["objs"]):
            if o[7] is None: continue
            real = truth2[o2[0]]
            if (i, real) in clean:
                tracks.setdefault(o[0], []).append((i, s["t"], o[7], clean[(i, real)], real))
    T = [s["t"] for s in doc["samples"]]
    def true_vel(i, real):
        a, b = clean.get((i - 2, real)), clean.get((i + 2, real))
        if a is None or b is None or T[i + 2] - T[i - 2] > 1.0: return None
        dt = T[i + 2] - T[i - 2]
        return ((b[0] - a[0]) / dt, (b[1] - a[1]) / dt)
    e_raw, e_s, v_fd, v_1s, v_s, d_raw, d_s, d_true = [], [], [], [], [], 0., 0., 0.
    smoothed = {}
    for tid, pts in tracks.items():
        if len(pts) < 5: continue
        ts = np.array([p[1] for p in pts]); z = np.array([p[2] for p in pts]); g = np.array([p[3] for p in pts])
        ps, vs = rts(ts, z)
        e_raw += list(np.linalg.norm(z - g, axis=1)); e_s += list(np.linalg.norm(ps - g, axis=1))
        ok = np.diff(ts) < 0.5
        same = np.array([pts[k][4] == pts[k + 1][4] for k in range(len(pts) - 1)])
        d_raw += np.linalg.norm(np.diff(z, axis=0), axis=1)[ok & same].sum(); d_s += np.linalg.norm(np.diff(ps, axis=0), axis=1)[ok & same].sum()
        d_true += np.linalg.norm(np.diff(g, axis=0), axis=1)[ok & same].sum()
        for k, p in enumerate(pts):
            smoothed[(p[0], tid)] = ps[k]
            tv = true_vel(p[0], p[4])
            if tv is None: continue
            sp = math.hypot(*tv)
            v_s.append(np.hypot(*vs[k]) - sp)
            if k and ts[k] - ts[k - 1] < 0.3: v_fd.append(np.linalg.norm(z[k] - z[k - 1]) / (ts[k] - ts[k - 1]) - sp)
            j = k
            while j > 0 and ts[k] - ts[j] < 0.95: j -= 1
            if 0.9 <= ts[k] - ts[j] <= 1.3: v_1s.append(np.linalg.norm(z[k] - z[j]) / (ts[k] - ts[j]) - sp)
    # defensive line: mean x of the 4 lowest-x outfield players of team 0 (needs >= 8 seen)
    l_raw, l_s = [], []
    for i, (s, s0) in enumerate(zip(deg["samples"], doc["samples"])):
        tr = sorted(o[7][0] for o in s0["objs"] if o[2] == 0 and o[1] == 0 and o[7])
        if len(tr) < 8: continue
        dg = [(o[7][0], smoothed.get((i, o[0]))) for o in s["objs"] if o[2] == 0 and o[1] == 0 and o[7]]
        if len(dg) < 8: continue
        truth_line = np.mean(tr[:4])
        l_raw.append(np.mean(sorted(d[0] for d in dg)[:4]) - truth_line)
        sm = sorted(d[1][0] if d[1] is not None else d[0] for d in dg)
        l_s.append(np.mean(sm[:4]) - truth_line)
    rm = lambda a: float(np.sqrt(np.mean(np.square(a))))
    q = lambda a, p: float(np.quantile(np.abs(a), p))
    print(f"match {match} seed {seed}: pos RMSE raw {rm(e_raw):.2f} m → RTS {rm(e_s):.2f} m | speed RMSE: frame-to-frame {rm(v_fd):.2f}, 1 s back {rm(v_1s):.2f}, RTS {rm(v_s):.2f} m/s"
          f" | bias fd {np.mean(v_fd):+.2f}, 1s {np.mean(v_1s):+.2f}, RTS {np.mean(v_s):+.2f}"
          f" | distance covered raw/true {d_raw / d_true:.2f}, RTS/true {d_s / d_true:.2f}"
          f" | line err |median| raw {q(l_raw, .5):.2f} p90 {q(l_raw, .9):.2f} → RTS {q(l_s, .5):.2f} p90 {q(l_s, .9):.2f} m; >3 m: raw {np.mean(np.abs(l_raw) > 3):.3f} RTS {np.mean(np.abs(l_s) > 3):.3f}")

if __name__ == "__main__":
  for m in (1, 2):
    run(m, 1)
