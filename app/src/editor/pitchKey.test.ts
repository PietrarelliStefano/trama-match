import { describe, expect, it } from "vitest";
import { fieldFromPitch, inFrontOf, keyPixels, KEY_HEIGHT as H, KEY_WIDTH as W, pitchKey, keyBoth } from "./pitchKey";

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

  it("come persona tiene solo ciò che ne ha la forma, non ombre stese né macchie", () => {
    const out = frame();
    const paint = (x0: number, y0: number, x1: number, y1: number, c: number[]) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out.set([...c, 255], (y * W + x) * 4);
    };
    paint(500, 300, 560, 312, [20, 30, 20]); // an ombra stesa, più larga che alta
    paint(700, 300, 702, 400, [20, 30, 20]); // una striscia sottile
    paint(800, 300, 804, 304, [20, 30, 20]); // un puntino
    const { foreground } = pitchKey(out)!;
    expect(at(foreground, 309, 272)).toBe(true);
    expect(at(foreground, 530, 306)).toBe(false);
    expect(at(foreground, 701, 350)).toBe(false);
    expect(at(foreground, 802, 302)).toBe(false);
  });

  it("con la calibrazione il campo è il perimetro vero, non il colore", () => {
    // Metres → frame: the whole pitch in the middle of the frame.
    const pitch = [0.5 / 105, 0, 0.25, 0, 0.5 / 68, 0.25, 0, 0, 1];
    const field = fieldFromPitch(pitch, W, H);
    expect(at(field, W / 2, H / 2)).toBe(true);
    expect(at(field, 5, 5)).toBe(false);
    expect(at(field, Math.round(W * 0.25) - 2, H / 2)).toBe(true); // the margin past the line
    expect(at(field, Math.round(W * 0.25) - 12, H / 2)).toBe(false);
    const key = pitchKey(frame(), W, H, pitch)!;
    expect(at(key.field, 5, 300)).toBe(false); // grass, but off the pitch
  });

  it("con la calibrazione sbagliata i cartelloni non diventano campo, i giocatori sì", () => {
    const rgba = frame();
    // A board with grass all around it, inside the outline.
    for (let y = 440; y < 480; y++) for (let x = 100; x < 450; x++) rgba.set([240, 240, 240, 255], (y * W + x) * 4);
    const pitch = [1 / 105, 0, 0, 0, (1 - 100 / H) / 68, 100 / H, 0, 0, 1];
    const key = pitchKey(rgba, W, H, pitch)!;
    expect(at(key.field, 275, 460)).toBe(false); // the board
    expect(at(key.field, 100, 30)).toBe(false); // the stands, reached from outside
    expect(at(key.field, 309, 272)).toBe(true); // the player
    expect(at(key.field, 500, 300)).toBe(true); // the grass
    expect(at(key.field, 500, 401)).toBe(true); // a line across the pitch
  });

  it("in riproduzione tiene solo il bordo del campo, senza chi ci sta sopra", () => {
    const alpha = (out: Uint8ClampedArray, x: number, y: number) => out[(y * W + x) * 4 + 3];
    const whole = keyPixels(frame(), null, [], false)!;
    const edge = keyPixels(frame(), null, [], true)!;
    expect(alpha(whole, 309, 272)).toBe(255);
    expect(alpha(edge, 309, 272)).toBe(0);
    expect(alpha(edge, 100, 30)).toBe(255);
  });

  it("dentro i riquadri della pre-analisi non dice nulla", () => {
    const key = pitchKey(frame())!;
    const out = new Uint8ClampedArray(W * H * 4);
    inFrontOf(key, out, [[300 / W, 250 / H, 318 / W, 295 / H]]);
    expect(out[(272 * W + 309) * 4 + 3]).toBe(0);
    const free = new Uint8ClampedArray(W * H * 4);
    inFrontOf(key, free, [[700 / W, 250 / H, 720 / W, 295 / H]]);
    expect(free[(272 * W + 309) * 4 + 3]).toBe(255);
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

describe("le due versioni del key", () => {
  it("il solo bordo è dentro quella completa, che in più ha chi sta sul campo", () => {
    const both = keyBoth(frame(), null, [])!;
    const alpha = (a: Uint8ClampedArray, x: number, y: number) => a[(y * W + x) * 4 + 3] === 255;
    for (let i = 0; i < W * H; i++) if (both.edge[i * 4 + 3] === 255) expect(both.full[i * 4 + 3]).toBe(255);
    expect(alpha(both.full, 309, 272)).toBe(true);     // the player
    expect(alpha(both.edge, 309, 272)).toBe(false);
    expect(alpha(both.edge, 450, 50)).toBe(true);      // outside the field, in both
    expect(alpha(both.full, 450, 50)).toBe(true);
    expect(alpha(both.edge, 450, 350)).toBe(false);
  });

  it("senza prato non c'è nessuna delle due", () => {
    const crowd = new Uint8ClampedArray(W * H * 4).map((_, i) => (i % 4 === 3 ? 255 : (Math.trunc(i / 4) * 37) % 80));
    expect(keyBoth(crowd, null, [])).toBeNull();
  });
});
