/**
 * Sportscode / Hudl XML timelines → Trama Match tags (pure logic, tested).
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
  EventOps, LabelMap, MatchEvent, Player, SportscodeFile, SportscodeInstance, SportscodeLabel, SportscodeLabelKind, SportscodeLabelTarget,
  SportscodeSettings, SportscodeTarget, SportscodeTeam, TagEvent,
} from "../api/types";
import { FLAGS, MOMENTO_INFO, parentPhase, type Code, type Codebook, type LabelGroup, type Team } from "./codebook";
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
  "possesso consolidato": "consolidamento", "transizione piu": "transizione_pos", "transizione meno": "transizione_neg", "rimessa in gioco": "rimessa_laterale",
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

/** "Transizione+" / "Transizione-": the sign is the name, it must survive `normalize`. */
const signs = (s: string) => s.replace(/\+/g, " piu ").replace(/-(?=\s|$)/g, " meno ");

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
  xmlCode = signs(xmlCode);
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
    const key = normalize(signs(xml));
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
  return { ...saved, codes };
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
      // "D'effremo" = "D'Effremo" = "Deffremo": apostrophes and spaces inside a surname do not count.
      const compact = (x: string) => x.replace(/ /g, "");
      return pn === name || pn.includes(name) || name.includes(pn) || compact(pn) === compact(name) ||
        pn.split(" ").some((w) => w.length > 2 && name.split(" ").includes(w));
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

