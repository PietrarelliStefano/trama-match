"""Drawings of the analysis: annotated frames, 2D pitch, heat maps (for checks and reports)."""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

from .pitch import CIRCLE_R, GOAL_L, GOAL_W, LENGTH, PENALTY_L, PENALTY_W, WIDTH

REFEREE_BGR = (180, 60, 220)
UNKNOWN_BGR = (170, 170, 170)


def team_color(team: int, colors: list[list[int]] | None) -> tuple[int, int, int]:
    if team == -3:
        return REFEREE_BGR
    if team in (0, 1) and colors:
        return tuple(int(c) for c in colors[team])  # type: ignore[return-value]
    return UNKNOWN_BGR


def pitch_canvas(scale: float = 8.0, margin: int = 16) -> np.ndarray:
    w, h = int(LENGTH * scale) + 2 * margin, int(WIDTH * scale) + 2 * margin
    img = np.full((h, w, 3), (52, 110, 48), np.uint8)
    line = (235, 240, 235)

    def p(x, y):
        return int(margin + x * scale), int(margin + y * scale)

    cv2.rectangle(img, p(0, 0), p(LENGTH, WIDTH), line, 2)
    cv2.line(img, p(LENGTH / 2, 0), p(LENGTH / 2, WIDTH), line, 2)
    cv2.circle(img, p(LENGTH / 2, WIDTH / 2), int(CIRCLE_R * scale), line, 2)
    for x0, s in ((0, 1), (LENGTH, -1)):
        for depth, width in ((PENALTY_L, PENALTY_W), (GOAL_L, GOAL_W)):
            cv2.rectangle(img, p(x0, (WIDTH - width) / 2), p(x0 + s * depth, (WIDTH + width) / 2), line, 2)
    return img


def draw_pitch(sample: dict[str, Any], colors: list[list[int]] | None, scale: float = 8.0, margin: int = 16) -> np.ndarray:
    img = pitch_canvas(scale, margin)
    for obj in sample["objs"]:
        pos = obj[7]
        if pos is None:
            continue
        c = team_color(obj[2], colors)
        center = (int(margin + pos[0] * scale), int(margin + pos[1] * scale))
        cv2.circle(img, center, 7, c, -1)
        cv2.circle(img, center, 7, (20, 20, 20), 1)
    ball = sample.get("ball")
    if ball and ball[3]:
        cv2.circle(img, (int(margin + ball[3][0] * scale), int(margin + ball[3][1] * scale)), 5, (255, 255, 255), -1)
    return img


def draw_frame(frame: np.ndarray, sample: dict[str, Any], colors: list[list[int]] | None) -> np.ndarray:
    out = frame.copy()
    h, w = out.shape[:2]
    for obj in sample["objs"]:
        x1, y1, x2, y2 = (np.array(obj[3:7]) * [w, h, w, h]).astype(int)
        c = team_color(obj[2], colors)
        cv2.ellipse(out, ((x1 + x2) // 2, y2), (max(8, (x2 - x1) // 2), max(4, (x2 - x1) // 5)), 0, -30, 210, c, 3)
        if obj[0]:
            cv2.putText(out, str(obj[0]), (x1, y1 - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.6, c, 2)
    ball = sample.get("ball")
    if ball:
        bx, by = int(ball[0] * w), int(ball[1] * h)
        cv2.circle(out, (bx, by), 14, (0, 220, 255), 3)
    label = f"{sample['shot'].replace('_', ' ')}  calibrazione {int(sample['q'] * 100)}%"
    cv2.putText(out, label, (20, h - 20), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
    return out


def heatmap_image(grid: np.ndarray, scale: float = 8.0, margin: int = 16, color=(0, 140, 255)) -> np.ndarray:
    canvas = pitch_canvas(scale, margin)
    if grid.max() <= 0:
        return canvas
    smooth = cv2.GaussianBlur(grid, (0, 0), sigmaX=2.5)
    smooth = smooth / smooth.max()
    big = cv2.resize(smooth, (int(LENGTH * scale), int(WIDTH * scale)), interpolation=cv2.INTER_CUBIC)
    heat = cv2.applyColorMap((np.clip(big, 0, 1) * 255).astype(np.uint8), cv2.COLORMAP_INFERNO)
    alpha = (np.clip(big, 0, 1) ** 0.6 * 0.85)[..., None]
    roi = canvas[margin:margin + big.shape[0], margin:margin + big.shape[1]]
    canvas[margin:margin + big.shape[0], margin:margin + big.shape[1]] = (roi * (1 - alpha) + heat * alpha).astype(np.uint8)
    return canvas
