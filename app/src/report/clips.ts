/**
 * R2 «Le clip del video» (PROGETTAZIONE.md §3.5quater): every numbered clip of a montage gets a card in the report
 * with the same number and title as its banner in the video, its frame, where it is in the match and the analyst's
 * explanation. Pure logic: the report page and the Montaggio only read it.
 *
 * A clip is its banner number: the items of one action (cuts and freezes, `bannerInfos`) are one clip. Its key is
 * «<montage id>:<item id>» of its first item; a note or a picture saved under another item of the same number (the
 * first one was cut away) is still found.
 */
import type { PlacedMatchEvent } from "../analysis/derive";
import { matchMinute } from "../analysis/derive";
import type { ReportBlock, ReportClipNote, ReportDoc, Video } from "../api/types";
import { scoreAt } from "../editor/toReport";
import type { ClipItem, FreezeItem, Item, SequenceDoc } from "../editor/model";
import type { MontageLook } from "./look";
import { bannerInfos, layout, normalizeDoc as normalizeSequence } from "../editor/model";

export const clipKey = (sequenceId: string, itemId: string): string => `${sequenceId}:${itemId}`;

export interface ClipCard {
  /** The key its note and picture are saved under (an existing one of its items, else its first item). */
  key: string;
  sequenceId: string;
  projectId: string;
  /** The items of the action, in order. */
  itemIds: string[];
  number: number;
  total: number;
  /** As the banner in the video: the same words, changed in one place. */
  title: string;
  text: string;
  /** Where the clip starts in the exported video, seconds. */
  at: number;
  videoId: string;
  /** Time in the match video of its first picture. */
  t: number;
  /** «30'», "" for a clip from outside the match. */
  minute: string;
  /** «1–0» at that instant, null without the match's events. */
  score: string | null;
}

export interface LoadedMontage {
  projectId: string;
  sequenceId: string;
  name: string;
  doc: unknown;
  videos: Pick<Video, "id" | "part" | "kickoff_offset" | "second_half" | "position">[];
  /** The match's ESPN events placed on its videos, null without them. */
  placed: PlacedMatchEvent[] | null;
  /** «Casa – Ospiti 1–2». */
  match: string;
  date: string;
  /** R3: colours and crest of its «Logo e colori» (the report follows the first linked montage). */
  look?: MontageLook;
}

const timeOf = (it: ClipItem | FreezeItem) => (it.kind === "clip" ? it.src_in : it.at);

/** The cards of a montage, one per banner number, in the order of the video. */
export function clipCards(m: LoadedMontage, doc: Pick<ReportDoc, "clip_notes" | "clip_images">): ClipCard[] {
  const seq: SequenceDoc = normalizeSequence(m.doc);
  // The numbers are the banner's, also with the banner off: the order of the video.
  const infos = bannerInfos({ ...seq, banner: { ...(seq.banner ?? { team: "home" }), on: true } as SequenceDoc["banner"] });
  const placed = layout(seq);
  const cards = new Map<number, ClipCard>();
  for (const p of placed) {
    const it = p.item;
    const info = infos.get(it.id);
    if (!info || it.kind === "card") continue;
    const card = cards.get(info.number);
    if (card) {
      card.itemIds.push(it.id);
      // The words the banner shows when the number first appears; a later item fills only what it lacks.
      card.title = card.title || info.title;
      card.text = card.text || info.text;
      continue;
    }
    const video = m.videos.find((v) => v.id === it.video_id);
    const t = timeOf(it);
    cards.set(info.number, {
      key: "", sequenceId: m.sequenceId, projectId: m.projectId, itemIds: [it.id], number: info.number, total: info.total,
      title: info.title, text: info.text, at: Math.max(0, p.start), videoId: it.video_id, t,
      minute: video ? matchMinute(video, t) ?? "" : "", score: video ? scoreAt(m.placed, m.videos, it.video_id, t) : null,
    });
  }
  const saved = new Set([...Object.keys(doc.clip_notes ?? {}), ...Object.keys(doc.clip_images ?? {})]);
  return [...cards.values()].map((c) => {
    const found = c.itemIds.map((id) => clipKey(m.sequenceId, id)).find((k) => saved.has(k));
    return { ...c, key: found ?? clipKey(m.sequenceId, c.itemIds[0]) };
  });
}

/** The explanation of a card; empty texts when the analyst has not written it yet. */
export const noteOf = (doc: Pick<ReportDoc, "clip_notes">, card: Pick<ClipCard, "key">): ReportClipNote =>
  doc.clip_notes?.[card.key] ?? { explanation: "", lesson: "" };