/** The tag of one instance for a code done by `actor`, with the times of the file; null when it cannot be one. */
function baseTag(inst: SportscodeInstance, code: Code, actor: Team, ctx: ImportContext, reason = inst.code): TagEvent | null {
  const max = ctx.duration > 0 ? ctx.duration : Infinity;
  let start = Math.max(0, inst.start + ctx.offset);
  let end = Math.min(max, inst.end + ctx.offset);
  const ev: TagEvent = {
    id: newId(), video_id: ctx.videoId, kind: code.kind, moment: "", owner: "", attack_phase: "", defense_phase: "", code: "",
    at: null, start: 0, end: 0, labels: {}, players: [], note: "", origin: "import", status: "proposed",
    ai_score: null, ai_reason: `${reasonPrefix(ctx.file)}${reason}`.slice(0, 500), ai_original: null,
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
  return ev;
}

/** What the labels of an instance add to its tag, besides descriptors and players written on the tag itself. */
interface Extras {
  notes: string[];
  extra: string[];
  flags: string[];
}

/** One label read the code-level way: team, note, flag, player by number, zone, descriptor by name; else its text is kept. */
function readLabel(label: SportscodeLabel, ev: TagEvent, code: Code, actor: Team, ctx: ImportContext, out: Extras) {
  const g = normalize(label.group);
  if (TEAM_GROUPS.has(g) || g === "possesso") return;
  if (NOTE_GROUPS.has(g)) {
    out.notes.push(label.text);
    return;
  }
  if (FLAG_GROUPS.has(g)) {
    const flag = FLAGS.find((f) => normalize(f.name) === normalize(label.text) || f.id === normalize(label.text));
    if (flag) {
      if (!out.flags.includes(flag.id)) out.flags.push(flag.id);
      return;
    }
  }
  if (PLAYER_GROUPS.has(g) || (!g && NUMBERED.test(label.text.trim()))) {
    const p = findPlayer(label.text, ctx.players, actor);
    if (p) {
      if (!ev.players.includes(p.id)) ev.players.push(p.id);
      return;
    }
  }
  if (g === "zona") {
    const zone = zoneOf(label.text, ev.owner, ctx.analysed);
    if (zone) {
      ev.labels.zona = zone;
      return;
    }
  }
  const hit = matchLabel(label, ev, code, ctx);
  if (hit) addLabel(ev.labels, hit[0], hit[1]);
  else out.extra.push(label.group ? `${label.group}: ${label.text}` : label.text);
}

/** A shirt number at the start of a label: "10 Rossi", "#7". */
const NUMBERED = /^#?\d{1,3}(\b|$)/;

/** One instance as a tag (a proposal), or null when it cannot be one. */
export function instanceTag(inst: SportscodeInstance, target: SportscodeTarget, ctx: ImportContext): TagEvent | null {
  const code = target.code ? ctx.book.byId.get(target.code) : undefined;
  if (!code || target.ignore) return null;
  const actor = actorOf(inst, target.team ?? "us", ctx.analysed, ctx.names);
  const ev = baseTag(inst, code, actor, ctx);
  if (!ev) return null;
  const out: Extras = { notes: [], extra: [], flags: [] };
  for (const label of inst.labels) readLabel(label, ev, code, actor, ctx, out);
  if (out.flags.length) ev.labels.flag = out.flags;
  if (inst.note) out.notes.push(inst.note);
  ev.note = [...out.notes, ...out.extra].join("\n");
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
/** Same moment: the sub-phase the analyst chose or changed in the clip still makes it the same clip of the file. */
const samePhase = (a: string, b: string) => parentPhase(a) === parentPhase(b);
const sameTag = (a: TagEvent, b: TagEvent) =>
  a.kind === b.kind && a.moment === b.moment && a.owner === b.owner && samePhase(a.attack_phase, b.attack_phase) &&
  samePhase(a.defense_phase, b.defense_phase) && a.code === b.code && Math.abs(a.start - b.start) < 0.05 && Math.abs(a.end - b.end) < 0.05;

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
 * so accepting the clip would leave two tags for one action. Importing a file exported from Trama Match does this.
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

// ---------------------------------------------------------------------------------------------------------------------
// Label-level files: the rows are only "Possesso" / "NonPossesso" (who has the ball) and the real phase, the players
// and the outcome are labels without a group ("Costruzione alta", "Azzi", "GolFatto"). The mapping is then by label.
// ---------------------------------------------------------------------------------------------------------------------

/** Key of a label: "RimessaLaterale" = "Rimessa laterale", "Transizione+" ≠ "Transizione-". */
export function labelKey(s: string): string {
  return normalize(
    signs(s.replace(/([\p{Ll}])([\p{Lu}])/gu, "$1 $2")),
  );
}

/** Rows that only say who has the ball (analysed team's view). */
const BALL_WORDS: Record<string, "us" | "them"> = {
  possesso: "us", "in possesso": "us", "fase di possesso": "us", "fase possesso": "us", fp: "us", attacco: "us", "fase offensiva": "us",
  offensiva: "us", off: "us", offense: "us", "con palla": "us", "palla noi": "us",
  "non possesso": "them", "fase di non possesso": "them", "fase non possesso": "them", fnp: "them", difesa: "them", "fase difensiva": "them",
  difensiva: "them", def: "them", defense: "them", "senza palla": "them", "palla loro": "them",
};

const isUngrouped = (l: SportscodeLabel) => !normalize(l.group) && !NUMBERED.test(l.text.trim());

/**
 * "labels" when the phases are written as labels: the rows are few and only say who has the ball (or their meaning
 * was already saved), and most clips carry labels without a group. Otherwise "codes": one row = one code.
 */
export function fileShape(file: SportscodeFile, saved: SportscodeSettings = {}): "codes" | "labels" {
  const codes = [...new Set(file.instances.map((i) => i.code))];
  if (!codes.length || codes.length > 4) return "codes";
  const known = codes.every((c) => saved.sides?.[labelKey(c)] || BALL_WORDS[labelKey(c)]);
  if (!known) return "codes";
  const labelled = file.instances.filter((i) => i.labels.some(isUngrouped)).length;
  return labelled >= file.instances.length * 0.6 ? "labels" : "codes";
}

export interface SideRow {
  xml: string;
  key: string;
  count: number;
  color: string;
  ball: "us" | "them";
  /** Moment for the clips without a phase label; "" = not imported. */
  fallback: string;
  source: "saved" | "auto";
}

const FALLBACK: Record<"us" | "them", string> = { us: "fase_possesso", them: "fase_non_possesso" };

/** One row per code of a label-level file: who has the ball. */
export function sideRows(file: SportscodeFile, book: Codebook, saved: SportscodeSettings): SideRow[] {
  const colors = new Map(file.rows.map((r) => [r.code, r.color]));
  const counts = new Map<string, number>();
  for (const inst of file.instances) counts.set(inst.code, (counts.get(inst.code) ?? 0) + 1);
  return [...counts].map(([xml, count]) => {
    const key = labelKey(xml);
    const stored = saved.sides?.[key];
    const usable = stored && (stored.ball === "us" || stored.ball === "them");
    const ball = usable ? stored!.ball : BALL_WORDS[key] ?? "us";
    const wanted = usable ? stored!.fallback ?? "" : FALLBACK[ball];
    const fallback = wanted && book.byId.get(wanted)?.kind === "moment" ? wanted : "";
    return { xml, key, count, color: colors.get(xml) ?? "", ball, fallback, source: usable ? "saved" : "auto" };
  });
}

/** The analyst's words for the phases → moment of the code window; `sure` false = a guess to confirm. */
const PHASE_WORDS: Record<string, { code: string; sure?: boolean }> = {
  // The four moments; every other word is a sub-phase of one of them (a detail of the clip).
  possesso: { code: "fase_possesso", sure: true },
  "fase di possesso": { code: "fase_possesso", sure: true },
  "non possesso": { code: "fase_non_possesso", sure: true },
  nonpossesso: { code: "fase_non_possesso", sure: true },
  "fase di non possesso": { code: "fase_non_possesso", sure: true },
  costruzione: { code: "costruzione_bassa", sure: true },
  // The analyst's "alta" is a build-up further up the pitch.
  "costruzione alta": { code: "sviluppo_medio", sure: true },
  "costruzione dal basso": { code: "costruzione_bassa", sure: true },
  // A development without medio / alto. An earlier saved choice (sviluppo_medio, the first default) stays saved:
  // saved mappings always win over these words.
  sviluppo: { code: "sviluppo", sure: true },
  rifinitura: { code: "sviluppo_alto" },
  "attacco porta": { code: "sviluppo_alto" },
  "attacco alla porta": { code: "sviluppo_alto" },
  finalizzazione: { code: "sviluppo_alto" },
  "transizione piu": { code: "transizione_pos", sure: true },
  "transizione positiva": { code: "transizione_pos", sure: true },
  "transizione offensiva": { code: "transizione_pos", sure: true },
  "transizione meno": { code: "transizione_neg", sure: true },
  "transizione negativa": { code: "transizione_neg", sure: true },
  "transizione difensiva": { code: "transizione_neg", sure: true },
  "prima pressione": { code: "pressione_rinvio", sure: true },
  pressione: { code: "pressing_alto", sure: true },
  pressing: { code: "pressing_alto" },
  "blocco alto": { code: "pressing_alto" },
  "blocco medio": { code: "blocco_medio", sure: true },
  "blocco basso": { code: "blocco_basso", sure: true },
  "difesa reparto": { code: "blocco_medio", sure: true },
  "difesa di reparto": { code: "blocco_medio", sure: true },
  "difesa area": { code: "blocco_basso" },
  "rimessa laterale": { code: "rimessa_laterale", sure: true },
  rimessa: { code: "rimessa_laterale", sure: true },
  "calcio d angolo": { code: "corner", sure: true },
  "calcio di punizione": { code: "punizione", sure: true },
  "rimessa dal fondo": { code: "rinvio", sure: true },
  "palla lunga": { code: "gioco_diretto" },
};

/** Outcome markers of the analyst → what happened and to whom (for "persa": who loses the ball). */
const OUTCOME_WORDS: Record<string, { outcome: Outcome; team: "us" | "them" }> = {
  gol: { outcome: "gol", team: "us" }, "gol fatto": { outcome: "gol", team: "us" }, "gol nostro": { outcome: "gol", team: "us" },
  "gol subito": { outcome: "gol", team: "them" }, "gol avversario": { outcome: "gol", team: "them" },
  tiro: { outcome: "tiro", team: "us" }, "tiro subito": { outcome: "tiro", team: "them" },
  occasione: { outcome: "tiro", team: "us" }, occ: { outcome: "tiro", team: "us" },
  "palla persa": { outcome: "persa", team: "us" }, "recupero immediato": { outcome: "persa", team: "them" },
  "recupero palla": { outcome: "persa", team: "them" }, "palla recuperata": { outcome: "persa", team: "them" },
};
const CHANCE_WORDS = new Set(["occ", "occasione", "occasioni", "chance"]);

/** Markers that are neither a phase nor an outcome of the code window: kept as a note. */
const NOTE_WORDS = new Set(["seconde palle", "seconda palla", "preventive", "preventive dif", "marcature preventive", "preventiva"]);

/** Football words: a capitalised label with one of these is not a surname. */
const FOOTBALL_WORDS = new Set(
  ("pressione pressing blocco difesa attacco transizione costruzione sviluppo palla palle seconde seconda preventive preventiva marcatura " +
    "marcature uscita linea cross tiro gol occasione recupero rifinitura fallo corner punizione rimessa rigore possesso fase alta alto bassa " +
    "occ basso medio media porta reparto laterale fuorigioco contropiede ripartenza duello cambio gioco area angolo portiere rinvio lancio").split(" "),
);

export type Outcome = "gol" | "tiro" | "area" | "persa";

export const OUTCOMES: { id: Outcome; us: string; them: string }[] = [
  { id: "gol", us: "Gol fatto", them: "Gol subito" },
  { id: "tiro", us: "Tiro / occasione nostra", them: "Tiro / occasione avversaria" },
  { id: "area", us: "Ingresso in area nostro", them: "Ingresso in area subito" },
  { id: "persa", us: "Palla persa da noi", them: "Palla recuperata da noi" },
];

export const LABEL_KINDS: { id: SportscodeLabelKind; name: string; plural: string }[] = [
  { id: "phase", name: "Fase", plural: "Fasi" },
  { id: "outcome", name: "Esito", plural: "Esiti" },
  { id: "note", name: "Nota", plural: "Note" },
  { id: "player", name: "Giocatore", plural: "Giocatori" },
  { id: "ignore", name: "Ignora", plural: "Ignorate" },
];

/** A surname as analysts write it: "Azzi", "Di Lauro", "D'effremo". Not "GolFatto", "Preventive DIF", "Blocco Medio". */
export function looksLikeName(text: string): boolean {
  const words = text.trim().split(/\s+/);
  if (!words.length || words.length > 3) return false;
  if (!words.every((w) => /^\p{Lu}(['’]\p{L})?[\p{Ll}]+(['’-]\p{L}[\p{Ll}]*)?$/u.test(w) || /^(de|di|da|del|della|van|von|el|la|le)$/i.test(w))) return false;
  if (!/^\p{Lu}/u.test(words[words.length - 1])) return false;
  return !normalize(text).split(" ").some((w) => FOOTBALL_WORDS.has(w));
}

export interface LabelRow {
  /** The label as written in the file (first spelling met). */
  text: string;
  key: string;
  count: number;
  /** Clips per code of the file ("Possesso": 12). */
  byCode: Record<string, number>;
  /** The phase labels it is most often with (for players and markers), most frequent first. */
  with: string[];
  target: SportscodeLabelTarget;
  /** saved = confirmed before; auto = recognised; guess = a proposal to confirm; none = nothing recognised (note); chosen = set in the dialog. */
  source: "saved" | "auto" | "guess" | "none" | "chosen";
  /** kind "player": the roster player it means, when there is one. */
  playerId?: string;
}

function validTarget(t: SportscodeLabelTarget | undefined, book: Codebook): t is SportscodeLabelTarget {
  if (!t) return false;
  if (t.kind === "phase") return !!t.code && book.byId.get(t.code)?.kind === "moment";
  if (t.kind === "outcome") return OUTCOMES.some((o) => o.id === t.outcome) && (t.team === "us" || t.team === "them");
  return t.kind === "player" || t.kind === "note" || t.kind === "ignore";
}

/** What an ungrouped label is, without the saved mapping and without looking at the other labels. */
function classify(text: string, book: Codebook, names: TeamNames, analysed: Team): { target: SportscodeLabelTarget; source: LabelRow["source"] } | null {
  const key = labelKey(text);
  const known = OUTCOME_WORDS[key];
  if (known) return { target: { kind: "outcome", ...known }, source: "auto" };
  const words = key.split(" ");
  if (words.length > 1 && CHANCE_WORDS.has(words[0])) {
    // "Occ Parma" / "Occ Avversario": whose chance, by the team name or word after it.
    const who = teamOfText(words.slice(1).join(" "), names);
    const team = who === "us" || who === "them" ? who : who === "home" || who === "away" ? (who === analysed ? "us" : "them") : null;
    if (team) return { target: { kind: "outcome", outcome: "tiro", team }, source: "guess" };
  }
  if (NOTE_WORDS.has(key)) return { target: { kind: "note" }, source: "auto" };
  const phase = PHASE_WORDS[key];
  if (phase && book.byId.get(phase.code)?.kind === "moment" && !book.byId.get(phase.code)!.disabled) {
    return { target: { kind: "phase", code: phase.code }, source: phase.sure ? "auto" : "guess" };
  }
  const split = text.replace(/([\p{Ll}])([\p{Lu}])/gu, "$1 $2");
  const hit = proposeTarget(split, book, names);
  const code = hit?.code ? book.byId.get(hit.code) : undefined;
  if (code?.kind === "moment" && code.moment !== "gioco_fermo") {
    const exact = [code.name, code.nameOpp, code.id.replace(/_/g, " ")].some((n) => normalize(n) === normalize(split));
    return { target: { kind: "phase", code: code.id }, source: exact ? "auto" : "guess" };
  }
  if (code?.kind === "event") {
    const outcome: Outcome | null = code.id === "gol" ? "gol" : code.id === "tiro" || code.id === "occasione" ? "tiro" : code.id === "ingresso_area" ? "area" : null;
    if (outcome) return { target: { kind: "outcome", outcome, team: hit!.team === "them" ? "them" : "us" }, source: "guess" };
  }
  return null;
}

/**
 * One row per distinct ungrouped label: the saved mapping, else what it looks like. A surname of the roster is a
 * player; so is, without a roster, a capitalised label that is no football word and hardly ever stands alone on a clip
 * (a clip has its phase; a phase the analyst invented often stands alone).
 */
export function labelRows(
  file: SportscodeFile, book: Codebook, saved: SportscodeSettings, names: TeamNames, players: Player[], analysed: Team,
): LabelRow[] {
  const rows = new Map<string, LabelRow & { alone: number; mates: Map<string, number> }>();
  for (const inst of file.instances) {
    const own = inst.labels.filter(isUngrouped);
    const keys = new Set<string>();
    for (const l of own) {
      const key = labelKey(l.text);
      if (!key || keys.has(key)) continue;
      keys.add(key);
      let row = rows.get(key);
      if (!row) rows.set(key, (row = { text: l.text, key, count: 0, byCode: {}, with: [], target: { kind: "note" }, source: "none", alone: 0, mates: new Map() }));
      row.count++;
      row.byCode[inst.code] = (row.byCode[inst.code] ?? 0) + 1;
      if (own.length === 1) row.alone++;
      for (const m of own) if (labelKey(m.text) !== key) row.mates.set(labelKey(m.text), (row.mates.get(labelKey(m.text)) ?? 0) + 1);
    }
  }
  for (const row of rows.values()) {
    const stored = saved.labels?.[row.key];
    const player = findPlayer(row.text, players, analysed);
    if (validTarget(stored, book)) Object.assign(row, { target: { ...stored }, source: "saved" });
    else if (player) Object.assign(row, { target: { kind: "player" }, source: "auto" });
    else {
      const found = classify(row.text, book, names, analysed);
      if (found) Object.assign(row, found);
      else if (row.alone <= row.count * 0.2 && looksLikeName(row.text)) Object.assign(row, { target: { kind: "player" }, source: "guess" });
    }
    if (row.target.kind === "player" && player) row.playerId = player.id;
  }
  const out: LabelRow[] = [];
  for (const { alone: _alone, mates, ...row } of rows.values()) {
    row.with = [...mates]
      .filter(([k]) => rows.get(k)?.target.kind === "phase")
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k]) => rows.get(k)!.text);
    out.push(row);
  }
  return out;
}

