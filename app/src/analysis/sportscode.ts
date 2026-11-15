/**
 * Sportscode / Hudl XML timelines → MatchMind tags (pure logic, tested).
 *
 * The analyst's own tags from Sportscode arrive as proposals (origin "import"),
 * to be accepted in the Proposte queue. Sportscode clips overlap and keep their
 * exact start/end: they are never trimmed against each other here.
 *
 * Mapping a code = which code of the code window, and which team does it
 * (the actor: who builds up, who presses, who shoots). From the actor the
 * neutral fields follow: a defense-side moment is owned by the other team.
 */
import type {
  EventOps, LabelMap, MatchEvent, Player, SportscodeFile, SportscodeInstance, SportscodeLabel, SportscodeSettings,
  SportscodeTarget, SportscodeTeam, TagEvent,
} from "../api/types";
import { FLAGS, MOMENTO_INFO, type Code, type Codebook, type LabelGroup, type Team } from "./codebook";
import { cellToZone, groupName, LANES, other, THIRDS, valueName } from "./perspective";
import { MIN_MOMENT, newId } from "./tagging";

/** Marks the imported items (ai_reason), so a new import of the same file replaces them. */
export const SC_REASON = "Da Sportscode";

/** "Da Sportscode (partita.xml): " — the file name tells imports of different files apart. */
export const reasonPrefix = (file = "") => `${SC_REASON}${file ? ` (${file})` : ""}: `;

/** Accents, case and punctuation do not count: "Tiro – CASA" = "tiro casa". */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface TeamNames {
  home: string;
  away: string;
}

// Words that say which team a code is about, at the start or end of the code.
const TEAM_WORDS: Record<string, SportscodeTeam> = {
  casa: "home", home: "home", locali: "home", ospite: "away", ospiti: "away", away: "away", trasferta: "away",
  avv: "them", avversario: "them", avversari: "them", avversaria: "them", opp: "them", opponent: "them",
  noi: "us", nostro: "us", nostra: "us", nostri: "us",
};
// Momento prefixes: who is on the ball (FP/TP = us, FNP/TN = them).
const MOMENTO_OWNER: Record<string, "us" | "them" | null> = { fp: "us", tp: "us", fnp: "them", tn: "them", pi: null, gf: null };

/** Common Sportscode names for the default codes (normalised → code id). */
const ALIASES: Record<string, string> = {
  goal: "gol", rete: "gol", shot: "tiro", tiri: "tiro", conclusione: "tiro", "tiro in porta": "tiro",
  "calcio d angolo": "corner", angolo: "corner", "corner kick": "corner", "free kick": "punizione",
  "calcio di punizione": "punizione", rimessa: "rimessa_laterale", "throw in": "rimessa_laterale", penalty: "rigore",
  "calcio di rigore": "rigore", ammonizione: "cartellino", espulsione: "cartellino", giallo: "cartellino", rosso: "cartellino",
  offside: "fuorigioco", foul: "fallo", "kick off": "calcio_inizio", "calcio d inizio": "calcio_inizio",
  ripartenza: "contropiede", "counter attack": "contropiede", gegenpressing: "riaggressione", pressing: "pressing_alto",
  "build up": "costruzione_bassa", costruzione: "costruzione_bassa", "palla lunga": "gioco_diretto",
  "rimessa dal fondo": "rinvio", "goal kick": "rinvio", "pressione alta": "pressing_alto", "uscita dal basso": "costruzione_bassa",
  "possesso consolidato": "consolidamento", "transizione positiva": "contropiede", "rimessa in gioco": "rimessa_laterale",
};

const TEAM_GROUPS = new Set(["squadra", "team", "squadre", "club"]);
const PLAYER_GROUPS = new Set(["giocatore", "giocatori", "player", "players", "calciatore", "calciatori"]);
const NOTE_GROUPS = new Set(["nota", "note", "notes", "commento", "commenti"]);
const FLAG_GROUPS = new Set(["segnala", "flag", "flags"]);

