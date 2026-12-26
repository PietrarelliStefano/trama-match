/**
 * The preparation list of Prepara (A2, PROGETTAZIONE.md §14.A2), as pure logic: what is done on a match, what is
 * missing, and the one thing to do next.
 *
 *   const items = prepareItems(project, rosters, extras);
 *   isReady(items)          // video and kickoff done: the page folds into its summary
 *   primaryItem(items)      // the item whose action is the one amber button of the page
 *
 * Only «Video» and «Calcio d'inizio» block: without them there is nothing to analyse. Rosters missing are a
 * warning, logos and colours, the rules profile of the AI and the optional data only say what is there.
 */
import { PART_LABELS, type Project, type Video } from "../../api/types";
import { formatTime } from "../../lib/format";
import type { GaraTab } from "../../screens/workStatus";

export type PrepareId = "video" | "kickoff" | "match" | "look" | "rules" | "extra";
/** `todo`: blocking and missing; `warn`: missing without blocking; `info`: only says what is there. */
export type PrepareState = "done" | "todo" | "running" | "warn" | "info";
export type PrepareActionKind = "add-video" | "find-video" | "retry-video" | "set-kickoff" | "open-video" | "find-match";

export interface PrepareAction {
  kind: PrepareActionKind;
  label: string;
  /** The video it is about (find, retry, kickoff). */
  videoId?: string;
  /** For the kickoff: which mark. */
  field?: "kickoff_offset" | "second_half";
}

export interface PrepareItem {
  id: PrepareId;
  title: string;
  state: PrepareState;
  /** One line: what there is, or what is missing. */
  line: string;
  action?: PrepareAction;
  /** Whether «Pronta» waits for it. */
  blocking: boolean;
  /** The panel it opens. */
  tab: GaraTab;
}

/** Players per side; null while not read yet. */
export type Rosters = { home: number; away: number } | null;

export interface PrepareExtras {
  /** Labels of the outside data imported into the match (finished imports). */
  imports: string[];
  /** The link to the Trama suite: null while not known. */
  trama: boolean | null;
  /** A4: the rules profile of the match in one line (`profileLine`); null while not read. */
  rules?: string | null;
}

type MatchVideo = Pick<Video, "id" | "part" | "ready" | "missing" | "proxy_status" | "proxy_progress" | "kickoff_offset" | "second_half" | "fps">;
type MatchProject = Pick<Project, "espn_event" | "fotmob_event" | "home_logo" | "away_logo" | "home_name" | "away_name"> & { videos: MatchVideo[] };

export type MatchSource = "ESPN" | "FotMob (posti)" | "Dati esterni" | "Nessuna fonte";

/** Where the match data comes from (fase D will add more sources here). */
export function matchSource(project: Pick<Project, "espn_event" | "fotmob_event">, rosters: Rosters, extras: Pick<PrepareExtras, "imports">): MatchSource {
  if (project.espn_event) return "ESPN";
  if (project.fotmob_event && project.fotmob_event !== "none") return "FotMob (posti)";
  if (extras.imports.length && rosters && rosters.home + rosters.away > 0) return "Dati esterni";
  return "Nessuna fonte";
}

const partNames = (videos: MatchVideo[]) => videos.map((v) => PART_LABELS[v.part]).join(" e ");

/** The marks a video still lacks, in order: the kickoff, then the second half of a whole-match video. */
export function missingMarks(v: MatchVideo): ("kickoff_offset" | "second_half")[] {
  const out: ("kickoff_offset" | "second_half")[] = [];
  if (v.kickoff_offset == null) out.push("kickoff_offset");
  if (v.part === "ALTRO" && v.second_half == null) out.push("second_half");
  return out;
}

export function videoItem(videos: MatchVideo[]): PrepareItem {
  const base = { id: "video" as const, title: "Video", blocking: true, tab: "video" as const };
  if (!videos.length) {
    return { ...base, state: "todo", line: "Nessun video: collega il file della partita, anche diviso per tempi", action: { kind: "add-video", label: "Aggiungi video" } };
  }
  const lost = videos.filter((v) => v.missing && !v.ready);
  if (lost.length) {
    return {
      ...base, state: "todo", line: lost.length === 1 ? "1 video da ritrovare" : `${lost.length} video da ritrovare`,
      action: { kind: "find-video", label: "Trova il file…", videoId: lost[0].id },
    };
  }
  const failed = videos.find((v) => v.proxy_status === "error");
  if (failed) {
    return { ...base, state: "todo", line: `Preparazione non riuscita: ${PART_LABELS[failed.part]}`, action: { kind: "retry-video", label: "Riprova", videoId: failed.id } };
  }
  const going = videos.filter((v) => !v.ready);
  if (going.length) {
    const share = going.reduce((s, v) => s + (v.proxy_progress || 0), 0) / going.length;
    return { ...base, state: "running", line: `In preparazione ${Math.round(share * 100)}%` };
  }
  return { ...base, state: "done", line: `${videos.length === 1 ? "1 video" : `${videos.length} video`} · ${partNames(videos)}` };
}

