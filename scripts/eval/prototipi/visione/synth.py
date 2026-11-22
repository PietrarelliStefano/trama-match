"""Synthetic tactical-camera frames: pitch lines through a pan/tilt/zoom camera, players as coloured boxes."""
import numpy as np, cv2, sys
sys.path.insert(0, "/home/user/matchmind/engine")
from trama_match.vision import lines
from trama_match.vision.pitch import LENGTH, WIDTH

W, H = 1280, 720

def camera_G(pan_deg, zoom=1.0, tilt_deg=18.0):
    """pitch metres -> image px, camera 20 m high, 45 m behind the near touchline at midfield."""
    f = 1100 * zoom
    K = np.array([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1.0]])
    C = np.array([LENGTH / 2, WIDTH + 45.0, 20.0])
    pan, tilt = np.radians(pan_deg), np.radians(tilt_deg)
    # camera looks towards -y (into the pitch), panned around vertical, tilted down
    fwd = np.array([np.sin(pan) * np.cos(tilt), -np.cos(pan) * np.cos(tilt), -np.sin(tilt)])
    right = np.array([np.cos(pan), np.sin(pan), 0.0])
    down = np.cross(right, fwd)
    R = np.stack([right, down, fwd])
    P = K @ np.c_[R, -R @ C]
    G = P[:, [0, 1, 3]]          # z = 0 plane
    # pitch x → right in the picture requires mirroring of y axis orientation; keep as is
    return G / G[2, 2]

def project(G, pts):
    p = np.c_[pts, np.ones(len(pts))] @ G.T
    return p[:, :2] / p[:, 2:3]

def players(n=22, seed=0):
    r = np.random.default_rng(seed)
    pos = np.c_[r.uniform(20, 85, n), r.uniform(5, 63, n)]
    vel = r.normal(0, 3.0, (n, 2))
    return pos, vel

def render(G, pos, team_colors=((40, 40, 220), (230, 230, 230)), noise=6, seed=0):
    r = np.random.default_rng(seed)
    img = np.zeros((H, W, 3), np.uint8)
    img[:] = (70, 70, 70)
    # grass polygon
    corners = project(G, np.array([[0, 0], [LENGTH, 0], [LENGTH, WIDTH], [0, WIDTH]], float))
    big = project(G, np.array([[-4, -4], [LENGTH + 4, -4], [LENGTH + 4, WIDTH + 4], [-4, WIDTH + 4]], float))
    cv2.fillPoly(img, [np.clip(big, -5000, 5000).astype(np.int32)], (60, 140, 50))
    # lines: draw polylines from MODEL points grouped by proximity
    pts = project(G, lines.MODEL)
    for p in pts:
        if -10 < p[0] < W + 10 and -10 < p[1] < H + 10:
            cv2.circle(img, (int(p[0]), int(p[1])), 2, (235, 235, 235), -1, cv2.LINE_AA)
    # denser lines
    dense = np.vstack([np.linspace(lines.MODEL[i], lines.MODEL[i + 1], 6) for i in range(len(lines.MODEL) - 1)
                       if np.linalg.norm(lines.MODEL[i] - lines.MODEL[i + 1]) < 1.6])
    for p in project(G, dense):
        if 0 <= p[0] < W and 0 <= p[1] < H:
            cv2.circle(img, (int(p[0]), int(p[1])), 1, (235, 235, 235), -1)
    boxes = []
    for k, (x, y) in enumerate(pos):
        foot = project(G, np.array([[x, y]]))[0]
        head = project(G, np.array([[x, y - 0.01]]))[0]
        # player height in px: 1.8 m at that depth ≈ scale from 1 m along x
        s = np.linalg.norm(project(G, np.array([[x + 1, y]]))[0] - foot)
        h = 1.8 * s * 0.95; w = 0.6 * s
        x1, y1, x2, y2 = foot[0] - w / 2, foot[1] - h, foot[0] + w / 2, foot[1]
        if x2 < 0 or x1 > W or y2 < 0 or y1 > H: continue
        c = team_colors[k % 2]
        cv2.rectangle(img, (int(x1), int(y1 + 0.15 * h)), (int(x2), int(y1 + 0.55 * h)), c, -1)
        cv2.rectangle(img, (int(x1), int(y1 + 0.55 * h)), (int(x2), int(y2)), (30, 30, 30), -1)
        cv2.circle(img, (int(foot[0]), int(y1 + 0.08 * h)), max(1, int(0.08 * h)), (150, 170, 210), -1)
        boxes.append([x1, y1, x2, y2])
    img = np.clip(img.astype(np.int16) + r.integers(-noise, noise + 1, img.shape), 0, 255).astype(np.uint8)
    img = cv2.GaussianBlur(img, (3, 3), 0)
    return img, np.array(boxes, np.float32).reshape(-1, 4)