/** Which team a team name / word means ("Frosinone", "Casa", "Avversario"…). */
function teamOfText(text: string, names: TeamNames): SportscodeTeam | null {
  const t = normalize(text);
  if (!t) return null;
  if (TEAM_WORDS[t]) return TEAM_WORDS[t];
  const home = normalize(names.home);
  const away = normalize(names.away);
  if (home && t === home) return "home";
  if (away && t === away) return "away";
  const inHome = !!home && (home.includes(t) || t.includes(home));
  const inAway = !!away && (away.includes(t) || t.includes(away));
  return inHome !== inAway ? (inHome ? "home" : "away") : null;
}

interface Stripped {
  /** The code without team words and momento prefix. */
  core: string;
  /** Team from team words or a team name in the code. */
  hint: SportscodeTeam | null;
  /** The hint came from a team name ("Tiro Frosinone"): it changes with the match, so the mapping is "auto". */
  byName: boolean;
  owner: "us" | "them" | null;
}

function strip(code: string, names: TeamNames): Stripped {
  let tokens = normalize(code).split(" ").filter(Boolean);
  let hint: SportscodeTeam | null = null;
  let byName = false;
  let owner: "us" | "them" | null = null;
  if (tokens.length > 1 && tokens[0] in MOMENTO_OWNER) {
    owner = MOMENTO_OWNER[tokens[0]];
    tokens = tokens.slice(1);
  }
  const teamTokens = (name: string) => normalize(name).split(" ").filter(Boolean);
  const nameTokens: [SportscodeTeam, string[]][] = [["home", teamTokens(names.home)], ["away", teamTokens(names.away)]];
  for (let guard = 0; guard < 4 && tokens.length > 1; guard++) {
    const first = tokens[0];
    const last = tokens[tokens.length - 1];
    if (TEAM_WORDS[last]) {
      hint = TEAM_WORDS[last];
      tokens = tokens.slice(0, -1);
      continue;
    }
    if (TEAM_WORDS[first]) {
      hint = TEAM_WORDS[first];
      tokens = tokens.slice(1);
      continue;
    }
    let found = false;
    for (const [side, nt] of nameTokens) {
      if (!nt.length || nt.length >= tokens.length) continue;
      if (nt.every((x, i) => tokens[tokens.length - nt.length + i] === x)) {
        tokens = tokens.slice(0, -nt.length);
      } else if (nt.every((x, i) => tokens[i] === x)) {
        tokens = tokens.slice(nt.length);
      } else continue;
      hint = side;
      byName = true;
      found = true;
      break;
    }
    if (!found) break;
  }
  return { core: tokens.join(" "), hint, byName, owner };
}

function bigrams(s: string): Map<string, number> {
  const t = s.replace(/ /g, "");
  const out = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) ?? 0) + 1);
  return out;
}

/** Similarity 0..1 of two normalised names: whole words contained count a lot, then shared letter pairs. */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = new Set(a.split(" "));
  const tb = new Set(b.split(" "));
  const contained = [...ta].every((x) => tb.has(x)) || [...tb].every((x) => ta.has(x));
  const ba = bigrams(a);
  const bb = bigrams(b);
  let common = 0;
  let total = 0;
  for (const [k, n] of ba) common += Math.min(n, bb.get(k) ?? 0);
  for (const n of ba.values()) total += n;
  for (const n of bb.values()) total += n;
  const dice = total ? (2 * common) / total : 0;
  return contained ? 0.8 + 0.15 * dice : dice;
}

const MIN_SIMILARITY = 0.72;

interface Candidate {
  code: Code;
  team: "us" | "them";
  text: string;
  /** From the code's id or a common alias: it says nothing about the team. */
  loose?: boolean;
}

