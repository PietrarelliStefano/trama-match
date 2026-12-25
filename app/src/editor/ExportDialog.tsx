/**
 * The export window of the Montaggio (A1): what used to be the Export page, «Cosa esportare» and «Formato e
 * destinazione», with the same choices and defaults. «Esporta» and «Metti in coda» hand the work to
 * `exportRunner` and close the window: the job is followed in the job centre of the top bar.
 */
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import type { Project, Sequence, TagEvent } from "../api/types";
import { buildCodebook, type CodebookSettings } from "../analysis/codebook";
import { isConfirmed } from "../analysis/tagging";
import { Dialog } from "../components/Dialog";
import { FileBrowser } from "../components/FileBrowser";
import { formatTime } from "../lib/format";
import { binEntries } from "./Bin";
import { isVertical, outputSize } from "./crop";
import { firstSource, pickTags, sourceProblem, type ExportSource, type TagPick, type TagPreset } from "./exportChoice";
import { startExport } from "./exportRunner";
import { clipFromEvent, itemLength, normalizeDoc, sequenceLengthOf, type Item } from "./model";
import type { OutputOptions } from "./plan";
import { openSequenceId, whenSaved } from "./useSequences";
import "./ExportDialog.css";
import { Select } from "../components/Select";

const RESOLUTIONS = { "1080": [1920, 1080], "720": [1280, 720] } as const;

interface Props {
  project: Project;
  onClose: () => void;
  /** The source to start from: «Clip dai tag» from Analisi or with an empty montage. */
  source?: ExportSource;
  /** The tags chosen in Analisi › Rivedere. */
  preset?: TagPreset | null;
}

