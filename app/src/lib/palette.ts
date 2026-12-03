/**
 * The command palette (⌘K), as pure logic: what is listed for a text, in which order.
 * Three kinds of rows: the commands of the menu bar (lib/commands.ts), «vai al minuto» when the text reads as a
 * minute of play, and the matches («apri gara…»). The component is components/CommandPalette.tsx.
 */
import type { Part } from "../api/types";
import { COMMAND_INFO, COMMANDS, type CommandId } from "./commands";
import type { Page } from "./router";

export type PaletteItem =
  | { kind: "command"; id: string; command: CommandId; label: string; group: string; keys?: string }
  | { kind: "minute"; id: string; label: string; group: string; minute: MinuteQuery }
  | { kind: "match"; id: string; projectId: string; label: string; group: string; detail: string };

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/**
 * How well `query` matches `text`: null = not at all. Every word of the query must be found, as a piece of the
 * text (better at the start of a word) or, failing that, as letters in order («nvg» finds «Nuova gara»).
 * Accents and case do not count.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const hay = plain(text);
  let total = 0;
  for (const word of words) {
    const at = hay.indexOf(word);
    if (at >= 0) {
      const wordStart = at === 0 || /[^a-z0-9]/.test(hay[at - 1]);
      total += 100 + (wordStart ? 40 : 0) + (at === 0 ? 20 : 0) - Math.min(at, 20);
      continue;
    }
    // Letters in order from the start of a word, with few letters skipped («nvg» finds «Nuova gara»).
    if (word.length < 2) return null;
    let gaps = -1;
    for (let start = hay.indexOf(word[0]); start >= 0 && gaps < 0; start = hay.indexOf(word[0], start + 1)) {
      if (start > 0 && !/[^a-z0-9]/.test(hay[start - 1])) continue;
      let i = start + 1, skipped = 0, ok = true;
      for (const ch of word.slice(1)) {
        const found = hay.indexOf(ch, i);
        if (found < 0) { ok = false; break; }
        skipped += found - i;
        i = found + 1;
      }
      if (ok && skipped <= word.length * 2) gaps = skipped;
    }
    if (gaps < 0) return null;
    total += Math.max(1, 60 - gaps * 4);
  }
  return total;
}

export interface MinuteQuery {
  /** Minutes on the match clock (TV clock: 37:20 = 37 minutes and 20 seconds played from the start of the match). */
  minute: number;
  second: number;
  /** Added time: «45+2» is two minutes after the 45th, still in the first half. */
  added: number;
}