function candidates(book: Codebook): Candidate[] {
  const out: Candidate[] = [];
  for (const code of [...book.moments, ...book.events]) {
    if (code.disabled) continue;
    out.push({ code, team: "us", text: normalize(code.name) });
    if (code.nameOpp && normalize(code.nameOpp) !== normalize(code.name)) out.push({ code, team: "them", text: normalize(code.nameOpp) });
    out.push({ code, team: "us", text: normalize(code.id.replace(/_/g, " ")), loose: true });
  }
  for (const [alias, id] of Object.entries(ALIASES)) {
    const code = book.byId.get(id);
    if (code && !code.disabled) out.push({ code, team: "us", text: alias, loose: true });
  }
  return out;
}

/** Actor team for a code read as `team` ("us"/"them"), given a momento prefix that says who is on the ball. */
function fromOwner(code: Code, owner: "us" | "them"): "us" | "them" {
  const defense = code.kind === "moment" && code.side === "defense";
  return defense ? (owner === "us" ? "them" : "us") : owner;
}

/** The proposed mapping of one Sportscode code, or null when nothing in the code window resembles it. */
export function proposeTarget(xmlCode: string, book: Codebook, names: TeamNames, hasTeamLabel = false): SportscodeTarget | null {
  const full = normalize(xmlCode);
  const s = strip(xmlCode, names);
  const list = candidates(book);
  const scored = list
    .map((c) => {
      const exact = c.text === full || c.text === s.core;
      return { c, exact, score: exact ? 1 : Math.max(similarity(full, c.text), similarity(s.core, c.text)) };
    })
    .sort((a, b) => b.score - a.score);
  let best = scored[0];
  // Close scores: the analysed team's own name wins (a bare "Corner" is our corner).
  if (best && !best.exact && best.c.team === "them") best = scored.find((x) => x.c.team === "us" && x.score >= best.score - 0.05) ?? best;
  if (!best || best.score < MIN_SIMILARITY) return null;
  const code = best.c.code;
  if ((code.kind === "moment" && code.moment === "gioco_fermo") || code.kind === "marker") return { code: code.id, team: "us" };
  let team: SportscodeTeam;
  if (s.hint) team = s.byName ? "auto" : s.hint;
  else if (s.owner) team = fromOwner(code, s.owner);
  else if ((best.exact && !best.c.loose) || best.c.team === "them" || !hasTeamLabel) team = best.c.team;
  else team = "auto";
  return { code: code.id, team };
}

export interface CodeRow {
  /** The code as written in the file. */
  xml: string;
  /** Key of the saved mapping. */
  key: string;
  count: number;
  color: string;
  target: SportscodeTarget | null;
  source: "saved" | "auto" | "none";
}

const isTeamLabel = (l: SportscodeLabel) => TEAM_GROUPS.has(normalize(l.group));

/** One row per distinct code of the file, with the saved mapping or a proposed one. */
export function codeRows(file: SportscodeFile, book: Codebook, saved: SportscodeSettings, names: TeamNames): CodeRow[] {
  const colors = new Map(file.rows.map((r) => [r.code, r.color]));
  const byCode = new Map<string, SportscodeInstance[]>();
  for (const inst of file.instances) {
    const list = byCode.get(inst.code);
    if (list) list.push(inst);
    else byCode.set(inst.code, [inst]);
  }
  return [...byCode].map(([xml, list]) => {
    const key = normalize(xml);
    const stored = saved.codes?.[key];
    const usable = stored && (stored.ignore || (stored.code && book.byId.has(stored.code)));
    const target = usable ? stored! : proposeTarget(xml, book, names, list.some((i) => i.labels.some(isTeamLabel)));
    return { xml, key, count: list.length, color: colors.get(xml) ?? "", target, source: usable ? "saved" : target ? "auto" : "none" };
  });
}

