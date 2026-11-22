/**
 * «Rivedere» in Analisi: one list of the confirmed tags and the proposals (AI and imported) of a video, as pure logic.
 * What is listed (origin chips, phase or code, text), in which order (time, reliability, importance) and how the
 * keys move through it. The component is ai/ReviewQueue.tsx; the mode itself (Taggare / Rivedere) is remembered
 * per installation with `readMode` / `writeMode`.
 */
import type { TagEvent } from "../api/types";
import { importanceGroups, type QueueGroup } from "../ai/review";
import type { CodeRanking, RankList } from "../ai/patterns";
import { MOMENTO_INFO, type Codebook, type Momento, type Team } from "./codebook";
import { autoOutcome, outcomeGroup } from "./derive";
import { readEvent, valueName, type Reading } from "./perspective";
import { isConfirmed } from "./tagging";

// -- what an item is ------------------------------------------------------------------------------------------

/** The three chips of the list: confirmed tags (any origin), AI proposals, imported proposals (Sportscode, outside data). */
export type Facet = "confirmed" | "ai" | "import";
export const FACETS: readonly Facet[] = ["confirmed", "ai", "import"];
export const FACET_LABEL: Record<Facet, string> = { confirmed: "Confermati", ai: "Proposte AI", import: "Importati" };

/** Which chip an item belongs to; null for what is never listed (rejected proposals). */
export function facetOf(ev: TagEvent): Facet | null {
  if (ev.status === "rejected") return null;
  if (isConfirmed(ev)) return "confirmed";
  return ev.origin === "import" ? "import" : "ai";
}

export const isProposal = (ev: TagEvent): boolean => ev.status === "proposed";

export interface ReviewItem {
  ev: TagEvent;
  facet: Facet;
  r: Reading;
  /** The outcome in words (tagged, or derived from the events that follow), "" when none. */
  outcome: string;
  flags: string[];
}

/** The items of a video as the list reads them; the moment being recorded (still zero long) is left out. */
export function reviewItems(events: TagEvent[], team: Team, book: Codebook): ReviewItem[] {
  const out: ReviewItem[] = [];
  const tags = events.filter(isConfirmed);
  for (const ev of events) {
    const facet = facetOf(ev);
    if (!facet || (ev.kind === "moment" && ev.end <= ev.start)) continue;
    const r = readEvent(ev, team, book);
    const og = outcomeGroup(ev);
    const group = og ? book.groups.get(og) : undefined;
    const tagged = og ? ev.labels[og] : undefined;
    const outcomeId = typeof tagged === "string" ? tagged : facet === "confirmed" ? autoOutcome(tags, ev) : null;
    const outcome = group && outcomeId ? valueName(group, outcomeId, ev, team) : "";
    const flags = Array.isArray(ev.labels.flag) ? ev.labels.flag : [];
    out.push({ ev, facet, r, outcome, flags });
  }
  return out;
}

// -- filters --------------------------------------------------------------------------------------------------

/** "" everything; a phase (FP, FNP…); "EV" events only; "FLAG" flagged; "code:<rowKey>" one code as read for the team. */
export type ReviewFilter = "" | Momento | "EV" | "FLAG" | `code:${string}`;

export function matchesFilter(item: ReviewItem, filter: ReviewFilter, query = ""): boolean {
  const { ev, r, outcome, flags } = item;
  if (filter === "EV" && ev.kind === "moment") return false;
  if (filter === "FLAG" && flags.length === 0) return false;
  if (filter.startsWith("code:") && r.rowKey !== filter.slice(5)) return false;
  if (filter && filter in MOMENTO_INFO && r.momento !== filter) return false;
  const q = query.trim().toLowerCase();
  if (q && !`${r.name} ${outcome} ${ev.note}`.toLowerCase().includes(q)) return false;
  return true;
}

/** How many items each chip would show with the other filters as they are (the numbers on the chips). */
export function facetCounts(items: ReviewItem[], filter: ReviewFilter, query = ""): Record<Facet, number> {
  const out: Record<Facet, number> = { confirmed: 0, ai: 0, import: 0 };
  for (const item of items) if (matchesFilter(item, filter, query)) out[item.facet]++;
  return out;
}

export function filterItems(items: ReviewItem[], facets: ReadonlySet<Facet>, filter: ReviewFilter, query = ""): ReviewItem[] {
  return items.filter((item) => facets.has(item.facet) && matchesFilter(item, filter, query));
}