/** «37», «37'», «37:20», «min 37», «minuto 37», «45+2», «al 60» → the minute asked for; null for anything else. */
export function parseMinute(text: string): MinuteQuery | null {
  const clean = text.trim().toLowerCase().replace(/^(vai\s+)?(al\s+)?(minuto|min\.?|m)?\s*/, "");
  const m = /^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?(?:\s*[:.]\s*(\d{1,2}))?\s*['′]?$/.exec(clean);
  if (!m) return null;
  const minute = Number(m[1]), added = m[2] ? Number(m[2]) : 0, second = m[3] ? Number(m[3]) : 0;
  if (minute > 130 || second > 59 || added > 30) return null;
  return { minute, second, added };
}

export const minuteLabel = (q: MinuteQuery): string =>
  `${q.minute}${q.added ? `+${q.added}` : ""}:${String(q.second).padStart(2, "0")}`;

/** Period (1 first half … 4 second extra time) and seconds from its kickoff. */
export function minuteInPeriod(q: MinuteQuery): { period: number; seconds: number } {
  const starts = [0, 45, 90, 105];
  let period = q.minute > 105 ? 4 : q.minute > 90 ? 3 : q.minute > 45 ? 2 : 1;
  // «45:30» with no added time is still the first half (its added time), as «90:10» the second.
  if (q.added && [45, 90, 105, 120].includes(q.minute)) period = [45, 90, 105, 120].indexOf(q.minute) + 1;
  const base = starts[period - 1];
  return { period, seconds: (q.minute - base + q.added) * 60 + q.second };
}

interface MarkedVideo {
  id: string;
  part: Part;
  kickoff_offset: number | null;
  second_half?: number | null;
  duration?: number;
}

const PERIOD_PARTS: Record<number, Part> = { 1: "1T", 2: "2T", 3: "1TS", 4: "2TS" };

/** Where a minute of play is in the videos of the match, by the kickoff marks of Gara. Null when the mark is missing. */
export function minuteTarget(videos: MarkedVideo[], q: MinuteQuery): { videoId: string; t: number } | null {
  const { period, seconds } = minuteInPeriod(q);
  const own = videos.find((v) => v.part === PERIOD_PARTS[period] && v.kickoff_offset != null);
  let start: { videoId: string; t: number } | null = own ? { videoId: own.id, t: own.kickoff_offset! } : null;
  if (!start) {
    const whole = videos.filter((v) => v.part === "ALTRO");
    if (whole.length === 1 && period <= 2) {
      const mark = period === 1 ? whole[0].kickoff_offset : whole[0].second_half;
      if (mark != null) start = { videoId: whole[0].id, t: mark };
    }
  }
  if (!start) return null;
  const video = videos.find((v) => v.id === start!.videoId);
  const t = start.t + seconds;
  return { videoId: start.videoId, t: video?.duration ? Math.min(t, Math.max(0, video.duration - 0.5)) : t };
}

export interface PaletteContext {
  /** A match is open (commands of its pages make sense), and on which page. */
  inProject: boolean;
  page?: Page;
  matches: { id: string; name: string; competition: string; date: string }[];
  /** The open match: not listed among «apri gara». */
  currentProjectId?: string;
}

/** How many matches are listed with nothing typed. */
export const RECENT_MATCHES = 5;
export const MAX_ITEMS = 12;

/** The rows for a text, best first. With nothing typed: the commands that make sense here, then the last matches. */
export function paletteItems(query: string, context: PaletteContext): PaletteItem[] {
  const q = query.trim();
  const commandItems: PaletteItem[] = COMMANDS.filter((id) => id !== "app:palette")
    // From the list of matches the page commands only answer «Apri prima una gara»: leave them out.
    .filter((id) => context.inProject || id.startsWith("projects:") || id.startsWith("help:"))
    .filter((id) => !(context.inProject && id === `go:${context.page}`))
    .filter((id) => context.inProject || (id !== "projects:list" && id !== "projects:export"))
    .map((id) => ({ kind: "command", id: `c:${id}`, command: id, label: COMMAND_INFO[id].label, group: COMMAND_INFO[id].group, keys: COMMAND_INFO[id].keys }));
  const matchItems: PaletteItem[] = context.matches
    .filter((m) => m.id !== context.currentProjectId)
    .map((m) => ({ kind: "match", id: `m:${m.id}`, projectId: m.id, label: `Apri ${m.name}`, group: "Gare", detail: [m.competition, m.date].filter(Boolean).join(" · ") }));

  if (!q) return [...commandItems, ...matchItems.slice(0, RECENT_MATCHES)];

  const out: { item: PaletteItem; score: number }[] = [];
  const minute = context.inProject ? parseMinute(q) : null;
  if (minute) out.push({ item: { kind: "minute", id: "minute", label: `Vai al minuto ${minuteLabel(minute)}`, group: "Video", minute }, score: 1000 });
  for (const item of commandItems) {
    const score = fuzzyScore(q, `${item.label} ${item.group}`);
    if (score !== null) out.push({ item, score: score + 5 });
  }
  for (const item of matchItems) {
    if (item.kind !== "match") continue;
    const score = fuzzyScore(q, `${item.label} ${item.detail}`);
    if (score !== null) out.push({ item, score });
  }
  // Stable: equal scores keep the order of the lists (commands as in the menus, matches newest first).
  return out
    .map((o, i) => ({ ...o, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, MAX_ITEMS)
    .map((o) => o.item);
}