/** How a phase reads on a clip of a row where `ball` has the ball ("Costruzione bassa", "Contro blocco medio"). */
export function phaseName(code: Code | undefined, ball: "us" | "them"): string {
  if (!code) return "";
  const defense = code.kind === "moment" && code.side === "defense";
  return (defense ? ball === "them" : ball === "us") ? code.name : code.nameOpp;
}

/** A phase belongs to a row when it describes the analysed team there: attack with the ball, defense without; set pieces always. */
function fitsSide(code: Code, ball: "us" | "them"): boolean {
  if (code.kind !== "moment" || code.moment === "palla_inattiva" || code.moment === "gioco_fermo") return true;
  return code.side === (ball === "us" ? "attack" : "defense");
}

export interface LabelOptions {
  /** primary: one tag for the first phase label of the clip's side, the others in the note; each: one tag per phase label. */
  multi: "primary" | "each";
}

export const labelOptions = (saved: SportscodeSettings): LabelOptions => ({ multi: saved.options?.multi === "each" ? "each" : "primary" });

/** The phase labels of an instance, without repeats, and the one its tag is made of. */
export function phasesOf(inst: SportscodeInstance, rows: Map<string, LabelRow>, ball: "us" | "them", book: Codebook): { primary: LabelRow | null; all: LabelRow[] } {
  const all: LabelRow[] = [];
  for (const l of inst.labels) {
    if (!isUngrouped(l)) continue;
    const row = rows.get(labelKey(l.text));
    if (row?.target.kind === "phase" && row.target.code && book.byId.has(row.target.code) && !all.includes(row)) all.push(row);
  }
  const primary = all.find((r) => fitsSide(book.byId.get(r.target.code!)!, ball)) ?? all[0] ?? null;
  return { primary, all };
}