export const imageOf = (doc: Pick<ReportDoc, "clip_images">, card: Pick<ClipCard, "key">): string | null => doc.clip_images?.[card.key] ?? null;

/** The cards without an explanation: the editor says how many. */
export const unexplained = (doc: Pick<ReportDoc, "clip_notes">, cards: ClipCard[]): ClipCard[] => cards.filter((c) => !noteOf(doc, c).explanation.trim());

/**
 * Notes and pictures that no card has any more (the clip was taken out of the montage, or the montage unlinked):
 * the editor lists them so the analyst can delete them. Only for montages that loaded: one that failed to load
 * says nothing about its clips.
 */
export function orphanKeys(doc: Pick<ReportDoc, "clip_notes" | "clip_images" | "clip_links">, cards: ClipCard[], loaded: string[]): string[] {
  const used = new Set(cards.map((c) => c.key));
  const linked = new Set((doc.clip_links ?? []).map((l) => l.sequence_id));
  const keys = new Set([...Object.keys(doc.clip_notes ?? {}), ...Object.keys(doc.clip_images ?? {})]);
  return [...keys].filter((k) => {
    const seq = k.split(":")[0];
    return !used.has(k) && (loaded.includes(seq) || !linked.has(seq));
  }).sort();
}

/**
 * The picture of a card for the report: the freeze of the action, in its middle, with its graphics; without a
 * freeze, a frame in the middle of its (first) clip, with no graphics (a clip's graphics follow the video's time
 * and a picture has none).
 */
export function pictureOf(seq: SequenceDoc, card: Pick<ClipCard, "itemIds">): { item: FreezeItem; stillAt: number } | null {
  const items = card.itemIds.map((id) => seq.items.find((it) => it.id === id)).filter((it): it is Item => !!it);
  const freeze = items.find((it): it is FreezeItem => it.kind === "freeze");
  if (freeze) return { item: freeze, stillAt: freeze.duration / 2 };
  const clip = items.find((it): it is ClipItem => it.kind === "clip");
  if (!clip) return null;
  const at = Math.round(((clip.src_in + clip.src_out) / 2) * 1000) / 1000;
  return {
    item: { id: clip.id, kind: "freeze", video_id: clip.video_id, label: clip.label, at, duration: 0.04, transition: "cut", transition_duration: 0, graphics: [] },
    stillAt: 0,
  };
}

/** «02:15» in the exported video. */
export const videoTime = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** «02/01/2027» from an ISO date. */
const dayIt = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10).split("-").reverse().join("/") : iso);

export const EXPLANATION_PLACEHOLDER = "Spiegazione: clic per scriverla";
/** Height of a card's frame (mm): two cards a page. */
export const CLIP_PICTURE_H = 80;

export interface ClipSection {
  montage: Pick<LoadedMontage, "name" | "match" | "date">;
  cards: ClipCard[];
}

/**
 * The blocks of «Le clip del video»: a band per montage, then each card (never split): the banner of the video,
 * the frame and the explanation. With `placeholders` (the preview) an empty explanation is a grey line to click.
 */
export function clipBlocks(doc: Pick<ReportDoc, "clip_notes" | "clip_images">, sections: ClipSection[], placeholders = false): ReportBlock[] {
  const out: ReportBlock[] = [];
  for (const { montage, cards } of sections) {
    if (!cards.length) continue;
    out.push({ type: "band", text: [montage.name, montage.match, dayIt(montage.date)].filter(Boolean).join(" · ") });
    for (const card of cards) {
      const note = noteOf(doc, card);
      const image = imageOf(doc, card);
      const explanation = note.explanation.trim();
      const lesson = note.lesson.trim();
      const meta = [card.minute, card.score ?? "", `video ${videoTime(card.at)}`].filter(Boolean).join(" · ");
      const words: ReportBlock[] = [
        ...(explanation ? [{ type: "paragraph" as const, text: explanation }] : placeholders ? [{ type: "comment" as const, text: EXPLANATION_PLACEHOLDER, placeholder: true }] : []),
        ...(lesson ? [{ type: "paragraph" as const, text: lesson, bold: true }] : []),
      ];
      out.push({
        type: "box", keep: true, border: false, ref: `clip:${card.key}`,
        items: [
          { type: "clipbar", number: String(card.number).padStart(2, "0"), title: card.title || "Clip", text: card.text, meta },
          ...(image ? [{ type: "image" as const, report_file: image, max_height: CLIP_PICTURE_H }] : placeholders ? [{ type: "note" as const, text: "Immagine da preparare nel Montaggio: «Prepara le immagini per il report»." }] : []),
          ...(words.length ? [{ type: "box" as const, items: words }] : []),
        ],
      });
    }
  }
  return out;
}
