/**
 * R2 in the Montaggio: «Spiegazione nel report» of the selected clip (the same text as in the report's card, saved
 * through the same route) and «Prepara le immagini per il report» for every clip of the montage. A montage is
 * explained in a report once it is linked to it (here or in the report's «Le clip del video»).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Project, ReportDoc, Sequence } from "../api/types";
import { Select } from "../components/Select";
import { notify } from "../lib/notify";
import { clipCards, noteOf, pictureOf, type ClipCard, type LoadedMontage } from "../report/clips";
import { MAX_CLIP_LINKS } from "../report/model";
import { startExport } from "./exportRunner";
import { normalizeDoc, type SequenceDoc } from "./model";
import { STILL_OUTPUT } from "./ToReportDialog";
import { eligibleReports, type Eligible } from "./toReport";

const SAVE_MS = 600;

export interface ClipReports {
  /** The reports this montage is linked to. */
  linked: ReportDoc[];
  /** The reports whose team plays this match, not yet linked. */
  others: Eligible[];
  link: (reportId: string) => Promise<void>;
  /** After a note was saved: the report as the engine has it. */
  update: (fresh: ReportDoc) => void;
}

export function useClipReports(project: Pick<Project, "id" | "home_name" | "away_name">, sequenceId: string): ClipReports {
  const [docs, setDocs] = useState<ReportDoc[]>([]);
  const [eligible, setEligible] = useState<Eligible[]>([]);
  useEffect(() => {
    let live = true;
    api.listReports().then(async (list) => {
      const mine = eligibleReports(list, project);
      const full = await Promise.all(mine.map((e) => api.getReport(e.report.id).catch(() => null)));
      if (!live) return;
      setEligible(mine);
      setDocs(full.filter((d): d is ReportDoc => !!d));
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const isLinked = (d: ReportDoc) => (d.clip_links ?? []).some((l) => l.project_id === project.id && l.sequence_id === sequenceId);
  const linked = docs.filter(isLinked);
  const others = eligible.filter((e) => !linked.some((d) => d.id === e.report.id));
  const update = useCallback((fresh: ReportDoc) => setDocs((all) => all.map((d) => (d.id === fresh.id ? fresh : d))), []);
  const link = async (reportId: string) => {
    const doc = await api.getReport(reportId);
    const links = doc.clip_links ?? [];
    if (links.length >= MAX_CLIP_LINKS) throw new Error(`il report spiega già ${MAX_CLIP_LINKS} montaggi`);
    const fresh = await api.saveReport({ ...doc, clip_links: [...links, { project_id: project.id, sequence_id: sequenceId }] });
    setDocs((all) => (all.some((d) => d.id === fresh.id) ? all.map((d) => (d.id === fresh.id ? fresh : d)) : [...all, fresh]));
  };
  return { linked, others, link, update };
}

/** The montage as the report reads it (minute and score are the report's business). */
export const montageOf = (project: Pick<Project, "id">, seq: Pick<Sequence, "id" | "name">, doc: SequenceDoc): LoadedMontage => ({
  projectId: project.id, sequenceId: seq.id, name: seq.name, doc, videos: [], placed: null, match: "", date: "",
});

/** Every clip of the montage to the report: its freeze (with its graphics), else a frame in its middle. */
export async function prepareClipImages(project: Project, seq: Pick<Sequence, "id" | "name">, doc: SequenceDoc, report: ReportDoc): Promise<number> {
  const cards = clipCards(montageOf(project, seq, doc), report);
  let sent = 0;
  for (const card of cards) {
    const picture = pictureOf(normalizeDoc(doc), card);
    if (!picture) continue;
    await startExport({
      project, items: [picture.item], name: `Clip ${card.number} per «${report.name || report.team}»`, mode: "still", stillAt: picture.stillAt,
      folder: "", output: STILL_OUTPUT, queued: false, report: { report_id: report.id, clip: card.key },
    });
    sent += 1;
  }
  return sent;
}

export function ClipReportNote({ project, seq, doc, itemId, reports }: {
  project: Project;
  seq: Pick<Sequence, "id" | "name">;
  doc: SequenceDoc;
  /** The selected clip or freeze. */
  itemId: string;
  reports: ClipReports;
}) {
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const report = reports.linked.find((d) => d.id === chosen) ?? reports.linked[0] ?? null;
  const card: ClipCard | null = report ? clipCards(montageOf(project, seq, doc), report).find((c) => c.itemIds.includes(itemId)) ?? null : null;
  if (!reports.linked.length) {
    if (!reports.others.length) return null;
    return (
      <div className="ei-banner">
        <div className="ei-head"><span className="badge">Report</span></div>
        <p className="muted ei-note">Collega il montaggio a un report: ogni clip numerata avrà lì la sua scheda, con la spiegazione.</p>
        <Select className="select sm" value="" placeholder="Collega a un report…" aria-label="Report da collegare"
          options={reports.others.map((e) => ({ value: e.report.id, label: e.report.name || e.report.team }))}
          onChange={(id) => void reports.link(id).catch((e) => notify(`Montaggio non collegato (${(e as Error).message})`, { tone: "error" }))} />
      </div>
    );
  }
  const prepare = async () => {
    if (!report) return;
    setBusy(true);
    try {
      const n = await prepareClipImages(project, seq, doc, report);
      notify(n ? `Immagini di ${n} clip in preparazione per il report` : "Nessuna clip da preparare");
    } catch (e) {
      notify(`Immagini non preparate (${(e as Error).message})`, { tone: "error", ms: 12000 });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ei-banner">
      <div className="ei-head">
        <span className="badge">Spiegazione nel report</span>
        {card && <span className="muted tabular">{card.number} / {card.total}</span>}
      </div>
      {reports.linked.length > 1 && (
        <Select className="select sm" value={report?.id ?? ""} onChange={setChosen} aria-label="Report"
          options={reports.linked.map((d) => ({ value: d.id, label: d.name || d.team }))} />
      )}
      {report && card
        ? <NoteFields key={`${report.id}:${card.key}`} report={report} card={card} onSaved={reports.update} />
        : <p className="muted ei-note">I cartelli non hanno una scheda nel report.</p>}
      <button className="btn sm" disabled={busy || !report} onClick={() => void prepare()}
        title="Un'immagine per clip: il fermo della clip con le grafiche, altrimenti il fotogramma a metà clip">
        Prepara le immagini per il report
      </button>
    </div>
  );
}

function NoteFields({ report, card, onSaved }: { report: ReportDoc; card: ClipCard; onSaved: (fresh: ReportDoc) => void }) {
  const [note, setNote] = useState(() => noteOf(report, card));
  const latest = useRef(note);
  const dirty = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    if (!dirty.current) return;
    dirty.current = false;
    api.putClipNote(report.id, card.key, latest.current).then(onSaved).catch((e) => notify(`Spiegazione non salvata (${(e as Error).message})`, { tone: "error" }));
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (p: Partial<typeof note>) => {
    latest.current = { ...latest.current, ...p };
    setNote(latest.current);
    dirty.current = true;
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(flush, SAVE_MS);
  };
  return (
    <>
      <label className="field">
        <span>Spiegazione (solo nel report)</span>
        <textarea id="ei-report-explanation" className="input ei-text" rows={4} value={note.explanation} maxLength={4000}
          placeholder="Cosa succede e perché" onChange={(e) => change({ explanation: e.target.value })} onBlur={flush} />
      </label>
      <label className="field">
        <span>Cosa vuol dire</span>
        <textarea id="ei-report-lesson" className="input ei-text" rows={2} value={note.lesson} maxLength={2000}
          placeholder="Cosa fare o evitare nella prossima partita" onChange={(e) => change({ lesson: e.target.value })} onBlur={flush} />
      </label>
    </>
  );
}
