/**
 * Tags made from Metrica's events as the Sportscode import makes them (origin "import", status "proposed"), and what
 * really happened after each: the material of scripts/eval/patterns.ts and patterns_diag.ts (see patterns.ts for
 * what is tagged).
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { AnalysisData, AnalysisInfo, TagEvent } from "../../app/src/api/types";
import { prepareAnalysis } from "../../app/src/ai/ai";
import type { RankingSource } from "../../app/src/ai/patterns";
import { degrade, VIDEO_LIKE } from "./degrade";

// ---------------------------------------------------------------------------
// Events, in one shape for both dumps (kloppy's names from metrica_dump.py, Metrica's own from metrica_matches.py)

interface RawEvent { t: number; team: "home" | "away" | null; type: string; result?: string; set_piece?: string | null; sub?: string; x: number | null; y: number | null; end_x: number | null; end_y: number | null }
interface Ev { t: number; team: "home" | "away" | null; kind: "pass" | "carry" | "shot" | "recovery" | "out" | "skip"; complete: boolean; set: string | null; x: number | null; y: number | null; ex: number | null; ey: number | null }

function normalise(raw: RawEvent[], second: number): Ev[] {
  const out: Ev[] = [];
  let pending: { team: string | null; set: string } | null = null;
  for (const e of raw) {
    let kind: Ev["kind"] = "skip";
    let complete = false;
    let set: string | null = null;
    if (e.sub === undefined) {
      // kloppy: the set piece is a qualifier of the pass.
      kind = e.type === "PASS" ? "pass" : e.type === "CARRY" ? "carry" : e.type === "SHOT" ? "shot" : e.type === "RECOVERY" ? "recovery" : e.type === "BALL_OUT" ? "out" : "skip";
      complete = e.result === "COMPLETE";
      set = e.set_piece ?? null;
    } else {
      if (e.type === "SET PIECE") {
        pending = { team: e.team, set: e.sub.split("-")[0].replace(" ", "_").replace("CORNER_KICK", "CORNER_KICK") };
        continue;
      }
      kind = e.type === "PASS" || e.type === "BALL LOST" ? "pass" : e.type === "CARRY" ? "carry" : e.type === "SHOT" ? "shot" : e.type === "RECOVERY" ? "recovery" : e.type === "BALL OUT" ? "out" : "skip";
      complete = e.type === "PASS" || e.type === "CARRY";
      if (pending && kind !== "skip") {
        if (pending.team === e.team && (kind === "pass" || kind === "shot" || kind === "out")) set = pending.set;
        pending = null;
      }
    }
    // In the frame of the team doing it, attacking left → right (home attacks right in the 1st half; the 2nd half
    // is turned round like the analysis).
    const turn = e.t >= second;
    const f = (x: number | null, w: number) => (x === null ? null : turn ? w - x : x);
    let [x, y, ex, ey] = [f(e.x, 105), f(e.y, 68), f(e.end_x, 105), f(e.end_y, 68)];
    if (e.team === "away") [x, y, ex, ey] = [x === null ? null : 105 - x, y === null ? null : 68 - y, ex === null ? null : 105 - ex, ey === null ? null : 68 - ey];
    out.push({ t: e.t, team: e.team, kind, complete, set, x, y, ex, ey });
  }
  return out;
}

// ---------------------------------------------------------------------------
// One match: tags from the events, and what really happened

export interface Match {
  id: string;
  second: number;
  source: RankingSource;
  /** Real level of each build-up (0 nothing, 1 halfway, 2 final third, 3 box, 4 shot). */
  real: Map<string, number>;
  /** Set pieces: shot by the taking team within 8 s, and who the events say touched the ball after the kick. */
  setReal: Map<string, { shot: boolean; first: "att" | "def" | null; kind: string }>;
}

const inBox = (x: number | null, y: number | null) => x !== null && y !== null && x >= 105 - 16.5 && Math.abs(y - 34) <= 20.16;
const SET_CODE: Record<string, string> = { CORNER_KICK: "corner", FREE_KICK: "punizione", THROW_IN: "rimessa_laterale" };