/** Writes an outcome marker on a tag as the outcome descriptor of its code; false when the tag cannot say it. */
function applyOutcome(ev: TagEvent, code: Code, outcome: Outcome, team: Team, ctx: ImportContext): boolean {
  if (ev.kind !== "moment" || !ev.owner || ev.owner !== team) return false;
  const group = code.groups.map((id) => ctx.book.groups.get(id)).find((g) => g && g.id.startsWith("esito"));
  if (!group) return false;
  const ids: Record<Outcome, string[]> = { gol: ["gol"], tiro: ["tiro"], area: ["ingresso_area"], persa: ["persa_subito", "palla_persa"] };
  const value = ids[outcome].find((id) => group.values.some((v) => v.id === id));
  // A goal is the outcome of the clip even where the group has no "Gol" value (possession and transitions): the
  // importance ranking reads the outcome label of the clip, whatever the group.
  const id = value ?? (outcome === "gol" ? "gol" : null);
  if (!id) return false;
  const rank = ["gol", "tiro", "ingresso_area"];
  const current = String(ev.labels[group.id] ?? "");
  if (current && rank.includes(current) && (!rank.includes(id) || rank.indexOf(current) <= rank.indexOf(id))) return true;
  ev.labels[group.id] = id;
  return true;
}

export interface LabelImportResult extends ImportResult {
  /** Clips without a phase label: imported with the row's generic moment, or left out. */
  noPhaseTagged: number;
  noPhaseSkipped: number;
  /** Clips with more than one phase label. */
  multi: number;
  /** Tags per moment as it reads ("Costruzione bassa": 16), in the order of the code window. */
  byCode: { name: string; count: number }[];
  /** Player labels found in the roster / not found (their names stay in the note), as written in the file. */
  playersFound: string[];
  playersMissing: string[];
  /** Tags with a note, outcome markers written as descriptors, and outcome markers left in the note. */
  notes: number;
  outcomes: number;
  outcomesInNote: number;
}

