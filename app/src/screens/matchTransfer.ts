/**
 * «Esporta la gara…» / «Importa una gara…» / «Trova il file…» (F8, docs/PROGETTAZIONE.md §3.0b): the words, kept apart
 * from the dialogs so they can be tested. The file itself is written and read by the engine (transfer.py).
 */
import type { ProjectSummary } from "../api/types";

/** The name the engine gives the file (`transfer.archive_name`): `Gara <Casa>–<Ospite> <gg-mm-aaaa>.zip`. */
export function archiveName(p: Pick<ProjectSummary, "home_name" | "away_name" | "match_date">): string {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec((p.match_date || "").trim());
  const title = `Gara ${p.home_name || "Casa"}–${p.away_name || "Ospite"}`;
  const name = date ? `${title} ${date[3]}-${date[2]}-${date[1]}` : title;
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim() + ".zip";
}

const videos = (n: number) => (n === 1 ? "il video" : `i ${n} video`);

/** What the notice says after an import: what came along, and the one thing left to do. */
export function importedMessage(result: { project: { name: string }; reports: number; missing_videos: number }): string {
  const reports = result.reports === 1 ? " con 1 report" : result.reports > 1 ? ` con ${result.reports} report` : "";
  const head = `Gara «${result.project.name}» importata${reports}.`;
  if (!result.missing_videos) return head;
  return `${head} Ricollega ${videos(result.missing_videos)} con «Trova il file…».`;
}

/** After «Trova il file…»: the other videos of the same folder are found by themselves. */
export function relinkedMessage(count: number): string {
  if (count <= 1) return "Video ricollegato.";
  return `Ricollegati ${count} video: gli altri erano nella stessa cartella.`;
}