export interface CodeOption {
  value: `code:${string}`;
  name: string;
  momento: Momento | null;
  n: number;
}

const MOMENTO_ORDER: (Momento | null)[] = ["FP", "FNP", "TP", "TN", "PI", "GF", null];

/** The codes present in the list, for the filter: by phase as in the pulsantiera (events last), then by name. */
export function codeOptions(items: ReviewItem[]): CodeOption[] {
  const byKey = new Map<string, CodeOption>();
  for (const { r } of items) {
    const key = `code:${r.rowKey}` as const;
    const found = byKey.get(key);
    if (found) found.n++;
    else byKey.set(key, { value: key, name: r.name, momento: r.momento, n: 1 });
  }
  return [...byKey.values()].sort(
    (a, b) => MOMENTO_ORDER.indexOf(a.momento) - MOMENTO_ORDER.indexOf(b.momento) || a.name.localeCompare(b.name, "it"),
  );
}

// -- order ----------------------------------------------------------------------------------------------------

export type ReviewOrder = "time" | "score" | "importance";
export const ORDER_LABEL: Record<ReviewOrder, string> = { time: "Per tempo", score: "Per affidabilità", importance: "Per importanza" };

/**
 * The reliability of an item, -1 when it has none. Only the AI's: the score of an imported tag is its place in the
 * order of importance, not a reliability.
 */
export const reliabilityOf = (ev: TagEvent): number => (ev.origin === "import" || ev.ai_score == null ? -1 : ev.ai_score);

/** The place of an accepted imported tag in the order of importance (kept on the tag as ai_score), -1 without one. */
const importanceOf = (ev: TagEvent): number => (ev.origin === "import" && ev.ai_score != null ? ev.ai_score : -1);

/** A block of the list: one code by importance, the rest, the confirmed tags, or everything (`flat`). */
export interface ReviewGroup {
  key: string;
  kind: "flat" | "ranked" | "rest" | "confirmed";
  ranking: CodeRanking | null;
  items: ReviewItem[];
  figures: QueueGroup["figures"];
}

/**
 * The list in the chosen order. Time and reliability give one block (reliability: the AI's most reliable first,
 * the rest after by time). Importance: the proposals grouped per code as the review queue always did
 * (review.importanceGroups: «Punti di forza» or «Punti deboli», «Accetta le prime N»), then the confirmed tags,
 * the ranked imported ones first.
 */
export function arrange(items: ReviewItem[], order: ReviewOrder, rankings: CodeRanking[] | null, list: RankList): ReviewGroup[] {
  const byTime = (a: ReviewItem, b: ReviewItem) => a.ev.start - b.ev.start || a.ev.end - b.ev.end;
  if (order === "time") return [{ key: "_all", kind: "flat", ranking: null, items: [...items].sort(byTime), figures: {} }];
  if (order === "score") {
    const sorted = [...items].sort((a, b) => reliabilityOf(b.ev) - reliabilityOf(a.ev) || byTime(a, b));
    return [{ key: "_all", kind: "flat", ranking: null, items: sorted, figures: {} }];
  }
  const proposals = items.filter((x) => isProposal(x.ev));
  const byId = new Map(proposals.map((x) => [x.ev.id, x]));
  const groups: ReviewGroup[] = importanceGroups(proposals.map((x) => x.ev), rankings ?? [], list).map((g) => ({
    key: g.key ? `r:${g.key}` : "rest",
    kind: g.ranking ? "ranked" : "rest",
    ranking: g.ranking,
    // The ranked copy carries the place and the reason (rankedTag), the rest of the reading stays the item's.
    items: g.items.map((ev) => ({ ...byId.get(ev.id)!, ev })),
    figures: g.figures,
  }));
  const confirmed = items.filter((x) => !isProposal(x.ev)).sort((a, b) => importanceOf(b.ev) - importanceOf(a.ev) || byTime(a, b));
  if (confirmed.length) groups.push({ key: "confirmed", kind: "confirmed", ranking: null, items: confirmed, figures: {} });
  return groups;
}

// -- keys -----------------------------------------------------------------------------------------------------

/** The index to select moving `dir` from the selected id: the first (or last) with nothing selected, never past the ends. */
export function stepSelection(ids: string[], selectedId: string | null, dir: 1 | -1): number | null {
  if (!ids.length) return null;
  const i = selectedId ? ids.indexOf(selectedId) : -1;
  if (i < 0) return dir === 1 ? 0 : ids.length - 1;
  return Math.min(ids.length - 1, Math.max(0, i + dir));
}

