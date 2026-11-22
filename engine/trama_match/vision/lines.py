"""Refining a pitch calibration on the painted lines.

Keypoints alone can leave the homography poorly constrained: with the camera on
the centre circle (typical of tactical footage) all landmarks lie on the
halfway line and around the circle, and errors grow quickly towards the
touchlines and the boxes. Here the whole pitch model (touchlines, goal lines,
halfway line, circle, boxes, arcs) is projected into the picture and the
homography is adjusted until the projected lines sit on the white lines that
are actually visible.
"""

from __future__ import annotations

import cv2
import numpy as np
from scipy.optimize import least_squares

from .pitch import ARC_TIP, CIRCLE_R, GOAL_L, GOAL_W, LENGTH, PENALTY_L, PENALTY_W, SPOT, WIDTH

STEP = 1.0          # m between model points
CLIP_PX = 25.0      # residual cap: a line not found in the picture weighs no more than this
# Coarse to fine: (margin around the picture in px, residual cap, robust scale, keypoint weight).
# The coarse pass pulls lines that are tens of pixels away; the fine one settles on them.
STAGES = ((60.0, 70.0, 10.0, 0.3), (0.0, CLIP_PX, 3.0, 0.1))
ON_LINE_PX = 3.0    # a model point this close to a white pixel counts as "on the line"


def _segment(a: tuple[float, float], b: tuple[float, float]) -> np.ndarray:
    n = max(2, int(np.hypot(b[0] - a[0], b[1] - a[1]) / STEP) + 1)
    return np.linspace(a, b, n)


def _arc(cx: float, cy: float, r: float, a0: float, a1: float) -> np.ndarray:
    n = max(4, int(abs(a1 - a0) * r / STEP))
    ang = np.linspace(a0, a1, n)
    return np.c_[cx + r * np.cos(ang), cy + r * np.sin(ang)]


def _model() -> np.ndarray:
    L, W = LENGTH, WIDTH
    parts = [
        _segment((0, 0), (L, 0)), _segment((0, W), (L, W)),
        _segment((0, 0), (0, W)), _segment((L, 0), (L, W)),
        _segment((L / 2, 0), (L / 2, W)),
        _arc(L / 2, W / 2, CIRCLE_R, 0, 2 * np.pi),
    ]
    for x0, s in ((0.0, 1.0), (L, -1.0)):
        for depth, width in ((PENALTY_L, PENALTY_W), (GOAL_L, GOAL_W)):
            y0, y1 = (W - width) / 2, (W + width) / 2
            x1 = x0 + s * depth
            parts += [_segment((x0, y0), (x1, y0)), _segment((x1, y0), (x1, y1)), _segment((x0, y1), (x1, y1))]
        # The "D": the part of the penalty arc outside the box.
        half = np.arccos((PENALTY_L - SPOT) / CIRCLE_R)
        centre = np.pi if s < 0 else 0.0
        parts.append(_arc(x0 + s * SPOT, W / 2, CIRCLE_R, centre - half, centre + half))
    return np.vstack(parts)


MODEL = _model()
assert ARC_TIP > PENALTY_L  # the arc tip lies outside the box