/** The settings to save after the analyst confirmed the mapping (other codes already saved are kept). */
export function savedMapping(saved: SportscodeSettings, rows: CodeRow[]): SportscodeSettings {
  const codes = { ...(saved.codes ?? {}) };
  for (const r of rows) {
    if (r.target?.ignore) codes[r.key] = { ignore: true };
    else if (r.target?.code) codes[r.key] = { code: r.target.code, team: r.target.team ?? "us" };
  }
  return { codes };
}

/** Text of a target as the code window reads it ("Tiro subito"), for the dialog. */
export function targetName(target: SportscodeTarget | null, book: Codebook, analysed: Team): string {
  if (!target?.code) return "";
  const code = book.byId.get(target.code);
  if (!code) return "";
  if (target.team === "us") return code.name;
  if (target.team === "them") return code.nameOpp;
  if (target.team === "home" || target.team === "away") return target.team === analysed ? code.name : code.nameOpp;
  return `${code.name} / ${code.nameOpp}`;
}

/** Team doing the code in one instance. */
export function actorOf(inst: SportscodeInstance, team: SportscodeTeam, analysed: Team, names: TeamNames): Team {
  const resolve = (t: SportscodeTeam | null): Team | null =>
    t === "us" ? analysed : t === "them" ? other(analysed) : t === "home" || t === "away" ? t : null;
  if (team !== "auto") return resolve(team) ?? analysed;
  const s = strip(inst.code, names);
  const fromCode = resolve(s.hint);
  if (fromCode) return fromCode;
  for (const l of inst.labels) {
    if (!isTeamLabel(l)) continue;
    const t = resolve(teamOfText(l.text, names));
    if (t) return t;
  }
  return analysed;
}

export interface ImportContext {
  videoId: string;
  /** Seconds added to the file's times (the video is not the one tagged in Sportscode). */
  offset: number;
  /** Video length (0 = unknown). */
  duration: number;
  analysed: Team;
  book: Codebook;
  players: Player[];
  names: TeamNames;
  /** Name of the XML file. */
  file?: string;
}

const round = (t: number) => Math.round(t * 1000) / 1000;

function findPlayer(text: string, players: Player[], prefer: Team): Player | null {
  const m = /^#?(\d{1,3})\b\s*[-.,:]?\s*(.*)$/.exec(text.trim());
  const name = normalize(m ? m[2] : text);
  const byName = (list: Player[]) => {
    if (!name) return list;
    return list.filter((p) => {
      const pn = normalize(p.name);
      return pn === name || pn.includes(name) || name.includes(pn) || pn.split(" ").some((w) => w.length > 2 && name.split(" ").includes(w));
    });
  };
  let list = m ? players.filter((p) => p.number === Number(m[1])) : byName(players);
  if (m && list.length > 1) list = byName(list);
  if (list.length > 1) list = list.filter((p) => p.team === prefer);
  return list.length === 1 ? list[0] : null;
}

function zoneOf(text: string, owner: Team | "", analysed: Team): string | null {
  const parts = text.split(/[·|/-]/).map(normalize);
  const third = THIRDS.findIndex((t) => parts.includes(normalize(t)));
  const lane = LANES.findIndex((l) => parts.includes(normalize(l)));
  if (third < 0 || lane < 0) return null;
  return cellToZone({ col: third + 1, row: lane + 1 }, owner, analysed);
}

function addLabel(labels: LabelMap, group: LabelGroup, value: string) {
  if (group.exclusive) {
    labels[group.id] = value;
    return;
  }
  const cur = labels[group.id];
  const list = Array.isArray(cur) ? cur : cur ? [cur] : [];
  if (!list.includes(value)) labels[group.id] = [...list, value];
}