export function loadMatch(folder: string, id: string, noisy: boolean): Match {
  const dump = JSON.parse(readFileSync(`${folder}/events.json`, "utf8")) as { second_half: number; team_map: AnalysisInfo["team_map"]; events: RawEvent[] };
  const clean = JSON.parse(gunzipSync(readFileSync(`${folder}/analysis.json.gz`)).toString()) as AnalysisData;
  const second = dump.second_half;
  // As a video pre-analysis: the same degradation as metrica_rules.ts (track ids broken too), one seed per match.
  const raw = noisy ? degrade(clean, 99 + (Number(id.replace(/\D/g, "")) || 0), { ...VIDEO_LIKE }) : clean;
  const data = prepareAnalysis(raw, second);
  const events = normalise(dump.events, second);

  // Possession chains: consecutive events of one team (challenges and fouls do not break them, the ball out does).
  interface Chain { team: "home" | "away"; events: Ev[] }
  const chains: Chain[] = [];
  let cur: Chain | null = null;
  for (const e of events) {
    if (e.kind === "skip") continue;
    if (e.kind === "out") {
      cur = null;
      continue;
    }
    if (!e.team) continue;
    if (!cur || cur.team !== e.team) {
      cur = { team: e.team, events: [] };
      chains.push(cur);
    }
    cur.events.push(e);
  }
  // A build-up is a settled possession: at least 2 events over 4 s (a regain cleared at once is not one), starting
  // in the own third, except kick-offs and throw-ins.
  const low = chains.filter((c) => c.events.length >= 2 && c.events[c.events.length - 1].t - c.events[0].t >= 4 && c.events[0].x !== null && c.events[0].x < 35 && c.events[0].set !== "KICK_OFF" && c.events[0].set !== "THROW_IN");
  const realLevel = (c: Chain) => {
    const t0 = c.events[0].t;
    const evs = c.events.filter((e) => e.t - t0 <= 25);
    if (evs.some((e) => e.kind === "shot")) return 4;
    if (evs.some((e) => inBox(e.x, e.y) || (e.complete && inBox(e.ex, e.ey)))) return 3;
    const far = Math.max(...evs.map((e) => Math.max(e.x ?? 0, e.complete ? e.ex ?? 0 : 0)));
    return far >= 70 ? 2 : far >= 52.5 ? 1 : 0;
  };
  const base = { video_id: id, code: "", at: null, labels: {}, players: [], note: "", origin: "import", status: "proposed", ai_score: null, ai_reason: "", defense_phase: "" } as const;
  const tags: TagEvent[] = [];
  const real = new Map<string, number>();
  low.forEach((c, i) => {
    const t0 = c.events[0].t;
    const t1 = c.events[c.events.length - 1].t;
    const tag: TagEvent = { ...base, id: `${id}-cb${String(i).padStart(3, "0")}`, kind: "moment", moment: "possesso", owner: c.team, attack_phase: "costruzione_bassa", start: Math.max(0, t0 - 0.5), end: Math.min(t0 + 25, t1 + 1.5) };
    tags.push(tag);
    real.set(tag.id, realLevel(c));
  });

  // Set pieces: every corner; free kicks from the attacking half; throw-ins from the final third.
  const setReal: Match["setReal"] = new Map();
  events.forEach((e, i) => {
    const code = e.set ? SET_CODE[e.set] : undefined;
    if (!code || !e.team || e.x === null) return;
    if ((code === "punizione" && e.x < 52.5) || (code === "rimessa_laterale" && e.x < 70)) return;
    const tag: TagEvent = { ...base, id: `${id}-${code.slice(0, 2)}${String(i).padStart(4, "0")}`, kind: "moment", moment: "palla_inattiva", owner: e.team, attack_phase: code, start: Math.max(0, e.t - 2), end: e.t + 12 };
    tags.push(tag);
    const after = events.slice(i + 1).filter((x) => x.t <= e.t + 8 && x.kind !== "skip");
    // The kick is a pass: complete = a team-mate got it; else the first thing the events record after it.
    const first: "att" | "def" | null = e.kind === "shot" ? null : e.complete ? "att" : after[0]?.team ? (after[0].team === e.team ? "att" : "def") : "def";
    setReal.set(tag.id, { shot: e.kind === "shot" || after.some((x) => x.kind === "shot" && x.team === e.team), first, kind: code });
  });
  return { id, second, source: { id, matchId: id, data, map: dump.team_map, team: "home", tags }, real, setReal };
}

