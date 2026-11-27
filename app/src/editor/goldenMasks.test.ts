/**
 * Common golden test of the masks (CM4): the preview gives the same masks as the export on the frames of
 * `tests/golden-masks/` (written by `scripts/eval/golden_masks.py`; the engine checks the same files in
 * `engine/tests/test_golden_masks.py`). A change to one side only breaks one of the two tests.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { pitchKey } from "./pitchKey";
import { markPlayer, type Box } from "./playerMask";

interface Case {
  kind: "players" | "key";
  name: string;
  w: number;
  h: number;
  frame: string;
  boxes: Box[];
  pitch: number[][] | null;
  lines?: string | null;
  previous?: string | null;
  expected: { mask?: string; field?: string; foreground?: string; none?: boolean };
}

const folder = new URL("../../../tests/golden-masks/", import.meta.url);
const read = (name: string) => gunzipSync(readFileSync(new URL(name, folder)));
const cases: Case[] = JSON.parse(readFileSync(new URL("casi.json", folder), "utf8")).cases;

function rgba(c: Case): Uint8ClampedArray {
  const rgb = read(c.frame);
  const out = new Uint8ClampedArray(c.w * c.h * 4);
  for (let i = 0; i < c.w * c.h; i++) {
    out[i * 4] = rgb[i * 3];
    out[i * 4 + 1] = rgb[i * 3 + 1];
    out[i * 4 + 2] = rgb[i * 3 + 2];
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Where two masks differ, said so that a failure points at the place. */
function differences(got: ArrayLike<number>, file: string, w: number): string {
  const want = read(file);
  let [count, first] = [0, -1];
  for (let i = 0; i < want.length; i++) {
    if (!got[i] !== !want[i]) {
      count++;
      if (first < 0) first = i;
    }
  }
  return count ? `${count} pixel diversi, il primo in (${first % w}, ${Math.trunc(first / w)})` : "";
}

describe("maschere d'oro: anteprima = export", () => {
  for (const c of cases.filter((k) => k.kind === "players")) {
    it(c.name, () => {
      const frame = rgba(c);
      const out = new Uint8ClampedArray(c.w * c.h * 4);
      const lines: [number, number][] | undefined = c.lines ? JSON.parse(read(c.lines).toString("utf8")) : undefined;
      let previous: Uint8ClampedArray | null = null;
      if (c.previous) {
        const bits = read(c.previous);
        previous = new Uint8ClampedArray(c.w * c.h * 4);
        for (let i = 0; i < bits.length; i++) previous[i * 4 + 3] = bits[i] ? 255 : 0;
      }
      for (const [x1, y1, x2, y2] of c.boxes) markPlayer(frame, out, c.w, c.h, [x1 * c.w, y1 * c.h, x2 * c.w, y2 * c.h], lines, previous);
      const alpha = new Uint8Array(c.w * c.h);
      for (let i = 0; i < alpha.length; i++) alpha[i] = out[i * 4 + 3];
      expect(differences(alpha, c.expected.mask!, c.w)).toBe("");
    });
  }

  for (const c of cases.filter((k) => k.kind === "key")) {
    it(c.name, () => {
      const found = pitchKey(rgba(c), c.w, c.h, c.pitch ? c.pitch.flat() : null);
      if (c.expected.none) {
        expect(found).toBeNull();
        return;
      }
      expect(found).not.toBeNull();
      expect(differences(found!.field, c.expected.field!, c.w)).toBe("");
      expect(differences(found!.foreground, c.expected.foreground!, c.w)).toBe("");
    });
  }
});