/** The tags of a label-level file. */
export function labelTags(file: SportscodeFile, sides: SideRow[], labels: LabelRow[], options: LabelOptions, ctx: ImportContext): LabelImportResult {
  const sideOf = new Map(sides.map((s) => [s.xml, s]));
  const rowOf = new Map(labels.map((r) => [r.key, r]));
  const out: LabelImportResult = {
    tags: [], unmapped: 0, ignored: 0, dropped: 0, noPhaseTagged: 0, noPhaseSkipped: 0, multi: 0, byCode: [], playersFound: [], playersMissing: [],
    notes: 0, outcomes: 0, outcomesInNote: 0,
  };
  const counts = new Map<string, number>();
  const found = new Set<string>();
  const missing = new Set<string>();
  for (const inst of file.instances) {
    const side = sideOf.get(inst.code);
    if (!side) {
      out.unmapped++;
      continue;
    }
    const ball: Team = side.ball === "us" ? ctx.analysed : other(ctx.analysed);
    const { primary, all } = phasesOf(inst, rowOf, side.ball, ctx.book);
    const own = inst.labels.filter(isUngrouped);
    if (!primary) {
      // A phase label still to map is not "no phase": the clip waits for the analyst's choice.
      const pending = own.some((l) => {
        const t = rowOf.get(labelKey(l.text))?.target;
        return t?.kind === "phase" && !(t.code && ctx.book.byId.has(t.code));
      });
      if (pending) {
        out.unmapped++;
        continue;
      }
      if (!side.fallback || !ctx.book.byId.has(side.fallback)) {
        out.noPhaseSkipped++;
        continue;
      }
    }
    if (all.length > 1) out.multi++;
    const phases: (LabelRow | null)[] = !primary ? [null] : options.multi === "each" ? all : [primary];
    let made = 0;
    for (const phase of phases) {
      const code = ctx.book.byId.get(phase ? phase.target.code! : side.fallback)!;
      // The row says who has the ball: a defense moment is done by the other team.
      const actor = code.kind === "moment" && code.side === "defense" ? other(ball) : ball;
      const ev = baseTag(inst, code, actor, ctx, phase ? `${inst.code} › ${phase.text}` : inst.code);
      if (!ev) continue;
      const extras: Extras = { notes: [], extra: [], flags: [] };
      const also: string[] = [];
      const names: string[] = [];
      const seen = new Set<string>();
      for (const label of inst.labels) {
        if (!isUngrouped(label)) {
          readLabel(label, ev, code, actor, ctx, extras);
          continue;
        }
        const key = labelKey(label.text);
        if (seen.has(key)) continue;
        seen.add(key);
        const row = rowOf.get(key);
        const t = row?.target ?? { kind: "note" as const };
        if (t.kind === "ignore") continue;
        if (t.kind === "phase") {
          if (row !== phase && options.multi === "primary") also.push(label.text);
        } else if (t.kind === "player") {
          const p = findPlayer(label.text, ctx.players, ctx.analysed);
          if (p) {
            if (!ev.players.includes(p.id)) ev.players.push(p.id);
            found.add(row?.text ?? label.text);
          } else {
            names.push(label.text);
            missing.add(row?.text ?? label.text);
          }
        } else if (t.kind === "outcome") {
          const team = t.team === "them" ? other(ctx.analysed) : ctx.analysed;
          const done = applyOutcome(ev, code, t.outcome as Outcome, team, ctx);
          const group = code.groups.map((id) => ctx.book.groups.get(id)).find((g) => g && g.id.startsWith("esito"));
          const value = done && group ? String(ev.labels[group.id] ?? "") : "";
          const compact = (x: string) => labelKey(x).replace(/ /g, "");
          if (done) out.outcomes++;
          else out.outcomesInNote++;
          // The analyst's word stays in the note unless the descriptor says the same ("Recupero immediato", "Gol fatto").
          const plain = OUTCOMES.find((o) => o.id === t.outcome)?.[t.team === "them" ? "them" : "us"] ?? "";
          const said = value && group ? [valueName(group, value, ev, ctx.analysed), plain].some((x) => compact(x) === compact(label.text)) : false;
          if (!said) extras.extra.push(label.text);
        } else {
          // Labels with the name of a descriptor of this code are still descriptors ("Recupero immediato").
          const compact = (x: string) => labelKey(x).replace(/ /g, "");
          const groups = code.groups.map((id) => ctx.book.groups.get(id)).filter((g): g is LabelGroup => !!g);
          const hit = groups.flatMap((g) => g.values.map((v) => [g, v] as const)).find(([g, v]) => compact(valueName(g, v.id, ev, ctx.analysed)) === compact(label.text));
          if (hit) addLabel(ev.labels, hit[0], hit[1].id);
          else extras.extra.push(label.text);
        }
      }
      if (extras.flags.length) ev.labels.flag = extras.flags;
      if (!phase) extras.extra.unshift("Senza fase in Sportscode");
      ev.note = [
        ...(inst.note ? [inst.note] : []), ...extras.notes, ...(also.length ? [`anche: ${also.join(", ")}`] : []), ...extras.extra,
        ...(names.length ? [`Giocatori: ${names.join(", ")}`] : []),
      ].join("\n");
      if (ev.note) out.notes++;
      out.tags.push(ev);
      made++;
      const name = phaseName(code, side.ball);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    if (!made) out.dropped++;
    else if (!primary) out.noPhaseTagged++;
  }
  const order = [...ctx.book.moments, ...ctx.book.events].flatMap((c) => [c.name, c.nameOpp]);
  out.byCode = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  out.playersFound = [...found];
  out.playersMissing = [...missing].filter((n) => !found.has(n));
  return out;
}

/** The roster entries for the player labels that are not in the roster: surname only, of the analysed team. */
export function playersToAdd(labels: LabelRow[], players: Player[], analysed: Team): Player[] {
  const position = players.filter((p) => p.team === analysed).length;
  return labels
    .filter((r) => r.target.kind === "player" && !findPlayer(r.text, players, analysed))
    .map((r, i) => ({ id: newId(), team: analysed, number: null, name: r.text.trim(), role: "", starter: false, position: position + i }));
}

/** Phase labels that land on the same moment: in the importance ranking they are one list. */
export function mergedPhases(labels: LabelRow[]): { code: string; labels: string[] }[] {
  const by = new Map<string, string[]>();
  for (const r of labels) if (r.target.kind === "phase" && r.target.code) by.set(r.target.code, [...(by.get(r.target.code) ?? []), r.text]);
  return [...by].filter(([, list]) => list.length > 1).map(([code, list]) => ({ code, labels: list }));
}

/** The settings to save after the analyst confirmed a label-level mapping (what was saved for other labels stays). */
export function savedLabelMapping(saved: SportscodeSettings, sides: SideRow[], labels: LabelRow[], options: LabelOptions): SportscodeSettings {
  const out: SportscodeSettings = { ...saved, labels: { ...(saved.labels ?? {}) }, sides: { ...(saved.sides ?? {}) }, options: { multi: options.multi } };
  for (const s of sides) out.sides![s.key] = { ball: s.ball, fallback: s.fallback };
  for (const r of labels) {
    const t = r.target;
    if (t.kind === "phase") {
      if (t.code) out.labels![r.key] = { kind: "phase", code: t.code };
    } else if (t.kind === "outcome") out.labels![r.key] = { kind: "outcome", outcome: t.outcome, team: t.team };
    else out.labels![r.key] = { kind: t.kind };
  }
  return out;
}
