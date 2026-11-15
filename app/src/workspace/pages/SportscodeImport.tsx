import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../../api/client";
import type { TagEvent } from "../../api/types";
import { PART_LABELS, type MatchEvent, type Player, type Project, type SportscodeFile, type SportscodeSettings, type SportscodeTeam, type TeamSide } from "../../api/types";
import { buildCodebook, type CodebookSettings } from "../../analysis/codebook";
import { placeMatchEvents } from "../../analysis/derive";
import { other } from "../../analysis/perspective";
import {
  codeOptions, codeRows, coincidentTags, findOffset, importOps, instanceTags, savedMapping, shotMarks, targetName, type CodeRow, type OffsetResult,
} from "../../analysis/sportscode";
import { Dialog } from "../../components/Dialog";
import { FileBrowser } from "../../components/FileBrowser";
import { notify } from "../../lib/notify";
import { navigate } from "../../lib/router";
import "./SportscodeImport.css";

interface Props {
  project: Project;
}

interface Done {
  /** Clips left out because a confirmed tag already says the same. */
  skipped: number;
  tags: number;
  kept: number;
  replaced: number;
  video: string;
}

const decimal = (n: number) => n.toLocaleString("it-IT", { maximumFractionDigits: 1 });

/** The analyst's own tags from a Sportscode / Hudl XML, into the Proposte queue of a video. */
export function SportscodeImport({ project }: Props) {
  const [picking, setPicking] = useState(false);
  const [file, setFile] = useState<SportscodeFile | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Done | null>(null);

  const open = async (path: string) => {
    setPicking(false);
    setReading(true);
    setError("");
    setDone(null);
    try {
      setFile(await api.parseSportscode(project.id, { path }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="sc-import">
      <div className="sc-import-head">
        <div>
          <strong>Tag da Sportscode (.xml)</strong>
          <p className="muted external-help">I tuoi tag fatti in Sportscode o Hudl: arrivano in Analisi › Proposte, da accettare anche tutti insieme.</p>
        </div>
        <button className="btn sm" onClick={() => setPicking(true)} disabled={reading || !project.videos.length}>
          {reading ? "Lettura…" : "Scegli il file…"}
        </button>
      </div>
      {!project.videos.length && <p className="muted external-help">Aggiungi prima il video della partita.</p>}
      {error && <div className="notice error">{error}</div>}
      {done && (
        <div className="notice sc-done">
          <span>
            {done.tags} tag da Sportscode nella coda Proposte ({done.video})
            {done.replaced ? `; sostituite le ${done.replaced} proposte ancora da rivedere della volta precedente` : ""}
            {done.kept ? `; ${done.kept} già accettati o scartati non riproposti` : ""}
            {done.skipped ? `; ${done.skipped} uguali a tag già confermati non importate` : ""}.
          </span>
          <button className="btn sm" onClick={() => navigate({ screen: "project", projectId: project.id, page: "analisi" })}>
            Apri Analisi
          </button>
        </div>
      )}
      {picking && <FileBrowser title="Timeline di Sportscode (.xml)" kind="data" onPick={(p) => void open(p)} onClose={() => setPicking(false)} />}
      {file && <MappingDialog project={project} file={file} onClose={() => setFile(null)} onDone={(d) => {
        setFile(null);
        setDone(d);
        // The panel is far down the page: the outcome also where it is seen, with the way to the queue.
        notify(`${d.tags} tag da Sportscode nella coda Proposte${d.skipped ? ` (${d.skipped} uguali a tag già confermati non importate)` : ""}.`, {
          tone: "ok",
          ms: 10000,
          action: { label: "Apri Analisi", run: () => navigate({ screen: "project", projectId: project.id, page: "analisi" }) },
        });
      }} />}
    </div>
  );
}

interface DialogProps {
  project: Project;
  file: SportscodeFile;
  onClose: () => void;
  onDone: (done: Done) => void;
}

function MappingDialog({ project, file, onClose, onDone }: DialogProps) {
  const [book, setBook] = useState(() => buildCodebook());
  const [saved, setSaved] = useState<SportscodeSettings | null>(null);
  const [players, setPlayers] = useState<Player[]>([]);
  const [espn, setEspn] = useState<MatchEvent[]>([]);
  const [rows, setRows] = useState<CodeRow[]>([]);
  const [videoId, setVideoId] = useState(project.videos[0]?.id ?? "");
  const [offset, setOffset] = useState("0");
  const [found, setFound] = useState<OffsetResult | null | "none">(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The tags of the match, to warn about clips that would double confirmed tags (read again at the import).
  const [existing, setExisting] = useState<TagEvent[]>([]);
  const [skipSame, setSkipSame] = useState(true);
  useEffect(() => {
    let cancelled = false;
    api.listEvents(project.id).then((list) => !cancelled && setExisting(list)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  const analysed: TeamSide = project.analysis_team || "home";
  const names = useMemo(() => ({ home: project.home_name, away: project.away_name }), [project.home_name, project.away_name]);
  const teamName = (t: TeamSide) => (t === "home" ? project.home_name : project.away_name) || (t === "home" ? "Casa" : "Ospiti");

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.getCodebook().catch(() => ({})),
      api.getSportscodeMap().catch(() => ({})),
      api.listPlayers(project.id).catch(() => []),
      project.espn_event ? api.matchEvents(project.id).then((r) => r.events).catch(() => []) : Promise.resolve([] as MatchEvent[]),
    ]).then(([settings, map, list, events]) => {
      if (cancelled) return;
      const b = buildCodebook(settings as CodebookSettings);
      setBook(b);
      setSaved(map);
      setPlayers(list);
      setEspn(events);
      setRows(codeRows(file, b, map, names));
    });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.espn_event, file, names]);

  const video = project.videos.find((v) => v.id === videoId);
  const options = useMemo(() => codeOptions(book), [book]);
  const offsetValue = Number(offset.replace(",", "."));
  const offsetOk = offset.trim() !== "" && Number.isFinite(offsetValue);

  const placed = useMemo(() => placeMatchEvents(espn, project.videos).filter((e) => e.videoId === videoId), [espn, project.videos, videoId]);
  const marks = useMemo(() => shotMarks(file, rows, book), [file, rows, book]);
  const preview = useMemo(
    () => (offsetOk ? instanceTags(file, rows, { videoId, offset: offsetValue, duration: video?.duration ?? 0, analysed, book, players, names, file: file.file }) : null),
    [file, rows, videoId, offsetOk, offsetValue, video?.duration, analysed, book, players, names],
  );

  const setTarget = (key: string, patch: Partial<NonNullable<CodeRow["target"]>> | "ignore" | "none") =>
    setRows((list) =>
      list.map((r) => {
        if (r.key !== key) return r;
        if (patch === "ignore") return { ...r, target: { ignore: true } };
        if (patch === "none") return { ...r, target: null };
        return { ...r, target: { team: r.target?.team ?? "us", ...(r.target?.ignore ? {} : r.target), ...patch, ignore: undefined } };
      }),
    );

  const run = async () => {
    if (!preview || !video || !saved) return;
    setBusy(true);
    setError("");
    try {
      await api.saveSportscodeMap(savedMapping(saved, rows));
      const events = await api.listEvents(project.id);
      const same = skipSame ? new Set(coincidentTags(events, video.id, preview.tags).map((t) => t.id)) : new Set<string>();
      const ops = importOps(events, video.id, preview.tags.filter((t) => !same.has(t.id)), file.file);
      await api.applyEvents(project.id, { upsert: ops.upsert, delete: ops.delete });
      onDone({ skipped: same.size, tags: ops.upsert.length, kept: ops.kept, replaced: ops.replaced, video: `${PART_LABELS[video.part]} · ${video.file_name}` });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  };

  const toMap = rows.filter((r) => !r.target).length;
  const same = useMemo(() => (preview ? coincidentTags(existing, videoId, preview.tags).length : 0), [existing, videoId, preview]);
  const toImport = preview ? preview.tags.length - (skipSame ? same : 0) : 0;
  const footer = (
    <>
      <span className="muted sc-summary">
        {preview ? `${toImport} clip diventano proposte` : "Spostamento non valido"}
        {preview && same && skipSame ? ` · ${same} uguali a tag già confermati, non importate` : ""}
        {preview?.unmapped ? ` · ${preview.unmapped} da abbinare, non importate` : ""}
        {preview?.ignored ? ` · ${preview.ignored} ignorate` : ""}
        {preview?.dropped ? ` · ${preview.dropped} fuori dal video o troppo brevi` : ""}
      </span>
      <button className="btn" onClick={onClose}>
        Annulla
      </button>
      <button className="btn primary" onClick={() => void run()} disabled={busy || !toImport || !saved}>
        {busy ? "Importazione…" : "Importa come proposte"}
      </button>
    </>
  );

  return (
    <Dialog title={`Tag da Sportscode${file.file ? ` · ${file.file}` : ""}`} onClose={onClose} footer={footer} wide>
      <p className="muted">
        {file.instances.length} clip, {rows.length} codici{file.skipped ? ` (${file.skipped} clip senza codice o tempi, saltate)` : ""}. Abbina ogni
        codice alla pulsantiera e a chi lo fa: gli abbinamenti restano salvati per le prossime gare. Squadra analizzata:{" "}
        <strong>{teamName(analysed)}</strong>.
      </p>
      <div className="sc-sync">
        <label className="field">
          <span>Video</span>
          <select className="select" value={videoId} onChange={(e) => { setVideoId(e.target.value); setFound(null); }}>
            {project.videos.map((v) => (
              <option key={v.id} value={v.id}>
                {PART_LABELS[v.part]} · {v.file_name}
              </option>
            ))}
          </select>
        </label>
        <label className="field sc-offset">
          <span>Spostamento (s)</span>
          <input className="input" inputMode="decimal" value={offset} onChange={(e) => setOffset(e.target.value)} aria-invalid={!offsetOk} />
        </label>
        <button
          className="btn sm"
          disabled={!marks.length || !placed.length}
          title={!placed.length ? "Servono la partita ESPN collegata e il calcio d'inizio segnato su questo video" : !marks.length ? "Nessun codice abbinato a Tiro o Gol" : ""}
          onClick={() => setFound(findOffset(marks, placed) ?? "none")}
        >
          Calcola da tiri e gol ESPN
        </button>
      </div>
      <p className="muted external-help">
        0 = il video è lo stesso file taggato in Sportscode. Se il file è un altro (tagliato o con un'altra partenza), indica di quanti secondi
        spostare i tag.
      </p>
      {found === "none" && <div className="notice">Nessuno spostamento entro ±10 minuti fa coincidere almeno 2 tiri o gol con ESPN (±3 s).</div>}
      {found && found !== "none" && (
        <div className="notice sc-done">
          <span>
            Spostamento {found.offset > 0 ? "+" : ""}
            {decimal(found.offset)} s: {found.matched} tiri e gol su {found.total} coincidono con ESPN (±3 s).
          </span>
          <button className="btn sm" onClick={() => setOffset(String(found.offset))}>
            Usa
          </button>
        </div>
      )}
      {same > 0 && (
        <div className="notice sc-same" role="status">
          <span>
            <b>{same} clip coincidono con tag già confermati</b> su questo video (stesso codice, stessa squadra, stessi tempi): importandole
            avresti dei doppioni nella coda Proposte.
          </span>
          <label className="sc-same-check">
            <input type="checkbox" checked={skipSame} onChange={(e) => setSkipSame(e.target.checked)} />
            Non importare quelle che coincidono
          </label>
        </div>
      )}
      {toMap > 0 && <div className="notice">{toMap} codici da abbinare: le loro clip non vengono importate finché non scegli un codice (o Ignora).</div>}
      <div className="sc-table" role="table" aria-label="Abbinamento dei codici">
        <div className="sc-row sc-row-head" role="row">
          <span role="columnheader">Codice Sportscode</span>
          <span role="columnheader">Clip</span>
          <span role="columnheader">Codice MatchMind</span>
          <span role="columnheader">Chi lo fa</span>
          <span role="columnheader">Si legge</span>
        </div>
        {rows.map((r) => (
          <div key={r.key} className="sc-row" role="row">
            <span className="sc-code" role="cell" title={r.xml}>
              <i className="sc-swatch" style={r.color ? { background: r.color } : undefined} />
              {r.xml}
            </span>
            <span role="cell" className="mono">{r.count}</span>
            <span role="cell">
              <select
                className="select"
                aria-label={`Codice per ${r.xml}`}
                value={r.target?.ignore ? "__ignore" : r.target?.code ?? ""}
                onChange={(e) => setTarget(r.key, e.target.value === "__ignore" ? "ignore" : e.target.value ? { code: e.target.value } : "none")}
              >
                <option value="">— da abbinare —</option>
                <option value="__ignore">Ignora</option>
                {options.map((g) => (
                  <optgroup key={g.group} label={g.group}>
                    {g.codes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name === c.nameOpp ? c.name : `${c.name} / ${c.nameOpp}`}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </span>
            <span role="cell">
              <select
                className="select"
                aria-label={`Squadra per ${r.xml}`}
                disabled={!r.target?.code}
                value={r.target?.team ?? "us"}
                onChange={(e) => setTarget(r.key, { team: e.target.value as SportscodeTeam })}
              >
                <option value="us">Noi ({teamName(analysed)})</option>
                <option value="them">Avversari ({teamName(other(analysed))})</option>
                <option value="home">Casa</option>
                <option value="away">Ospiti</option>
                <option value="auto">Dal codice o dall'etichetta Squadra</option>
              </select>
            </span>
            <span role="cell" className="sc-reads">
              {r.target?.ignore ? (
                <span className="muted">non importato</span>
              ) : r.target?.code ? (
                <>
                  {targetName(r.target, book, analysed)}
                  {r.source === "saved" ? <span className="badge ok">salvato</span> : <span className="badge">proposto</span>}
                </>
              ) : (
                <span className="badge warn">da abbinare</span>
              )}
            </span>
          </div>
        ))}
      </div>
      <p className="muted external-help">
        Le etichette con lo stesso nome dei descrittori diventano descrittori; i numeri di maglia (gruppo Giocatore) diventano giocatori; le altre
        vanno nella nota del tag. Le clip tengono inizio e fine di Sportscode, anche se si sovrappongono. Importare di nuovo lo stesso file
        sostituisce le proposte non ancora riviste.
      </p>
      {error && <div className="notice error">{error}</div>}
    </Dialog>
  );
}
