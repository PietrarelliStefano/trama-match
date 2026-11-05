import { describe, expect, it } from "vitest";
import type { TagEvent } from "../api/types";
import { autoOutcome } from "./derive";

// The quadratic version (sorting every moment for every row), kept here as the reference.
const EPS = 0.05;
const RANK: Record<string, number> = { rinvio: 0, costruzione_bassa: 1, sviluppo_medio: 2, gioco_diretto: 2, sviluppo_alto: 3 };
function reference(events: TagEvent[], ev: TagEvent): string | null {
  if (ev.moment !== "possesso" && ev.moment !== "transizione") return null;
  if (!ev.owner || ev.end <= ev.start) return null;
  const inside = (codes: string[]) =>
    events.some((e) => e.kind === "event" && e.owner === ev.owner && codes.includes(e.code) && e.at != null && e.at >= ev.start - EPS && e.at <= ev.end + EPS);
  if (inside(["tiro", "gol"])) return "tiro";
  if (inside(["ingresso_area"])) return "ingresso_area";
  const moments = events.filter((e) => e.kind === "moment" && e.end > e.start).sort((a, b) => a.start - b.start);
  const next = moments.find((m) => m.id !== ev.id && m.start >= ev.end - EPS && m.moment !== "gioco_fermo") ?? null;
  if (!next) return null;
  const lost = next.owner && next.owner !== ev.owner;
  if (ev.moment === "transizione") return lost ? "persa_subito" : next.moment === "palla_inattiva" ? "pi_conquistata" : next.moment === "possesso" ? "consolidato" : null;
  if (lost) return "palla_persa";
  if (next.moment === "palla_inattiva") return "pi_conquistata";
  if (next.moment === "possesso" && ev.attack_phase && next.attack_phase) {
    const a = RANK[ev.attack_phase];
    const b = RANK[next.attack_phase];
    if (a !== undefined && b !== undefined && b < a) return "ricomincia";
  }
  return null;
}

function randomTags(n: number, seed: number): TagEvent[] {
  let x = seed;
  const r = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(v: T[]) => v[Math.floor(r() * v.length)];
  const out: TagEvent[] = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    const event = r() < 0.3;
    const len = event ? 0 : Math.round(r() * 200) / 10;
    const start = Math.round((t + (r() < 0.2 ? -1 : 0)) * 10) / 10;
    if (!event) t += len;
    out.push({
      id: `e${i}`, video_id: "v", kind: event ? "event" : "moment",
      moment: event ? "" : pick(["possesso", "transizione", "palla_inattiva", "gioco_fermo"]),
      owner: pick(["home", "away", ""]) as TagEvent["owner"],
      attack_phase: pick(["", "costruzione_bassa", "sviluppo_medio", "sviluppo_alto", "rinvio"]), defense_phase: "",
      code: event ? pick(["tiro", "gol", "ingresso_area", "cross"]) : "",
      at: event ? Math.round(r() * t * 10) / 10 : null, start, end: event ? start : start + len,
      labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
    });
  }
  return out;
}

describe("esito calcolato dei momenti", () => {
  it("dà gli stessi esiti della versione che riordinava tutto per ogni riga", () => {
    for (const seed of [1, 2, 3, 4]) {
      const events = randomTags(600, seed);
      for (const ev of events) expect(autoOutcome(events, ev)).toBe(reference(events, ev));
    }
  });
});