export function ExportDialog({ project, onClose, source: asked, preset = null }: Props) {
  const [sequences, setSequences] = useState<Sequence[] | null>(null);
  const [events, setEvents] = useState<TagEvent[]>([]);
  const [settings, setSettings] = useState<CodebookSettings>({});
  const [source, setSource] = useState<ExportSource | null>(null);
  const [sequenceId, setSequenceId] = useState("");
  const [pick, setPick] = useState<TagPick>(preset ? "preset" : "code");
  const [tagCode, setTagCode] = useState("");
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [quality, setQuality] = useState<OutputOptions["quality"]>("alta");
  const [codec, setCodec] = useState<OutputOptions["codec"]>("h264");
  const [resolution, setResolution] = useState<keyof typeof RESOLUTIONS>("1080");
  const [audio, setAudio] = useState(true);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const team = project.analysis_team || "home";

  useEffect(() => {
    let cancelled = false;
    // The Montaggio may still be saving the last change: read the montages after it, and start from the open one.
    whenSaved(project.id).then(() => api.listSequences(project.id)).then((list) => {
      if (cancelled) return;
      setSequences(list);
      const open = list.find((s) => s.id === openSequenceId(project.id)) ?? list[0];
      if (open) {
        setSequenceId(open.id);
        setName(open.name);
      }
    }).catch((e: Error) => {
      if (cancelled) return;
      setSequences([]);
      setError(e.message);
    });
    api.listEvents(project.id).then((list) => !cancelled && setEvents(list.filter(isConfirmed))).catch(() => undefined);
    api.getCodebook().then((s) => !cancelled && setSettings(s as CodebookSettings)).catch(() => undefined);
    api.exportFolder(project.id).then((r) => !cancelled && setFolder(r.folder)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  const book = useMemo(() => buildCodebook(settings), [settings]);
  const entries = useMemo(() => binEntries(events, project.videos.filter((v) => v.ready), team, book), [events, project.videos, team, book]);
  const codes = useMemo(() => {
    const seen = new Map<string, string>();
    for (const e of entries) if (!seen.has(e.rowKey)) seen.set(e.rowKey, e.rowName);
    return [...seen].sort((a, b) => a[1].localeCompare(b[1], "it"));
  }, [entries]);

  const sequence = sequences?.find((s) => s.id === sequenceId);
  const montageItems = useMemo(() => (sequence ? normalizeDoc(sequence.doc).items : []), [sequence]);
  // The source to show once the montages are read: the one asked for, or the first that can export.
  const shown: ExportSource = source ?? firstSource(asked, montageItems.length, entries.length);
  useEffect(() => {
    if (sequences && source === null) setSource(firstSource(asked, montageItems.length, entries.length));
  }, [sequences, source, asked, montageItems.length, entries.length]);

  const tags = useMemo(() => pickTags(entries, { pick, code: tagCode, onlyFlagged, preset }), [entries, pick, tagCode, onlyFlagged, preset]);
  const items: Item[] = useMemo(
    () => (shown === "tags" ? tags.map((e) => clipFromEvent(e.ev, e.label)) : montageItems),
    [shown, tags, montageItems],
  );

  // Vertical and square (F6) come from the montage; the clips straight from the tags are 16:9.
  const format = shown !== "tags" && sequence ? normalizeDoc(sequence.doc).format : undefined;
  const sizeText = (h: number) => (isVertical(format) ? `${outputSize(format, h).width}×${outputSize(format, h).height}` : `${h}p`);
  const length = shown === "sequence" ? sequenceLengthOf(items) : items.reduce((t, it) => t + itemLength(it), 0);
  const graphicsCount = items.reduce((n, it) => n + it.graphics.length, 0);

  const start = async (queued: boolean) => {
    setError("");
    // The light preset is meant for WhatsApp or email: 720p whatever else is chosen.
    const [width, height] = quality === "leggera" ? RESOLUTIONS["720"] : RESOLUTIONS[resolution];
    const output: OutputOptions = { width, height, fps: 25, codec, quality, audio };
    const mode = shown === "sequence" ? "sequence" : "clips";
    const codeName = codes.find(([k]) => k === tagCode)?.[1];
    const label = shown === "tags"
      ? pick === "code" ? `Clip ${codeName ?? "dai tag"}` : `Clip dai tag (${items.length})`
      : name.trim() || sequence?.name || "Montaggio";
    try {
      setBusy("Controllo la cartella…");
      // Before anything is drawn: a folder that is not there or cannot be written is said now, in the window.
      await api.checkExportFolder(project.id, folder);
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
      return;
    }
    void startExport({ project, items, sequence: shown === "tags" ? undefined : sequence, name: label, mode, folder, output, format, queued });
    onClose();
  };

  const sourceOption = (value: ExportSource, title: string, text: string) => {
    const problem = sequences ? sourceProblem(value, montageItems.length, entries.length) : "";
    return (
      <label className={`export-option${problem ? " off" : ""}`} title={problem || undefined}>
        <input type="radio" name="src" checked={shown === value} disabled={!!problem} onChange={() => setSource(value)} />
        <span><b>{title}</b><span className="muted">{problem || text}</span></span>
      </label>
    );
  };

  const ready = !!items.length && !busy && !!folder;
  const footer = (
    <>
      <button className="btn" onClick={onClose}>Annulla</button>
      <button
        className="btn ghost bordered"
        disabled={!ready}
        onClick={() => void start(true)}
        title="Prepara le grafiche adesso e lascia il lavoro lungo alla coda delle gare (Gare › Coda), per esempio di notte"
      >
        Metti in coda
      </button>
      <button className="btn primary export-go" disabled={!ready} onClick={() => void start(false)}>
        {busy || "Esporta"}
      </button>
    </>
  );

  return (
    <Dialog title="Esporta" onClose={onClose} footer={footer} wide>
      <div className="export-dialog">
        <section className="export-col" aria-label="Cosa esportare">
          <h3 className="export-head">Cosa esportare</h3>
          {sourceOption("sequence", "Montaggio completo", "Un unico video con tagli, dissolvenze e grafiche.")}
          {sourceOption("clips", "Una clip per elemento del montaggio", "Un file per ogni clip, con le sue grafiche.")}
          {sourceOption("tags", "Clip dai tag", "Un file per ogni tag, senza grafiche: utile per archiviare un codice intero.")}

          {shown !== "tags" ? (
            <label className="field">
              <span>Montaggio</span>
              <Select id="ex-seq" className="select" value={sequenceId} onChange={(value) => {
                setSequenceId(value);
                setName(sequences?.find((s) => s.id === value)?.name ?? "");
              }}>
                {(sequences ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </label>
          ) : (
            <>
              {preset && (
                <div className="export-picks" role="radiogroup" aria-label="Quali tag">
                  <label className="ei-check">
                    <input type="radio" name="pick" checked={pick === "preset"} onChange={() => setPick("preset")} />
                    {`${preset.ids.length} tag dal filtro di Rivedere`}
                  </label>
                  {preset.selectedId && (
                    <label className="ei-check">
                      <input type="radio" name="pick" checked={pick === "selected"} onChange={() => setPick("selected")} />
                      Solo il tag selezionato
                    </label>
                  )}
                  <label className="ei-check">
                    <input type="radio" name="pick" checked={pick === "code"} onChange={() => setPick("code")} />
                    Scegli per codice
                  </label>
                </div>
              )}
              {pick === "code" && (
                <div className="two-col">
                  <label className="field">
                    <span>Codice</span>
                    <Select id="ex-code" className="select" value={tagCode} onChange={(value) => setTagCode(value)}>
                      <option value="">Tutti i tag</option>
                      {codes.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                    </Select>
                  </label>
                  <label className="ei-check export-flag">
                    <input id="ex-flag" type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} />
                    Solo segnalati
                  </label>
                </div>
              )}
              <p className="muted hint">I dati dei tag (CSV, XML Sportscode) si esportano da Analisi.</p>
            </>
          )}
          <p className="muted export-summary tabular" role="status">
            {sequences === null
              ? "Leggo il montaggio…"
              : items.length === 0
                ? shown === "tags" ? "Nessun tag con questi filtri." : "Il montaggio è vuoto: aggiungi clip nel Montaggio."
                : `${items.length} ${items.length === 1 ? "elemento" : "elementi"} · ${formatTime(length)}${graphicsCount ? ` · ${graphicsCount} grafiche` : ""}`}
          </p>
        </section>

        <section className="export-col" aria-label="Formato e destinazione">
          <h3 className="export-head">Formato e destinazione</h3>
          {shown === "sequence" && (
            <label className="field">
              <span>Nome del file</span>
              <input id="ex-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <div className="two-col">
            <label className="field">
              <span>Qualità</span>
              <Select id="ex-q" className="select" value={quality} onChange={(value) => setQuality(value as OutputOptions["quality"])}>
                <option value="alta">Alta (per proiettare)</option>
                <option value="media">Media (file più leggeri)</option>
                <option value="leggera">{`Leggera (WhatsApp, ${sizeText(720)})`}</option>
              </Select>
            </label>
            <label className="field">
              <span>Risoluzione{isVertical(format) ? ` (${format})` : ""}</span>
              <Select id="ex-res" className="select" disabled={quality === "leggera"} value={quality === "leggera" ? "720" : resolution} onChange={(value) => setResolution(value as keyof typeof RESOLUTIONS)}>
                <option value="1080">{sizeText(1080)}</option>
                <option value="720">{sizeText(720)}</option>
              </Select>
            </label>
          </div>
          <div className="two-col">
            <label className="field">
              <span>Formato</span>
              <Select id="ex-codec" className="select" value={codec} onChange={(value) => setCodec(value as OutputOptions["codec"])}>
                <option value="h264">MP4 H.264 (si apre ovunque)</option>
                <option value="hevc">MP4 HEVC (metà dello spazio)</option>
              </Select>
            </label>
            <label className="ei-check export-flag">
              <input id="ex-audio" type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
              Audio originale
            </label>
          </div>
          <div className="field">
            <span>Cartella</span>
            <div className="export-folder">
              <input id="ex-folder" className="input mono" value={folder} onChange={(e) => setFolder(e.target.value)} />
              <button className="btn" onClick={() => setPicking(true)}>Scegli…</button>
            </div>
          </div>
          {error && <div className="notice error">{error}</div>}
          <p className="muted hint">L'export continua anche chiudendo la finestra: si segue nei lavori in background, in alto.</p>
        </section>
      </div>
      {picking && (
        <FileBrowser
          title="Cartella di destinazione"
          mode="folder"
          initialPath={folder || undefined}
          onPick={(path) => {
            setFolder(path);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </Dialog>
  );
}
