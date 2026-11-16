"""Synthetic tactical-camera footage with known truth, for tests and for scripts/eval.

A pan/tilt/zoom camera 20 m above the stand looks at a mown pitch with its
painted lines; players are coloured boxes that move in straight lines. The
truth (homography, positions, teams, ball) is known for every frame, so the
calibration, the tracker and the whole pipeline can be measured without a real
video. `FakePitch` and `FakeDetector` stand in for the two networks (truth plus
noise): nothing here needs the models.

This is not a real match: grass, shirts and lines are far cleaner than on TV.
What is measured here says whether the code is right, not how good it is on video.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator

import cv2
import numpy as np

from . import lines
from .detect import KINDS, Detections
from .pitch import LENGTH, VERTICES, WIDTH, PitchKeypoints

W, H = 1280, 720
PPM, MARGIN = 12, 6   # top-down picture: px per metre, metres around the pitch
KITS = ((40, 40, 220), (240, 240, 240))   # BGR shirts of team 0 and 1


def camera_G(pan_deg: float, zoom: float = 1.0, tilt_deg: float = 18.0) -> np.ndarray:
    """Pitch metres → image px (1280×720): camera 20 m high, 45 m behind the near touchline at midfield."""
    f = 1100 * zoom
    K = np.array([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1.0]])
    C = np.array([LENGTH / 2, WIDTH + 45.0, 20.0])
    pan, tilt = np.radians(pan_deg), np.radians(tilt_deg)
    fwd = np.array([np.sin(pan) * np.cos(tilt), -np.cos(pan) * np.cos(tilt), -np.sin(tilt)])
    right = np.array([np.cos(pan), np.sin(pan), 0.0])
    R = np.stack([right, np.cross(right, fwd), fwd])
    P = K @ np.c_[R, -R @ C]
    G = P[:, [0, 1, 3]]   # the z = 0 plane
    return G / G[2, 2]


def project(G: np.ndarray, pts: np.ndarray) -> np.ndarray:
    p = np.c_[pts, np.ones(len(pts))] @ G.T
    return p[:, :2] / p[:, 2:3]


def to_pitch(G: np.ndarray) -> np.ndarray:
    Hm = np.linalg.inv(G)
    return Hm / Hm[2, 2]


def _topdown(with_lines: bool = True) -> np.ndarray:
    img = np.zeros((int((WIDTH + 2 * MARGIN) * PPM), int((LENGTH + 2 * MARGIN) * PPM), 3), np.uint8)
    for k in range(-2, 22):   # mowing stripes
        c = (58, 138, 48) if k % 2 else (66, 150, 56)
        cv2.rectangle(img, (int((MARGIN + k * 5.25) * PPM), 0), (int((MARGIN + (k + 1) * 5.25) * PPM), img.shape[0]), c, -1)
    if not with_lines:
        return img
    M = lines.MODEL
    dense = np.vstack([np.linspace(M[i], M[i + 1], 14) for i in range(len(M) - 1) if np.linalg.norm(M[i] - M[i + 1]) < 1.6])
    for p in (dense + MARGIN) * PPM:
        cv2.circle(img, (int(round(p[0])), int(round(p[1]))), 1, (238, 238, 238), -1)
    return img


_TOP: dict[bool, np.ndarray] = {}
_T = np.array([[1 / PPM, 0, -MARGIN], [0, 1 / PPM, -MARGIN], [0, 0, 1.0]])   # top-down px → metres


def boxes_of(G: np.ndarray, pos: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Boxes (x1, y1, x2, y2) of 1.71 m players standing at `pos`, and which are in the picture."""
    if not len(pos):
        return np.zeros((0, 4), np.float32), np.zeros(0, bool)
    foot = project(G, pos)
    scale = np.linalg.norm(project(G, pos + [1.0, 0.0]) - foot, axis=1)
    h, w = 1.71 * scale, 0.6 * scale
    boxes = np.c_[foot[:, 0] - w / 2, foot[:, 1] - h, foot[:, 0] + w / 2, foot[:, 1]]
    seen = (boxes[:, 2] > 0) & (boxes[:, 0] < W) & (boxes[:, 3] > 0) & (boxes[:, 1] < H)
    return boxes.astype(np.float32), seen


