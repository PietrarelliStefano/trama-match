/**
 * R2 «Le clip del video» in the report editor: which montages are explained, and for each numbered clip its frame,
 * the title of its banner (changed in the Montaggio, the same in the video and in the card) and the analyst's
 * explanation, saved through its own route (the Montaggio writes it too). Notes of clips no longer in a montage are
 * listed with «Elimina».
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { ProjectSummary, ReportClipLink, ReportDoc, Sequence } from "../api/types";
import { ConfirmDialog } from "../components/Dialog";
import { Select } from "../components/Select";
import { notify } from "../lib/notify";
import { imageOf, noteOf, unexplained, videoTime, type ClipCard, type LoadedMontage } from "./clips";
import { MAX_CLIP_LINKS } from "./model";

const SAVE_MS = 600;

export function ClipsEditor({ doc, cards, montages, failed, orphans, projects, only, onLinks, onEngine }: {
  doc: ReportDoc;
  cards: ClipCard[];
  montages: LoadedMontage[];
  failed: ReportClipLink[];
  orphans: string[];
  projects: ProjectSummary[];
  /** The panel of one clip (a click on its card in the preview). */
  only?: string;
  onLinks: (links: ReportClipLink[]) => void;
  /** The report as the engine has it after a note was saved or a clip deleted. */
  onEngine: (fresh: ReportDoc) => void;
}) {
  const [deleting, setDeleting] = useState<string | null>(null);
  const links = doc.clip_links ?? [];
  const shown = only ? cards.filter((c) => c.key === only) : cards;
  const silent = unexplained(doc, cards).length;
  const remove = async (key: string) => {
    setDeleting(null);
    try {
      onEngine(await api.removeReportClip(doc.id, key));
    } catch (e) {
      notify(`Spiegazione non eliminata (${(e as Error).message})`, { tone: "error" });
    }
  };
  if (only) {
    if (!shown.length) return <p className="muted">Questa clip non è più nel montaggio.</p>;
    return <div className="report-moments">{shown.map((c) => <ClipFields key={c.key} doc={doc} card={c} onEngine={onEngine} />)}</div>;
  }
  return (
    <div className="report-moments">
      <Links doc={doc} links={links} montages={montages} failed={failed} projects={projects} onLinks={onLinks} />
      {silent > 0 && <p className="report-warn"><span className="badge warn">{silent === 1 ? "1 clip senza spiegazione" : `${silent} clip senza spiegazione`}</span></p>}
      {!cards.length && links.length > 0 && <p className="muted">I montaggi collegati non hanno clip. Le clip si numerano come nel banner del video: i cartelli non contano.</p>}
      {shown.map((c) => <ClipFields key={c.key} doc={doc} card={c} onEngine={onEngine} />)}
      {orphans.length > 0 && (
        <div className="report-clip-orphans">
          <h4>Clip non più nel montaggio</h4>
          <p className="muted">Spiegazioni e immagini di clip tolte dal montaggio (o di un montaggio scollegato): non vanno nel PDF.</p>
          {orphans.map((key) => (
            <div key={key} className="report-actions">
              <span className="muted">{noteOf(doc, { key }).explanation.slice(0, 80) || "Solo l'immagine"}</span>
              <button className="btn ghost sm" onClick={() => setDeleting(key)}>Elimina</button>
            </div>
          ))}
        </div>
      )}
      {deleting && (
        <ConfirmDialog
          title="Elimina la spiegazione"
          message="Eliminare spiegazione e immagine di questa clip? Non si possono recuperare."
          confirmLabel="Elimina"
          onConfirm={() => void remove(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

/** The montages explained: one more from a match of Trama Match, or «Togli». */
function Links({ doc, links, montages, failed, projects, onLinks }: {
  doc: ReportDoc; links: ReportClipLink[]; montages: LoadedMontage[]; failed: ReportClipLink[]; projects: ProjectSummary[]; onLinks: (links: ReportClipLink[]) => void;
}) {
  const [project, setProject] = useState("");
  const [sequences, setSequences] = useState<Sequence[] | null>(null);
  useEffect(() => {
    let live = true;
    setSequences(null);
    if (project) api.listSequences(project).then((s) => live && setSequences(s)).catch(() => live && setSequences([]));
    return () => {
      live = false;
    };
  }, [project]);
  // The matches of the report first, then the others.
  const mine = new Set(doc.matches.flatMap((m) => (m.project_id ? [m.project_id] : [])));
  const ordered = [...projects].sort((a, b) => Number(mine.has(b.id)) - Number(mine.has(a.id)) || (b.match_date || "").localeCompare(a.match_date || ""));
  const nameOf = (l: ReportClipLink) => montages.find((m) => m.sequenceId === l.sequence_id)?.name;
  const free = (sequences ?? []).filter((s) => !links.some((l) => l.sequence_id === s.id));
  return (
    <div className="report-clip-links">
      <p className="muted">Ogni clip numerata del montaggio ha qui la sua scheda: stesso numero e stesso titolo del banner nel video. Il titolo si cambia nel Montaggio; la spiegazione si scrive qui o nel Montaggio («Spiegazione nel report»).</p>
      {links.map((l) => {
        const broken = failed.some((f) => f.sequence_id === l.sequence_id);
        return (
          <div key={l.sequence_id} className="report-actions">
            <span>{nameOf(l) ?? (broken ? "Montaggio non trovato" : "…")}</span>
            <button className="btn ghost sm" onClick={() => onLinks(links.filter((x) => x.sequence_id !== l.sequence_id))}>Togli</button>
          </div>
        );
      })}
      {links.length < MAX_CLIP_LINKS && (
        <div className="report-actions">
          <Select className="select sm" value={project} onChange={setProject} placeholder="Gara…" aria-label="Gara del montaggio"
            options={ordered.map((p) => ({ value: p.id, label: `${p.home_name} – ${p.away_name}${p.match_date ? ` · ${p.match_date.slice(0, 10).split("-").reverse().join("/")}` : ""}` }))} />
          <Select className="select sm" value="" disabled={!project || !free.length} placeholder={!project ? "Montaggio…" : sequences === null ? "…" : free.length ? "Montaggio…" : "Nessun montaggio"}
            aria-label="Montaggio da spiegare" options={free.map((s) => ({ value: s.id, label: s.name }))}
            onChange={(id) => { onLinks([...links, { project_id: project, sequence_id: id }]); setProject(""); }} />
        </div>
      )}
    </div>
  );
}

/** One card: the frame, the banner's words and the explanation, saved a moment after typing stops. */
function ClipFields({ doc, card, onEngine }: { doc: ReportDoc; card: ClipCard; onEngine: (fresh: ReportDoc) => void }) {
  const saved = noteOf(doc, card);
  const [note, setNote] = useState(saved);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const latest = useRef(note);
  latest.current = note;
  const flush = () => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    if (!dirty.current) return;
    dirty.current = false;
    api.putClipNote(doc.id, card.key, latest.current).then(onEngine).catch((e) => notify(`Spiegazione non salvata (${(e as Error).message})`, { tone: "error" }));
  };
  const change = (p: Partial<typeof note>) => {
    const next = { ...latest.current, ...p };
    latest.current = next;
    setNote(next);
    dirty.current = true;
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(flush, SAVE_MS);
  };
  // Leaving the panel saves what was typed.
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const image = imageOf(doc, card);
  return (
    <div className="report-moment" data-field={`clip-${card.key}`}>
      <p className="report-clip-head"><b className="num">{String(card.number).padStart(2, "0")}</b> {card.title || "Clip"}</p>
      {image
        ? <div className="report-moment-pics report-clip-pic"><img src={`${api.reportFileUrl(doc.id, image)}?v=${encodeURIComponent(image + (doc.updated_at ?? ""))}`} alt={`Fotogramma della clip ${card.number}`} /></div>
        : <p className="muted">Senza immagine: nel Montaggio «Prepara le immagini per il report».</p>}
      <p className="muted report-moment-where">{[card.minute, card.score, `video ${videoTime(card.at)}`].filter(Boolean).join(" · ")}{card.text ? ` · ${card.text}` : ""}</p>
      <label className="field"><span>Spiegazione</span>
        <textarea className="input" rows={5} value={note.explanation} maxLength={4000} placeholder="Cosa succede e perché: chi, dove, come"
          onChange={(e) => change({ explanation: e.target.value })} onBlur={flush} />
      </label>
      <label className="field"><span>Cosa vuol dire (in grassetto nel PDF)</span>
        <textarea className="input" rows={2} value={note.lesson} maxLength={2000} placeholder="Cosa fare o evitare nella prossima partita"
          onChange={(e) => change({ lesson: e.target.value })} onBlur={flush} />
      </label>
    </div>
  );
}