/** Descriptor value for a label: the code's groups by name, values by how they read for this tag, then by either name. */
function matchLabel(label: SportscodeLabel, ev: TagEvent, code: Code, ctx: ImportContext): [LabelGroup, string] | null {
  const groups = code.groups.map((id) => ctx.book.groups.get(id)).filter((x): x is LabelGroup => !!x);
  const g = normalize(label.group);
  const t = normalize(label.text);
  const named = g ? groups.filter((gr) => normalize(groupName(gr, ev, ctx.analysed)) === g || normalize(gr.name) === g || (gr.nameOpp && normalize(gr.nameOpp) === g)) : groups;
  for (const exact of [true, false]) {
    for (const gr of named) {
      const v = gr.values.find((x) =>
        exact
          ? normalize(valueName(gr, x.id, ev, ctx.analysed)) === t
          : normalize(x.name) === t || (x.nameOpp && normalize(x.nameOpp) === t) || x.id === t.replace(/ /g, "_"),
      );
      if (v) return [gr, v.id];
    }
  }
  return null;
}

/** One instance as a tag (a proposal), or null when it cannot be one. */
export function instanceTag(inst: SportscodeInstance, target: SportscodeTarget, ctx: ImportContext): TagEvent | null {
  const code = target.code ? ctx.book.byId.get(target.code) : undefined;
  if (!code || target.ignore) return null;
  const max = ctx.duration > 0 ? ctx.duration : Infinity;
  let start = Math.max(0, inst.start + ctx.offset);
  let end = Math.min(max, inst.end + ctx.offset);
  const actor = actorOf(inst, target.team ?? "us", ctx.analysed, ctx.names);
  const ev: TagEvent = {
    id: newId(), video_id: ctx.videoId, kind: code.kind, moment: "", owner: "", attack_phase: "", defense_phase: "", code: "",
    at: null, start: 0, end: 0, labels: {}, players: [], note: "", origin: "import", status: "proposed",
    ai_score: null, ai_reason: `${reasonPrefix(ctx.file)}${inst.code}`.slice(0, 500), ai_original: null,
  };
  if (code.kind === "moment") {
    if (end - start < MIN_MOMENT) return null;
    if (code.moment === "gioco_fermo") ev.moment = "gioco_fermo";
    else if (code.side === "defense") Object.assign(ev, { moment: code.moment, owner: other(actor), defense_phase: code.id });
    else Object.assign(ev, { moment: code.moment, owner: actor, attack_phase: code.id });
  } else {
    if (end < start || start >= max) return null;
    if (end - start < MIN_MOMENT) {
      // An instant in Sportscode: the code's own clip around it.
      const t = start;
      start = Math.max(0, t - code.lead);
      end = Math.min(max, t + code.lag);
      ev.at = round(t);
    } else {
      const span = code.lead + code.lag;
      const len = end - start;
      ev.at = round(span <= 0 ? start : len >= span ? start + code.lead : start + (len * code.lead) / span);
    }
    ev.code = code.id;
    ev.owner = code.kind === "marker" ? "" : actor;
  }
  ev.start = round(start);
  ev.end = round(end);

  const notes: string[] = [];
  const extra: string[] = [];
  const flags: string[] = [];
  for (const label of inst.labels) {
    const g = normalize(label.group);
    if (TEAM_GROUPS.has(g) || g === "possesso") continue;
    if (NOTE_GROUPS.has(g)) {
      notes.push(label.text);
      continue;
    }
    if (FLAG_GROUPS.has(g)) {
      const flag = FLAGS.find((f) => normalize(f.name) === normalize(label.text) || f.id === normalize(label.text));
      if (flag) {
        if (!flags.includes(flag.id)) flags.push(flag.id);
        continue;
      }
    }
    if (PLAYER_GROUPS.has(g) || (!g && /^#?\d{1,3}(\b|$)/.test(label.text.trim()))) {
      const p = findPlayer(label.text, ctx.players, actor);
      if (p) {
        if (!ev.players.includes(p.id)) ev.players.push(p.id);
        continue;
      }
    }
    if (g === "zona") {
      const zone = zoneOf(label.text, ev.owner, ctx.analysed);
      if (zone) {
        ev.labels.zona = zone;
        continue;
      }
    }
    const hit = matchLabel(label, ev, code, ctx);
    if (hit) addLabel(ev.labels, hit[0], hit[1]);
    else extra.push(label.group ? `${label.group}: ${label.text}` : label.text);
  }
  if (flags.length) ev.labels.flag = flags;
  if (inst.note) notes.push(inst.note);
  ev.note = [...notes, ...extra].join("\n");
  return ev;
}

export interface ImportResult {
  tags: TagEvent[];
  /** Instances of codes still to map, ignored, or outside the video / too short. */
  unmapped: number;
  ignored: number;
  dropped: number;
}

export function instanceTags(file: SportscodeFile, rows: CodeRow[], ctx: ImportContext): ImportResult {
  const byCode = new Map(rows.map((r) => [r.xml, r.target]));
  const out: ImportResult = { tags: [], unmapped: 0, ignored: 0, dropped: 0 };
  for (const inst of file.instances) {
    const target = byCode.get(inst.code);
    if (!target || (!target.ignore && !target.code)) out.unmapped++;
    else if (target.ignore) out.ignored++;
    else {
      const tag = instanceTag(inst, target, ctx);
      if (tag) out.tags.push(tag);
      else out.dropped++;
    }
  }
  return out;
}

const fromSportscode = (e: TagEvent) => e.origin === "import" && (e.ai_reason ?? "").startsWith(SC_REASON);
const sameTag = (a: TagEvent, b: TagEvent) =>
  a.kind === b.kind && a.moment === b.moment && a.owner === b.owner && a.attack_phase === b.attack_phase &&
  a.defense_phase === b.defense_phase && a.code === b.code && Math.abs(a.start - b.start) < 0.05 && Math.abs(a.end - b.end) < 0.05;

/**
 * The ops of an import: the previous import of the same file still to review on the video goes,
 * and what was already accepted or rejected (from any Sportscode file) is not proposed again.
 */
export function importOps(events: TagEvent[], videoId: string, tags: TagEvent[], file = ""): EventOps & { kept: number; replaced: number } {
  const previous = events.filter((e) => e.video_id === videoId && fromSportscode(e));
  const decided = previous.filter((e) => e.status !== "proposed");
  const fresh = tags.filter((t) => !decided.some((d) => sameTag(d, t)));
  const prefix = reasonPrefix(file);
  const stale = previous.filter((e) => e.status === "proposed" && (e.ai_reason ?? "").startsWith(prefix)).map((e) => e.id);
  return { upsert: fresh, delete: stale, kept: tags.length - fresh.length, replaced: stale.length };
}

/**
 * Clips of an import that coincide (same code, same team, same cuts) with a tag already confirmed on the video and
 * that `importOps` would still propose: the tag did not come from Sportscode (tagged here, or other imported data),
 * so accepting the clip would leave two tags for one action. Importing a file exported from MatchMind does this.
 */
export function coincidentTags(events: TagEvent[], videoId: string, tags: TagEvent[]): TagEvent[] {
  const confirmed = events.filter((e) => e.video_id === videoId && e.status === "confirmed" && !fromSportscode(e));
  if (!confirmed.length) return [];
  return tags.filter((t) => confirmed.some((c) => sameTag(c, t)));
}

/** Kinds of ESPN events a shot or a goal of the file can be matched with. */
const SHOT_KINDS = new Set<MatchEvent["kind"]>(["tiro_porta", "tiro_fuori", "tiro_respinto", "gol"]);

export interface OffsetResult {
  offset: number;
  matched: number;
  total: number;
}

/**
 * The shift that puts the file's goals and shots on the ESPN ones of the video:
 * the offset within ±range seconds with the most of them within ±tolerance,
 * then the median difference of the matched pairs. Null with fewer than 2 matches.
 */
export function findOffset(
  marks: { t: number; kind: "gol" | "tiro" }[], espn: { t: number; kind: MatchEvent["kind"] }[], range = 600, tolerance = 3,
): OffsetResult | null {
  const fits = (m: { kind: "gol" | "tiro" }, e: { kind: MatchEvent["kind"] }) => (m.kind === "gol" ? e.kind === "gol" : SHOT_KINDS.has(e.kind));
  const shots = espn.filter((e) => SHOT_KINDS.has(e.kind));
  if (!marks.length || !shots.length) return null;
  const tried = new Set<number>();
  let best: { offset: number; matched: number } | null = null;
  const matchedAt = (d: number) => marks.filter((m) => shots.some((e) => fits(m, e) && Math.abs(e.t - (m.t + d)) <= tolerance)).length;
  for (const m of marks) {
    for (const e of shots) {
      if (!fits(m, e)) continue;
      const d = Math.round((e.t - m.t) * 2) / 2;
      if (Math.abs(d) > range || tried.has(d)) continue;
      tried.add(d);
      const n = matchedAt(d);
      if (!best || n > best.matched || (n === best.matched && Math.abs(d) < Math.abs(best.offset))) best = { offset: d, matched: n };
    }
  }
  if (!best || best.matched < 2) return null;
  const diffs: number[] = [];
  for (const m of marks) {
    let near: number | null = null;
    for (const e of shots) {
      if (!fits(m, e)) continue;
      const diff = e.t - m.t;
      if (Math.abs(diff - best.offset) <= tolerance && (near === null || Math.abs(diff - best.offset) < Math.abs(near - best.offset))) near = diff;
    }
    if (near !== null) diffs.push(near);
  }
  diffs.sort((a, b) => a - b);
  const mid = diffs.length >> 1;
  const median = diffs.length % 2 ? diffs[mid] : (diffs[mid - 1] + diffs[mid]) / 2;
  return { offset: Math.round(median * 10) / 10, matched: best.matched, total: marks.length };
}

/** The goals and shots of the file, by the mapping, at their instant (file time, before the offset). */
export function shotMarks(file: SportscodeFile, rows: CodeRow[], book: Codebook): { t: number; kind: "gol" | "tiro" }[] {
  const byCode = new Map(rows.map((r) => [r.xml, r.target]));
  const out: { t: number; kind: "gol" | "tiro" }[] = [];
  for (const inst of file.instances) {
    const id = byCode.get(inst.code)?.code;
    if (id !== "gol" && id !== "tiro") continue;
    const code = book.byId.get(id);
    if (!code || code.kind === "moment") continue;
    const len = inst.end - inst.start;
    const span = code.lead + code.lag;
    const t = len < MIN_MOMENT || span <= 0 ? inst.start : len >= span ? inst.start + code.lead : inst.start + (len * code.lead) / span;
    out.push({ t, kind: id });
  }
  return out;
}

/** Options for the code select: every code, read for us and for the opponent. */
export function codeOptions(book: Codebook): { group: string; codes: Code[] }[] {
  const active = (list: Code[]) => list.filter((c) => !c.disabled);
  const momento = (side: "attack" | "defense", moment: string) => book.moments.filter((c) => c.side === side && c.moment === moment);
  return [
    { group: `${MOMENTO_INFO.FP.label} / ${MOMENTO_INFO.FNP.label} · possesso`, codes: active([...momento("attack", "possesso"), ...momento("defense", "possesso")]) },
    { group: `${MOMENTO_INFO.TP.label} / ${MOMENTO_INFO.TN.label} · transizione`, codes: active([...momento("attack", "transizione"), ...momento("defense", "transizione")]) },
    { group: `${MOMENTO_INFO.PI.label} · palle inattive`, codes: active(book.moments.filter((c) => c.moment === "palla_inattiva")) },
    { group: "Eventi", codes: active([...book.events, ...book.moments.filter((c) => c.moment === "gioco_fermo")]) },
  ].filter((g) => g.codes.length);
}