def render(G: np.ndarray, pos: np.ndarray, seed: int = 0, ball: np.ndarray | None = None,
           kits: tuple[tuple[int, int, int], ...] = KITS, teams: np.ndarray | None = None,
           with_lines: bool = True) -> np.ndarray:
    """The frame seen through G: grass, lines, players of `teams` (default: alternating), the ball.

    `with_lines` False: the painted lines cannot be seen (washed out by the light, snow, a worn pitch).
    """
    if with_lines not in _TOP:
        _TOP[with_lines] = _topdown(with_lines)
    r = np.random.default_rng(seed)
    img = cv2.warpPerspective(_TOP[with_lines], G @ _T, (W, H), flags=cv2.INTER_AREA, borderValue=(90, 80, 80))
    boxes, seen = boxes_of(G, pos)
    order = np.argsort(boxes[:, 3]) if len(boxes) else []
    for k in order:   # far players first
        if not seen[k]:
            continue
        x1, y1, x2, y2 = boxes[k]
        h = y2 - y1
        kit = kits[int(teams[k]) if teams is not None else k % 2]
        cv2.rectangle(img, (int(x1), int(y1 + .15 * h)), (int(x2), int(y1 + .55 * h)), kit, -1)
        cv2.rectangle(img, (int(x1), int(y1 + .55 * h)), (int(x2), int(y2)), (30, 30, 30), -1)
    if ball is not None:
        b = project(G, np.asarray(ball, float)[None])[0]
        if 0 <= b[0] < W and 0 <= b[1] < H:
            cv2.circle(img, (int(b[0]), int(b[1]) - 3), 3, (250, 250, 250), -1)
    img = np.clip(img.astype(np.int16) + r.integers(-5, 6, img.shape), 0, 255).astype(np.uint8)
    return cv2.GaussianBlur(img, (3, 3), 0)


@dataclass
class Frame:
    t: float
    G: np.ndarray            # pitch metres → image px (truth)
    pos: np.ndarray          # (n, 2) players in metres
    teams: np.ndarray        # (n,) 0 / 1
    ball: np.ndarray         # (2,) metres
    image: np.ndarray | None = None


