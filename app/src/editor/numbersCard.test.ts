import { describe, expect, it } from "vitest";
import type { ReportMatch } from "../api/types";
import { BANNER_SAFE_BOTTOM, drawCard } from "./graphics";
import { emptyDoc, addItems, newNumbersCard, normalizeDoc } from "./model";
import { normalizeNumbers, numbersCard, numbersLabel, type NumbersCard } from "./numbersCard";
import { buildRequest } from "./plan";
import { lookFrom } from "./theme";

const match = (date: string, gf: number, ga: number, over: Partial<ReportMatch> = {}): ReportMatch => ({
  date, opponent: `Avv ${date.slice(8)}`, venue: "casa", goals_for: gf, goals_against: ga, result: gf > ga ? "V" : gf === ga ? "N" : "P",
  box_for: { possesso: 55, tiri: 14, tiri_in_porta: 5, corner: 6, passaggi: 500, passaggi_riusciti: 425 },
  box_against: { possesso: 45, tiri: 9, tiri_in_porta: 3, corner: 4, passaggi: 400, passaggi_riusciti: 300 },
  ...over,
});

const matches = [
  match("2026-12-20", 2, 1), match("2026-12-13", 0, 0, { venue: "trasferta" }), match("2026-12-06", 1, 3),
  match("2026-11-29", 3, 0), match("2026-11-22", 1, 1), match("2026-11-15", 2, 2),
];
const made = (): NumbersCard => numbersCard(matches, { side: "home", team: "Lazio", competition: "Serie A" });

describe("«Numeri» card (R1)", () => {
  it("takes the report's figures: last five, oldest first, points and goals over all the matches", () => {
    const c = made();
    expect(c.label).toBe("Ultime 6 partite");
    expect(c.span).toBe("Serie A · fino al 20/12/2026");
    expect(c.form.map((f) => `${f.result} ${f.score}`)).toEqual(["N 1-1", "V 3-0", "P 1-3", "N 0-0", "V 2-1"]);
    expect(c.form[3].away).toBe(true);
    expect(c.kpis).toEqual([{ label: "Punti", value: "9" }, { label: "Gol fatti", value: "9" }, { label: "Gol subiti", value: "7" }]);
    const by = Object.fromEntries(c.rows.map((r) => [r.label, r]));
    expect(Object.keys(by)).toEqual(["Possesso", "Tiri", "Tiri in porta", "Corner", "Passaggi riusciti"]);
    expect(by["Possesso"]).toMatchObject({ team: "55%", opponents: "45%", share: 0.55 });
    expect(by["Tiri"]).toMatchObject({ team: "14,0", opponents: "9,0" });
    expect(by["Passaggi riusciti"]).toMatchObject({ team: "85%", opponents: "75%" });
    expect(c.source).toBe("Fonte: ESPN · medie a partita");
  });

  it("leaves out what ESPN does not give", () => {
    const c = numbersCard([match("2026-12-20", 1, 0, { box_for: {}, box_against: {} })], { side: "away", team: "Roma", competition: "" });
    expect(c.label).toBe("Ultima partita");
    expect(c.span).toBe("fino al 20/12/2026");
    expect(c.rows).toEqual([]);
    expect(numbersCard([], { side: "home", team: "Lazio", competition: "Serie A" }).kpis).toEqual([]);
  });

  it("is a card of its own in the montage, kept through a save", () => {
    const card = newNumbersCard(made());
    expect(card).toMatchObject({ kind: "card", duration: 6, label: numbersLabel(made()) });
    expect(card.label).toBe("Numeri · Lazio");
    const back = normalizeDoc(JSON.parse(JSON.stringify(addItems(emptyDoc(), [card]))));
    expect(back.items[0]).toMatchObject({ kind: "card", numbers: made() });
  });

  it("opens an older or partial card without breaking", () => {
    const c = normalizeNumbers({ team: 3, form: [{ result: "X", score: "1-0" }], rows: [{ label: "Tiri", share: 7 }] });
    expect(c).toMatchObject({ side: "home", team: "", label: "Numeri", form: [{ result: "", score: "1-0", opponent: "", away: false }], rows: [{ share: 1 }] });
  });

  it("makes one layer over the engine's card", async () => {
    const output = { width: 1920, height: 1080, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: true };
    const drawn: string[] = [];
    await buildRequest([newNumbersCard(made())], { name: "x", mode: "sequence", folder: "", output }, async (it, _t, layer) => {
      drawn.push(`${it.label}:${layer}`);
      return "png";
    });
    expect(drawn).toEqual(["Numeri · Lazio:over"]);
  });
});

/** A canvas that only records what is painted and written. */
function recorder() {
  const fills: { style: string; x: number; y: number; w: number; h: number }[] = [];
  const texts: { text: string; x: number; y: number; size: number; align: string }[] = [];
  const state: Record<string, unknown> = { font: "10px x", textAlign: "left" };
  const sizeOf = () => Number(/([\d.]+)px/.exec(String(state.font))?.[1] ?? 10);
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get: (_t, key) => {
      if (key === "measureText") return (text: string) => ({ width: text.length * sizeOf() * 0.5 });
      if (key === "fillRect") return (x: number, y: number, w: number, h: number) => void fills.push({ style: String(state.fillStyle), x, y, w, h });
      if (key === "fillText") return (text: string, x: number, y: number) => void texts.push({ text, x, y, size: sizeOf(), align: String(state.textAlign) });
      if (typeof key === "string" && key in state) return state[key];
      return () => undefined;
    },
    set: (_t, key, value) => {
      state[String(key)] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, fills, texts };
}

describe("«Numeri» card on screen", () => {
  const look = lookFrom("home", "#87d8f7", undefined, null);
  const sizes: [string, number, number][] = [["16:9", 1920, 1080], ["9:16", 1080, 1920], ["1:1", 1080, 1080]];
  for (const [shape, w, h] of sizes) {
    it(`covers the frame and keeps every word inside it: ${shape}`, () => {
      const { ctx, fills, texts } = recorder();
      drawCard(ctx, newNumbersCard(made()), w, h, false, look);
      expect(fills[0]).toEqual({ style: look.background, x: 0, y: 0, w, h });
      const words = texts.map((t) => t.text).join("");
      for (const expected of ["LAZIO", "3-0", "AVVERSARI", "9", "55%", "POSSESSO"]) expect(words).toContain(expected);
      for (const t of texts) {
        expect(t.y).toBeGreaterThan(0);
        expect(t.y).toBeLessThan(h);
        const width = t.text.length * t.size * 0.5;
        const left = t.align === "right" ? t.x - width : t.align === "center" ? t.x - width / 2 : t.x;
        expect(left).toBeGreaterThanOrEqual(-0.5);
        expect(left + width).toBeLessThanOrEqual(w + 0.5);
      }
      // On a vertical video the apps' buttons cover the bottom: only the source line goes below the rows.
      if (shape === "9:16") {
        for (const t of texts.filter((x) => !x.text.startsWith("Fonte"))) expect(t.y).toBeLessThan(h - BANNER_SAFE_BOTTOM * (w / 1080));
      }
    });
  }
});