def pitch_region(frame: np.ndarray, hsv: np.ndarray | None = None) -> np.ndarray:
    """The playing surface: the largest grass area with its holes (lines, players) filled.

    Its own outline is used, not a convex hull, so the ad boards and their
    lettering along the far touchline stay out.
    """
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV) if hsv is None else hsv
    grass = cv2.inRange(hsv, (35, 50, 40), (85, 255, 255))  # not the yellow of the ad boards
    # Close first: the painted lines and the players would otherwise split the grass into pieces.
    grass = cv2.morphologyEx(grass, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    grass = cv2.morphologyEx(grass, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    contours, _ = cv2.findContours(grass, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    region = np.zeros(grass.shape, np.uint8)
    if not contours:
        return region
    cv2.drawContours(region, [max(contours, key=cv2.contourArea)], -1, 255, cv2.FILLED)
    return cv2.erode(region, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))


def line_mask(frame: np.ndarray, region: np.ndarray | None = None, hsv: np.ndarray | None = None) -> np.ndarray:
    """White, thin, low-saturation marks on the playing surface. `hsv`: the frame already converted."""
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV) if hsv is None else hsv
    region = pitch_region(frame, hsv) if region is None else region
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    tophat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    white = (tophat > 12) & (hsv[..., 1] < 110) & (region > 0)
    mask = white.astype(np.uint8) * 255
    # Drop specks (shirt numbers, socks, the ball) that are not line-shaped.
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    w, h, area = stats[:, cv2.CC_STAT_WIDTH], stats[:, cv2.CC_STAT_HEIGHT], stats[:, cv2.CC_STAT_AREA]
    elongated = (np.maximum(w, h) >= 18) & (area < 0.5 * w * h + 40)
    elongated[0] = False
    return elongated[labels].astype(np.uint8) * 255


# The grass in view must land on the pitch, as an area and not as a point or a line.
SANE_INSIDE = 0.75      # share of the grass points that must fall on the pitch (with a margin)
SANE_MARGIN_M = 5.0
SANE_MIN_AREA_M2 = 60.0


def sane(H: np.ndarray, region: np.ndarray) -> bool:
    """Whether a homography image → pitch is physically possible for this frame.

    The line fit can fall into degenerate solutions that score perfectly (the
    whole pitch squeezed onto one white pixel): those map the grass in view to
    a point, or far off the pitch. A frame with hardly any grass is not judged.
    """
    h, w = region.shape
    ys, xs = np.nonzero(region[::16, ::16])
    if len(xs) < 0.05 * (h // 16) * (w // 16):
        return True
    pts = np.c_[xs * 16, ys * 16].astype(np.float64)
    p = np.c_[pts, np.ones(len(pts))] @ H.T
    if not ((p[:, 2] > 0).all() or (p[:, 2] < 0).all()):
        return False  # the horizon crosses the grass: impossible
    q = p[:, :2] / p[:, 2:3]
    m = SANE_MARGIN_M
    inside = (q[:, 0] > -m) & (q[:, 0] < LENGTH + m) & (q[:, 1] > -m) & (q[:, 1] < WIDTH + m)
    if inside.mean() < SANE_INSIDE:
        return False
    hull = cv2.convexHull(q[inside].astype(np.float32))
    return cv2.contourArea(hull) >= SANE_MIN_AREA_M2


def _bilinear(img: np.ndarray, pts: np.ndarray, border: float = CLIP_PX) -> np.ndarray:
    return cv2.remap(img, pts[:, 0].astype(np.float32).reshape(-1, 1), pts[:, 1].astype(np.float32).reshape(-1, 1),
                     cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=border).ravel()


def _project(G: np.ndarray, pts: np.ndarray) -> np.ndarray:
    p = np.c_[pts, np.ones(len(pts))] @ G.T
    return p[:, :2] / p[:, 2:3]


def _padded(img: np.ndarray, border: float) -> np.ndarray:
    """The picture with one pixel of `border` all around, for `_sample`."""
    return cv2.copyMakeBorder(img.astype(np.float64), 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=float(border))


def _sample(padded: np.ndarray, pts: np.ndarray, border: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Bilinear value of a picture (given `_padded`) at `pts`, with its exact slope along x and y.

    The same reading as `_bilinear` (cv2.remap with a constant border) without
    its 1/32 px rounding, so value and slope belong to the same surface.
    """
    h, w = padded.shape[0] - 2, padded.shape[1] - 2
    x, y = pts[:, 0], pts[:, 1]
    ok = (x > -1) & (x < w) & (y > -1) & (y < h)   # False for NaN too
    xs, ys = np.where(ok, x, 0.0), np.where(ok, y, 0.0)
    x0, y0 = np.floor(xs), np.floor(ys)
    fx, fy = xs - x0, ys - y0
    i = (y0.astype(np.intp) + 1) * (w + 2) + x0.astype(np.intp) + 1   # in the padded picture
    flat = padded.reshape(-1)
    v00, v10, v01, v11 = flat[i], flat[i + 1], flat[i + w + 2], flat[i + w + 3]
    top, bottom = v00 + (v10 - v00) * fx, v01 + (v11 - v01) * fx
    dx = (v10 - v00) * (1 - fy) + (v11 - v01) * fy
    dy = bottom - top
    return np.where(ok, top + dy * fy, border), np.where(ok, dx, 0.0), np.where(ok, dy, 0.0)


def alignment(G: np.ndarray, dist: np.ndarray) -> tuple[float, int]:
    """Share of the model points in the picture that sit on a white line, and how many are in the picture."""
    h, w = dist.shape
    pts = _project(G, MODEL)
    inside = (pts[:, 0] >= 0) & (pts[:, 0] < w - 1) & (pts[:, 1] >= 0) & (pts[:, 1] < h - 1)
    if inside.sum() < 20:
        return 0.0, int(inside.sum())
    d = _bilinear(dist, pts[inside])
    return float((d <= ON_LINE_PX).mean()), int(inside.sum())


def _grass_points(region: np.ndarray, step: int = 24) -> np.ndarray | None:
    ys, xs = np.nonzero(region[::step, ::step])
    if len(xs) < 20:
        return None
    return np.c_[xs * step, ys * step].astype(np.float64)


def _area_on_pitch(H: np.ndarray, pts: np.ndarray) -> float:
    """Area (m²) of the grass in view mapped onto the pitch; 0 when the mapping folds it."""
    p = np.c_[pts, np.ones(len(pts))] @ H.T
    if not ((p[:, 2] > 0).all() or (p[:, 2] < 0).all()):
        return 0.0
    q = (p[:, :2] / p[:, 2:3]).astype(np.float32)
    if not np.isfinite(q).all():
        return 0.0
    return float(cv2.contourArea(cv2.convexHull(q)))


def distance_map(mask: np.ndarray) -> np.ndarray:
    """Distance in px of every pixel from the nearest white line of `line_mask`."""
    return cv2.distanceTransform(255 - mask, cv2.DIST_L2, 5).astype(np.float32)


# The fit may change the area of grass in view by at most this factor, either way.
AREA_FACTOR = 2.0


def refine(H: np.ndarray, frame: np.ndarray, anchors: tuple[np.ndarray, np.ndarray] | None = None,
           mask: np.ndarray | None = None, passes: int = 2, region: np.ndarray | None = None,
           analytic: bool | None = None, distance: np.ndarray | None = None) -> tuple[np.ndarray, float] | None:
    """Homography image → pitch adjusted on the visible lines, with its alignment score (0..1).

    `anchors` are (pitch points, image points) from the keypoints, kept as a
    weak constraint so the fit cannot slide along a single line.
    `passes`: 2 from a rough start (keypoints), 1 from a start that is already
    close (the previous frame). With `region` (the grass in view) the fit may
    not shrink or stretch that area beyond AREA_FACTOR: lines alone also fit
    perfectly a pitch squeezed onto a single white line. When the fit does not improve the alignment the
    starting homography is returned with its own score; None when too few lines are in view.

    `analytic`: the derivatives of the fit are computed exactly (one evaluation
    per step) instead of by moving each of the eight parameters in turn (nine).
    False keeps the old numeric fit, as the reference for tests and comparisons.
    None (default) = exact, except from a rough start with no anchors (two passes: ground.py), where
    the two fits were not equivalent on synthetic frames (scripts/eval/refine_equivalence.py: the exact
    one ended more than 0.3 m worse in 29 cases of 400 and better in 16) and the numeric one stays.
    `distance`: `distance_map(mask)` when the caller already has it.
    """
    if analytic is None:
        analytic = passes == 1 or anchors is not None
    mask = line_mask(frame) if mask is None else mask
    if mask.sum() / 255 < 200:
        return None
    full = distance_map(mask) if distance is None else distance
    dist = np.minimum(full, CLIP_PX)
    h, w = dist.shape
    G0 = np.linalg.inv(H)
    G0 = G0 / G0[2, 2]
    before, n_in = alignment(G0, dist)
    if n_in < 20:
        return None

    # Normalised coordinates keep the eight parameters on similar scales.
    Tp = np.array([[1 / 50, 0, -LENGTH / 100], [0, 1 / 50, -WIDTH / 100], [0, 0, 1]])
    Ti = np.array([[2 / w, 0, -1], [0, 2 / w, -h / w], [0, 0, 1]])
    Gn0 = Ti @ G0 @ np.linalg.inv(Tp)
    Gn0 = Gn0 / Gn0[2, 2]

    def unpack(x: np.ndarray) -> np.ndarray:
        Gn = np.append(x, 1.0).reshape(3, 3)
        return np.linalg.inv(Ti) @ Gn @ Tp

    grass = _grass_points(region) if region is not None else None
    area0 = _area_on_pitch(H, grass) if grass is not None else 0.0

    G = G0
    for margin, clip, scale, weight in STAGES[-passes:]:
        capped = np.minimum(full, clip)
        pts0 = _project(G, MODEL)
        sel = (pts0[:, 0] >= -margin) & (pts0[:, 0] < w + margin) & (pts0[:, 1] >= -margin) & (pts0[:, 1] < h + margin)
        model = MODEL[sel]

        # The keypoints weigh as a group, whatever the number of model points in view.
        anchor_w = weight * np.sqrt(len(model) / (2 * len(anchors[0]))) if anchors is not None and len(anchors[0]) else 0.0

        def out_of_bounds(Gx: np.ndarray) -> bool:
            if area0 <= 0:
                return False
            try:
                area = _area_on_pitch(np.linalg.inv(Gx), grass)
            except np.linalg.LinAlgError:
                area = 0.0
            return not area0 / AREA_FACTOR <= area <= area0 * AREA_FACTOR

        def residuals(x: np.ndarray) -> np.ndarray:
            Gx = unpack(x)
            pts = _project(Gx, model)
            r = _bilinear(capped, pts, clip)
            if out_of_bounds(Gx):
                r = np.full_like(r, clip)  # out of bounds: as bad as no line found at all
            if anchors is not None:
                r = np.r_[r, anchor_w * (_project(Gx, anchors[0]) - anchors[1]).ravel()]
            return r

        # Exact derivatives. A model point q (normalised pitch) goes to u = Gn·q and to the
        # picture at (w/2·u0/u2 + w/2, w/2·u1/u2 + h/2): the slope of the distance map there
        # times the derivative of that point by each of the eight entries of Gn.
        q_model = np.c_[model, np.ones(len(model))] @ Tp.T
        q_anchor = np.c_[anchors[0], np.ones(len(anchors[0]))] @ Tp.T if anchors is not None else None
        padded = _padded(capped, clip) if analytic else None
        memo: dict[bytes, tuple[np.ndarray, np.ndarray]] = {}

        def point_jacobian(x: np.ndarray, q: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
            u = q @ np.append(x, 1.0).reshape(3, 3).T
            with np.errstate(divide="ignore", invalid="ignore"):
                k = (w / 2) / u[:, 2]
                px, py = k * u[:, 0], k * u[:, 1]
                kq = k[:, None] * q
                jx, jy = np.zeros((len(q), 8)), np.zeros((len(q), 8))
                jx[:, 0:3] = kq
                jx[:, 6:8] = -(px / u[:, 2])[:, None] * q[:, :2]
                jy[:, 3:6] = kq
                jy[:, 6:8] = -(py / u[:, 2])[:, None] * q[:, :2]
            return np.stack([px + w / 2, py + h / 2], 1), jx, jy

        def both(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
            key = x.tobytes()
            if key not in memo:
                memo.clear()
                pts, jx, jy = point_jacobian(x, q_model)
                r, gx, gy = _sample(padded, pts, clip)
                J = gx[:, None] * jx + gy[:, None] * jy
                if out_of_bounds(unpack(x)):
                    r, J = np.full_like(r, clip), np.zeros_like(J)
                if q_anchor is not None:
                    apts, ax, ay = point_jacobian(x, q_anchor)
                    r = np.concatenate([r, anchor_w * (apts - anchors[1]).ravel()])
                    Ja = np.empty((2 * len(apts), 8))
                    Ja[0::2], Ja[1::2] = ax, ay
                    J = np.vstack([J, anchor_w * Ja])
                if not (np.isfinite(r).all() and np.isfinite(J).all()):
                    r, J = np.nan_to_num(r, nan=clip, posinf=clip, neginf=clip), np.nan_to_num(J, posinf=0.0, neginf=0.0)
                memo[key] = (r, J)
            return memo[key]

        x0 = (Ti @ G @ np.linalg.inv(Tp)).ravel()
        x0 = (x0 / x0[8])[:8]
        try:
            if analytic:
                res = least_squares(lambda x: both(x)[0], x0, jac=lambda x: both(x)[1], loss="soft_l1", f_scale=scale,
                                    max_nfev=60 * passes)
            else:
                res = least_squares(residuals, x0, loss="soft_l1", f_scale=scale, diff_step=1e-4, max_nfev=60 * passes)
        except (ValueError, np.linalg.LinAlgError):
            return None
        G = unpack(res.x)
        G = G / G[2, 2]
    after, n_in = alignment(G, dist)
    if n_in < 20 or after < before:
        return H / H[2, 2], before
    Hn = np.linalg.inv(G)
    return Hn / Hn[2, 2], after