export function kickoffItem(videos: MatchVideo[], openVideoId: string | null): PrepareItem {
  const base = { id: "kickoff" as const, title: "Calcio d'inizio", blocking: true, tab: "video" as const };
  if (!videos.length) return { ...base, state: "todo", line: "Prima collega il video" };
  const missing = videos.map((v) => ({ v, marks: missingMarks(v) })).filter((m) => m.marks.length);
  if (!missing.length) {
    const first = videos[0];
    const whole = videos.find((v) => v.part === "ALTRO" && v.second_half != null);
    const text = `${formatTime(first.kickoff_offset ?? 0, first.fps)}${whole ? ` · 2° tempo ${formatTime(whole.second_half ?? 0, whole.fps)}` : ""}`;
    return { ...base, state: "done", line: text };
  }
  const { v, marks } = missing[0];
  const field = marks[0];
  const where = field === "second_half" ? "Manca l'inizio del 2° tempo" : videos.length > 1 ? `Manca nel video ${PART_LABELS[v.part]}` : "Da impostare sul fischio d'inizio";
  if (!v.ready) return { ...base, state: "todo", line: v.missing ? `${where}: prima ritrova il video` : `${where}: il video è ancora in preparazione` };
  const action: PrepareAction = v.id === openVideoId
    ? { kind: "set-kickoff", label: "Imposta qui", videoId: v.id, field }
    : { kind: "open-video", label: "Apri il video", videoId: v.id, field };
  return { ...base, state: "todo", line: where, action };
}

export function matchItem(project: MatchProject, rosters: Rosters, extras: PrepareExtras): PrepareItem {
  const base = { id: "match" as const, title: "Partita e rose", blocking: false, tab: "rose" as const };
  const source = matchSource(project, rosters, extras);
  if (!rosters) return { ...base, state: "info", line: source };
  const counts = `rose ${rosters.home} + ${rosters.away}`;
  if (rosters.home && rosters.away) return { ...base, state: "done", line: `${source} · ${counts}` };
  const empty = !rosters.home && !rosters.away ? "rose vuote" : `${counts}: ne manca una`;
  return { ...base, state: "warn", line: `${source} · ${empty}`, action: { kind: "find-match", label: "Cerca la partita" } };
}

export function lookItem(project: MatchProject): PrepareItem {
  const logos = !!project.home_logo && !!project.away_logo;
  return {
    id: "look", title: "Loghi e colori", blocking: false, tab: "aspetto", state: "info",
    line: logos ? "Loghi da ESPN e colori delle maglie" : "Solo colori: i loghi arrivano con la partita ESPN",
  };
}

/** A4: which rules the AI proposes with on this match. Only says it: «Predefinito» is a fine answer. */
export function rulesItem(extras: PrepareExtras): PrepareItem {
  return { id: "rules", title: "Regole dell'AI", blocking: false, tab: "regole", state: "info", line: `Profilo: ${extras.rules ?? "…"}` };
}

export function extraItem(extras: PrepareExtras): PrepareItem {
  const data = extras.imports.length ? `Dati esterni: ${extras.imports.join(", ")}` : "Nessun dato esterno";
  const trama = extras.trama == null ? "" : extras.trama ? " · Trama collegata" : " · Trama non collegata";
  return { id: "extra", title: "Facoltativi", blocking: false, tab: "dati", state: "info", line: data + trama };
}

export function prepareItems(project: MatchProject, rosters: Rosters, extras: PrepareExtras, openVideoId: string | null = null): PrepareItem[] {
  return [
    videoItem(project.videos),
    kickoffItem(project.videos, openVideoId),
    matchItem(project, rosters, extras),
    lookItem(project),
    rulesItem(extras),
    extraItem(extras),
  ];
}

/** Video and kickoff done: Prepara folds into its summary. */
export const isReady = (items: PrepareItem[]): boolean => items.every((i) => !i.blocking || i.state === "done");

/** The first blocking item not done: its action is the only amber button of the page. */
export function primaryItem(items: PrepareItem[]): PrepareItem | null {
  return items.find((i) => i.blocking && i.state !== "done") ?? null;
}

/** «Pronta · 2 video · calcio d'inizio 00:02.12 · rose 25 + 23 · ESPN». */
export function summaryParts(project: MatchProject, rosters: Rosters, extras: PrepareExtras): { text: string; warn: string } {
  const videos = project.videos;
  const parts = [videos.length === 1 ? "1 video" : `${videos.length} video`];
  if (videos[0]?.kickoff_offset != null) parts.push(`calcio d'inizio ${formatTime(videos[0].kickoff_offset, videos[0].fps)}`);
  if (rosters) parts.push(`rose ${rosters.home} + ${rosters.away}`);
  parts.push(matchSource(project, rosters, extras));
  const warn = rosters && (!rosters.home || !rosters.away) ? "Rose da completare: servono a formazioni, cambi e report" : "";
  return { text: parts.join(" · "), warn };
}