@dataclass
class Scene:
    """A camera that pans and zooms over `players` running straight, with a ball passed around."""

    players: int = 22
    seed: int = 3
    fps: float = 5.0
    pan: float = 26.0
    zoom: float = 1.15
    zoom_swing: float = 0.25
    tilt: float = 17.0
    period_s: float = 30.0
    speed: float = 0.3      # of the players' drawn speed (m/s, σ 3)
    no_lines: tuple[tuple[float, float], ...] = ()   # [from, to) seconds where the lines cannot be seen

    def frames(self, n: int, images: bool = True) -> Iterator[Frame]:
        r = np.random.default_rng(self.seed)
        pos0 = np.c_[r.uniform(20, 85, self.players), r.uniform(5, 63, self.players)]
        vel = r.normal(0, 3.0, (self.players, 2))
        teams = np.arange(self.players) % 2
        for i in range(n):
            t = i / self.fps
            ph = t / self.period_s * 2 * np.pi
            G = camera_G(self.pan * np.sin(ph), self.zoom + self.zoom_swing * np.sin(2.3 * ph), self.tilt)
            pos = np.clip(pos0 + vel * t * self.speed, [2, 2], [LENGTH - 2, WIDTH - 2])
            # The ball goes from player to player, two seconds each.
            if self.players:
                k, f = int(t // 2) % self.players, (t % 2) / 2
                ball = pos[k] * (1 - f) + pos[(k + 1) % self.players] * f
            else:
                ball = np.array([LENGTH / 2, WIDTH / 2])
            lined = not any(a <= t < b for a, b in self.no_lines)
            yield Frame(t, G, pos, teams, ball, render(G, pos, i, ball, teams=teams, with_lines=lined) if images else None)


@dataclass
class FakePitch:
    """Keypoints = truth + noise (σ px), the visible ones only: stands in for the keypoint network.

    `bad_every`: every n-th call the landmarks are off together by `bad_px` (a
    wrong but self-consistent answer, as the network gives on some frames).
    """

    sigma: float = 2.0
    bad_every: int = 0
    bad_px: float = 40.0
    G: np.ndarray | None = None
    calls: int = 0
    r: np.random.Generator = field(default_factory=lambda: np.random.default_rng(1))

    def keypoints(self, frame: np.ndarray) -> PitchKeypoints | None:
        self.calls += 1
        assert self.G is not None
        xy = project(self.G, VERTICES.astype(float))
        vis = (xy[:, 0] > 5) & (xy[:, 0] < W - 5) & (xy[:, 1] > 5) & (xy[:, 1] < H - 5)
        xy = xy + self.r.normal(0, self.sigma, xy.shape)
        if self.bad_every and self.calls % self.bad_every == 0:
            xy = xy + self.r.normal(0, self.bad_px, 2)
        return PitchKeypoints(xy=xy.astype(np.float32), conf=np.where(vis, 0.9, 0.05).astype(np.float32), score=0.9)


@dataclass
class FakeDetector:
    """Detections = the true boxes + jitter; a share is missed, a share comes with a low score.

    Call `look_at(frame)` before each picture. Tiles (a narrower picture) are answered
    from the same truth, so `ball_tiles` and the full-resolution tiles can be exercised.
    """

    miss: float = 0.0
    weak: float = 0.0          # share of the players seen only with a low score (0.1-0.3)
    jitter: float = 1.0
    ball_seen: float = 1.0     # on the whole frame
    ball_seen_tile: float = 1.0
    conf: float = 0.3
    low_conf: float | None = None
    truth: Frame | None = None
    calls: int = 0
    r: np.random.Generator = field(default_factory=lambda: np.random.default_rng(2))
    size: int = 640

    def look_at(self, truth: Frame) -> None:
        self.truth, self._tiles = truth, 0

    def __call__(self, frame: np.ndarray) -> Detections:
        self.calls += 1
        f = self.truth
        assert f is not None
        fh, fw = frame.shape[:2]
        sx = fh / H                # full-resolution frames are the same picture, larger
        tile = fw < W * sx - 1
        x0 = 0.0
        if tile:
            # Tiles come in pairs: the left one, then the right one (detect.ball_tiles, detect_tiles).
            x0 = 0.0 if getattr(self, "_tiles", 0) % 2 == 0 else W * sx - fw
            self._tiles = getattr(self, "_tiles", 0) + 1
        boxes, seen = boxes_of(f.G, f.pos)
        boxes = boxes * sx - [x0, 0, x0, 0]
        seen &= (boxes[:, 2] > 0) & (boxes[:, 0] < fw)
        out_b, out_s, out_k = [], [], []
        floor = self.conf if self.low_conf is None else self.low_conf
        for k in np.where(seen)[0]:
            u = self.r.random()
            if u < self.miss:
                continue
            score = self.r.uniform(0.1, 0.29) if u < self.miss + self.weak else self.r.uniform(0.6, 0.95)
            if score < floor:
                continue
            out_b.append(boxes[k] + self.r.normal(0, self.jitter, 4))
            out_s.append(score)
            out_k.append(KINDS.index("player"))
        b = project(f.G, f.ball[None])[0] * sx - [x0, 0]
        if 0 <= b[0] < fw and 0 <= b[1] < fh and self.r.random() < (self.ball_seen_tile if tile else self.ball_seen):
            out_b.append([b[0] - 4, b[1] - 7, b[0] + 4, b[1] + 1])
            out_s.append(0.5)
            out_k.append(KINDS.index("ball"))
        if not out_b:
            return Detections(np.zeros((0, 4), np.float32), np.zeros(0, np.float32), np.zeros(0, int))
        return Detections(np.array(out_b, np.float32), np.array(out_s, np.float32), np.array(out_k, int))


def reader(scene: Scene, detector: FakeDetector | None = None, pitch: FakePitch | None = None, seconds: float | None = None):
    """A stand-in for frames.read_frames that plays the scene and tells the fake models the truth of each picture.

        monkeypatch.setattr(pipeline, "read_frames", synthetic.reader(scene, detector, pitch, 20))
    """
    from dataclasses import replace

    def read_frames(path, fps, width, height, start=0.0, duration=None):
        length = duration if duration is not None else seconds
        assert length is not None
        for f in replace(scene, fps=fps).frames(int(round(length * fps))):
            if detector is not None:
                detector.look_at(f)
            if pitch is not None:
                pitch.G = f.G
            image = f.image if (width, height) == (W, H) else cv2.resize(f.image, (width, height), interpolation=cv2.INTER_LINEAR)
            yield f.t, image

    return read_frames


def write_clip(path: Path, scene: Scene, seconds: float, size: tuple[int, int] = (1920, 1080)) -> list[Frame]:
    """Writes the scene as an H.264 clip (ffmpeg) and returns its frames without the pictures."""
    n = int(seconds * scene.fps)
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
           "-s", f"{W}x{H}", "-r", f"{scene.fps:g}", "-i", "pipe:0", "-vf", f"scale={size[0]}:{size[1]}",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", str(path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert proc.stdin is not None
    truth = []
    try:
        for f in scene.frames(n):
            proc.stdin.write(f.image.tobytes())
            f.image = None
            truth.append(f)
    finally:
        proc.stdin.close()
        proc.wait()
    return truth
