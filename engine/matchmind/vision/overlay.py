"""Replays in broadcast footage, found through the on-screen graphics.

Broadcasters keep a scoreboard on screen during live play and hide it during
replays. The graphics are found as the parts of the picture whose edges stay
put while the camera moves; a stretch where a usually-present graphic is
missing is a replay. Graphics that are always there (a channel logo) or that
come and go on their own (a see-through watermark) say nothing and are ignored.
Footage without graphics (most tactical cameras) simply has no replays.
"""

from __future__ import annotations

import cv2
import numpy as np

SMALL = (320, 180)
LEARN_SAMPLES = 900        # samples (3 min at 5 per second) used to find the graphics
EDGE_SHARE = 0.5           # a pixel belongs to a graphic when it is an edge this often
MIN_AREA = 120             # px at SMALL: smaller marks are ignored
MIN_PRESENCE = 0.75        # a graphic must be on screen at least this often to be informative
MAX_PRESENCE = 0.995       # ...and missing sometimes
MATCH = 0.5                # correlation with the graphic's usual look to count as present
REPLAY_MIN_S, REPLAY_MAX_S = 2.0, 60.0
EDGE_PAD_S = 0.4           # the transition frames around a replay go with it
CUT_NEAR_S = 1.5           # a replay starts and ends with a cut (or a wipe) this close to it


def _ncc(patches: np.ndarray, template: np.ndarray) -> np.ndarray:
    tz = (template - template.mean()) / (template.std() + 1e-6)
    p = patches.astype(np.float32)
    pz = (p - p.mean((1, 2), keepdims=True)) / (p.std((1, 2), keepdims=True) + 1e-6)
    return (pz * tz).mean((1, 2))


class ReplayFinder:
    def __init__(self) -> None:
        self.learning: list[np.ndarray] = []         # small grey frames until the graphics are known
        self.boxes: list[tuple[int, int, int, int]] | None = None
        self.patches: list[list[np.ndarray]] = []    # per graphic, its patch in every sample

    def update(self, frame: np.ndarray) -> None:
        grey = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), SMALL, interpolation=cv2.INTER_AREA)
        if self.boxes is None:
            self.learning.append(grey)
            if len(self.learning) >= LEARN_SAMPLES:
                self._find_graphics()
            return
        for k, (x, y, w, h) in enumerate(self.boxes):
            # A copy: a view would keep the whole small frame alive for every sample.
            self.patches[k].append(grey[y:y + h, x:x + w].copy())

    def _find_graphics(self) -> None:
        frames = np.array(self.learning)
        edges = np.array([cv2.Canny(g, 60, 160) > 0 for g in frames]).mean(0)
        mask = cv2.dilate((edges > EDGE_SHARE).astype(np.uint8), np.ones((5, 5), np.uint8))
        n, _, stats, _ = cv2.connectedComponentsWithStats(mask)
        self.boxes = [tuple(int(v) for v in stats[i, :4]) for i in range(1, n) if stats[i, 4] >= MIN_AREA]
        self.patches = [[g[y:y + h, x:x + w].copy() for g in frames] for x, y, w, h in self.boxes]
        self.learning = []

    def finish(self, times: list[float], cuts: list[float] | None = None) -> list[bool]:
        """Replay flag for each sample.

        With `cuts` (times of the shot changes), a stretch counts only if the
        director cut in and out of it: a tactical camera that pans away from a
        stand or a roof edge that looked like a graphic has no cuts.
        """
        if self.boxes is None:
            if len(self.learning) < 50:          # too short to tell graphics from the picture
                return [False] * len(times)
            self._find_graphics()
        missing = np.zeros(len(times), bool)
        informative = False
        for patches in self.patches:
            stack = np.array(patches)
            present = _ncc(stack, np.median(stack, 0)) >= MATCH
            if MIN_PRESENCE <= present.mean() <= MAX_PRESENCE:
                informative = True
                missing |= ~present[: len(times)]
        if not informative:
            return [False] * len(times)
        flags = [False] * len(times)
        t = np.array(times)
        i = 0
        while i < len(times):
            if not missing[i]:
                i += 1
                continue
            j = i
            while j + 1 < len(times) and missing[j + 1]:
                j += 1
            # Graphics not yet on (or already off) at the start and end of the video are not a replay.
            at_edge = i == 0 or j == len(times) - 1
            cut_in_out = cuts is None or (
                any(abs(c - t[i]) <= CUT_NEAR_S for c in cuts) and any(abs(c - t[j]) <= CUT_NEAR_S for c in cuts))
            if not at_edge and cut_in_out and REPLAY_MIN_S <= t[j] - t[i] <= REPLAY_MAX_S:
                for k in np.where((t >= t[i] - EDGE_PAD_S) & (t <= t[j] + EDGE_PAD_S))[0]:
                    flags[k] = True
            i = j + 1
        return flags
