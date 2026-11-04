import { describe, expect, it } from "vitest";
import { inFrontOf, KEY_HEIGHT as H, KEY_WIDTH as W, pitchKey } from "./pitchKey";

/** Stands above, mown stripes, a white line and a player, on a frame of the key's size. */
function frame(shirt: [number, number, number] = [245, 236, 0]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(W * H * 4);
  const set = (x: number, y: number, c: [number, number, number]) => out.set([...c, 255], (y * W + x) * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (y < 150) set(x, y, [60, 40, 45]);
      else set(x, y, Math.trunc(x / 60) % 2 ? [58, 110, 50] : [70, 130, 60]);
      if (y >= 400 && y < 402) set(x, y, [240, 240, 235]);
      if (x >= 300 && x < 318 && y >= 250 && y < 295) set(x, y, shirt);
    }
  }
  return out;
}
const at = (m: Uint8Array, x: number, y: number) => !!m[y * W + x];

describe("chroma key del campo", () => {
  it("separa il campo da ciò che sta intorno", () => {
    const key = pitchKey(frame())!;
    expect(at(key.field, 450, 50)).toBe(false);
    expect(at(key.field, 450, 350)).toBe(true);
  });

  it("trova il giocatore in maglia gialla, non le linee né le righe del prato", () => {
    const { foreground } = pitchKey(frame())!;
    expect(at(foreground, 309, 272)).toBe(true);
    expect(at(foreground, 150, 400)).toBe(false);
    expect(at(foreground, 65, 250)).toBe(false);
    expect(at(foreground, 150, 250)).toBe(false);
  });

  it("stacca dal prato anche una maglia verde scuro", () => {
    expect(at(pitchKey(frame([15, 55, 20]))!.foreground, 309, 272)).toBe(true);
  });

  it("senza prato non fa nulla", () => {
    const crowd = new Uint8ClampedArray(W * H * 4).map((_, i) => (i % 4 === 3 ? 255 : (Math.trunc(i / 4) * 37) % 80));
    expect(pitchKey(crowd)).toBeNull();
  });

  it("copre tutto ciò che sta fuori dal campo e il giocatore", () => {
    const key = pitchKey(frame())!;
    const out = new Uint8ClampedArray(W * H * 4);
    inFrontOf(key, out);
    const opaque = (x: number, y: number) => out[(y * W + x) * 4 + 3] === 255;
    expect(opaque(450, 50)).toBe(true);
    expect(opaque(309, 272)).toBe(true);
    expect(opaque(450, 350)).toBe(false);
  });
});

describe("linee larghe vicino alla telecamera", () => {
  it("non sono giocatori, una maglia bianca sì", () => {
    const image = frame([240, 240, 235]);
    for (let y = 480; y < 490; y++) {
      for (let x = 0; x < W; x++) image.set([235, 240, 230, 255], (y * W + x) * 4);
    }
    const { foreground } = pitchKey(image)!;
    expect(at(foreground, 450, 485)).toBe(false);
    expect(at(foreground, 309, 272)).toBe(true);
  });
});