/**
 * ← → in the list: the next (or previous) proposal from the selected item, skipping confirmed tags. With nothing
 * listed selected, the first proposal; at the end, the selected one stays. Null when no proposal is listed.
 */
export function stepProposal(list: TagEvent[], selectedId: string | null, dir: 1 | -1): TagEvent | null {
  const at = selectedId ? list.findIndex((e) => e.id === selectedId) : -1;
  if (at < 0) return list.find(isProposal) ?? null;
  for (let i = at + dir; i >= 0 && i < list.length; i += dir) if (isProposal(list[i])) return list[i];
  return isProposal(list[at]) ? list[at] : null;
}

/** After accepting or rejecting `id`: the next proposal of the list, or the one before when it was the last. */
export function afterDecision(list: TagEvent[], id: string): TagEvent | null {
  const at = list.findIndex((e) => e.id === id);
  if (at < 0) return list.find(isProposal) ?? null;
  for (let i = at + 1; i < list.length; i++) if (isProposal(list[i]) && list[i].id !== id) return list[i];
  for (let i = at - 1; i >= 0; i--) if (isProposal(list[i])) return list[i];
  return null;
}

// -- Taggare: the last tags ------------------------------------------------------------------------------------

/**
 * The last `n` tags of the video, newest first: those made in this session (`recent`, oldest first), then the
 * latest in the video. A tag deleted or no longer confirmed drops out.
 */
export function lastTags(events: TagEvent[], recent: readonly string[], n = 5): TagEvent[] {
  const tags = events.filter(isConfirmed);
  const byId = new Map(tags.map((e) => [e.id, e]));
  const out: TagEvent[] = [];
  const seen = new Set<string>();
  for (let i = recent.length - 1; i >= 0 && out.length < n; i--) {
    const ev = byId.get(recent[i]);
    if (ev && !seen.has(ev.id)) {
      out.push(ev);
      seen.add(ev.id);
    }
  }
  if (out.length < n) {
    const rest = tags.filter((e) => !seen.has(e.id)).sort((a, b) => b.start - a.start || b.end - a.end);
    out.push(...rest.slice(0, n - out.length));
  }
  return out;
}

// -- remembered per installation -------------------------------------------------------------------------------

export type AnalisiMode = "tag" | "review";
export const MODE_KEY = "trama-match.analisiMode";
export const REVIEW_KEY = "trama-match.reviewList";

type Reader = Pick<Storage, "getItem"> | null | undefined;
type Writer = Pick<Storage, "setItem"> | null | undefined;

/** The browser's storage, or null where it cannot be used (private window, blocked site data). */
export function localStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The mode the column opens in: the last one chosen, «Taggare» the first time. */
export function readMode(storage: Reader): AnalisiMode {
  try {
    return storage?.getItem(MODE_KEY) === "review" ? "review" : "tag";
  } catch {
    return "tag";
  }
}

export function writeMode(storage: Writer, mode: AnalisiMode): void {
  try {
    storage?.setItem(MODE_KEY, mode);
  } catch {
    /* not remembered */
  }
}

export interface ReviewPrefs {
  facets: Facet[];
  /** null: the list chooses (importance when there are imported proposals, otherwise time). */
  order: ReviewOrder | null;
}
export const DEFAULT_PREFS: ReviewPrefs = { facets: [...FACETS], order: null };

/** The chips and the order of the list as last left; anything unreadable gives the defaults. */
export function readReviewPrefs(storage: Reader): ReviewPrefs {
  try {
    const raw = JSON.parse(storage?.getItem(REVIEW_KEY) ?? "null") as Partial<ReviewPrefs> | null;
    if (!raw || typeof raw !== "object") return DEFAULT_PREFS;
    const facets = Array.isArray(raw.facets) ? FACETS.filter((f) => raw.facets!.includes(f)) : DEFAULT_PREFS.facets;
    const order = raw.order === "time" || raw.order === "score" || raw.order === "importance" ? raw.order : null;
    return { facets: facets.length ? facets : DEFAULT_PREFS.facets, order };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeReviewPrefs(storage: Writer, prefs: ReviewPrefs): void {
  try {
    storage?.setItem(REVIEW_KEY, JSON.stringify(prefs));
  } catch {
    /* not remembered */
  }
}
