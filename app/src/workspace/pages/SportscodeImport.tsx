import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "../../api/client";
import type { TagEvent } from "../../api/types";
import {
  PART_LABELS, type MatchEvent, type Player, type Project, type SportscodeFile, type SportscodeLabelKind, type SportscodeLabelTarget, type SportscodeSettings,
  type SportscodeTeam, type TeamSide,
} from "../../api/types";
import { buildCodebook, type CodebookSettings } from "../../analysis/codebook";
import { placeMatchEvents } from "../../analysis/derive";
import { other } from "../../analysis/perspective";
import {
  codeOptions, codeRows, coincidentTags, fileShape, findOffset, importOps, instanceTags, LABEL_KINDS, labelOptions, labelRows, labelTags, mergedPhases,
  OUTCOMES, phaseName, playersToAdd, savedLabelMapping, savedMapping, shotMarks, sideRows, targetName, type CodeRow, type LabelImportResult,
  type LabelOptions, type LabelRow, type OffsetResult, type SideRow,
} from "../../analysis/sportscode";
import { Dialog, useCloseGuard } from "../../components/Dialog";
import { FileBrowser } from "../../components/FileBrowser";
import { notify } from "../../lib/notify";
import { navigate } from "../../lib/router";
import "./SportscodeImport.css";

interface Props {
  project: Project;
  /** The import added players to the roster: the page shows it again. */
  onRoster?: () => void;
}

interface Done {
  /** Clips left out because a confirmed tag already says the same. */
  skipped: number;
  tags: number;
  kept: number;
  replaced: number;
  video: string;
  /** Players added to the roster of the analysed team. */
  players: number;
}

const decimal = (n: number) => n.toLocaleString("it-IT", { maximumFractionDigits: 1 });

/** The analyst's own tags from a Sportscode / Hudl XML, into the Proposte queue of a video. */
export function SportscodeImport({ project, onRoster }: Props) {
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
          <p className="muted external-help">I tuoi tag fatti in Sportscode o Hudl: arrivano in Analisi › Rivedere come proposte, da accettare anche tutte insieme.</p>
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
            {done.tags} tag da Sportscode tra le proposte (Analisi › Rivedere) ({done.video})
            {done.replaced ? `; sostituite le ${done.replaced} proposte ancora da rivedere della volta precedente` : ""}
            {done.kept ? `; ${done.kept} già accettati o scartati non riproposti` : ""}
            {done.skipped ? `; ${done.skipped} uguali a tag già confermati non importate` : ""}
            {done.players ? `; ${done.players} giocatori aggiunti alla rosa` : ""}.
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
        if (d.players) onRoster?.();
        // The panel is far down the page: the outcome also where it is seen, with the way to the queue.
        notify(`${d.tags} tag da Sportscode tra le proposte (Analisi › Rivedere)${d.skipped ? ` (${d.skipped} uguali a tag già confermati non importate)` : ""}.`, {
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

/** The roster fields the engine takes back, so that saving the roster with new players leaves the others as they are. */
const rosterEntry = (p: Player): Partial<Player> => ({
  id: p.id, number: p.number, name: p.name, role: p.role, starter: p.starter, minutes: p.minutes ?? null, sub_in: p.sub_in ?? null,
  sub_out: p.sub_out ?? null, pos: p.pos ?? "", slot_x: p.slot_x ?? null, slot_y: p.slot_y ?? null,
});

const SOURCE_BADGE: Record<LabelRow["source"], ReactNode> = {
  saved: <span className="badge ok">salvato</span>,
  auto: <span className="badge">proposto</span>,
  guess: <span className="badge warn">da confermare</span>,
  none: <span className="badge">non riconosciuta</span>,
  chosen: <span className="badge ok">scelto</span>,
};

function MappingDialog({ project, file, onClose, onDone }: DialogProps) {
  const [book, setBook] = useState(() => buildCodebook());
  const [saved, setSaved] = useState<SportscodeSettings | null>(null);
  const [players, setPlayers] = useState<Player[]>([]);
  const [espn, setEspn] = useState<MatchEvent[]>([]);
  const [rows, setRows] = useState<CodeRow[]>([]);
  // Label-level files: the rows only say who has the ball, the phases are labels.
  const [mode, setMode] = useState<"codes" | "labels">("codes");
  const [sides, setSides] = useState<SideRow[]>([]);
  const [labels, setLabels] = useState<LabelRow[]>([]);
  const [options, setOptions] = useState<LabelOptions>({ multi: "primary" });
  const [addPlayers, setAddPlayers] = useState(false);
  const [openKinds, setOpenKinds] = useState<Record<SportscodeLabelKind, boolean>>({ phase: true, outcome: true, note: true, player: false, ignore: false });
  const [touched, setTouched] = useState(false);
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
      setMode(fileShape(file, map));
      setSides(sideRows(file, b, map));
      setLabels(labelRows(file, b, map, names, list, analysed));
      setOptions(labelOptions(map));
    });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.espn_event, file, names, analysed]);

  const video = project.videos.find((v) => v.id === videoId);
  const codeGroups = useMemo(() => codeOptions(book), [book]);
  const phaseGroups = useMemo(
    () => codeGroups.map((g) => ({ ...g, codes: g.codes.filter((c) => c.kind === "moment" && c.moment !== "gioco_fermo") })).filter((g) => g.codes.length),
    [codeGroups],
  );
  const offsetValue = Number(offset.replace(",", "."));
  const offsetOk = offset.trim() !== "" && Number.isFinite(offsetValue);
  const byLabels = mode === "labels";

  const placed = useMemo(() => placeMatchEvents(espn, project.videos).filter((e) => e.videoId === videoId), [espn, project.videos, videoId]);
  const marks = useMemo(() => (byLabels ? [] : shotMarks(file, rows, book)), [byLabels, file, rows, book]);
  const newPlayers = useMemo(() => playersToAdd(labels, players, analysed), [labels, players, analysed]);
  const preview = useMemo(() => {
    if (!offsetOk) return null;
    const ctx = { videoId, offset: offsetValue, duration: video?.duration ?? 0, analysed, book, players, names, file: file.file };
    if (!byLabels) return instanceTags(file, rows, ctx);
    return labelTags(file, sides, labels, options, { ...ctx, players: addPlayers ? [...players, ...newPlayers] : players });
  }, [file, rows, byLabels, sides, labels, options, addPlayers, newPlayers, videoId, offsetOk, offsetValue, video?.duration, analysed, book, players, names]);
  const detail = byLabels ? (preview as LabelImportResult | null) : null;

  const setTarget = (key: string, patch: Partial<NonNullable<CodeRow["target"]>> | "ignore" | "none") => {
    setTouched(true);
    setRows((list) =>
      list.map((r) => {
        if (r.key !== key) return r;
        if (patch === "ignore") return { ...r, target: { ignore: true } };
        if (patch === "none") return { ...r, target: null };
        return { ...r, target: { team: r.target?.team ?? "us", ...(r.target?.ignore ? {} : r.target), ...patch, ignore: undefined } };
      }),
    );
  };
  const setLabel = (key: string, target: SportscodeLabelTarget) => {
    setTouched(true);
    setLabels((list) => list.map((r) => (r.key === key ? { ...r, target, source: "chosen" } : r)));
    // The row moves to the group of its new kind: that group opens, so it does not seem gone.
    setOpenKinds((o) => (o[target.kind] ? o : { ...o, [target.kind]: true }));
  };
  const setKind = (r: LabelRow, kind: SportscodeLabelKind) => {
    if (kind === r.target.kind) return;
    if (kind === "phase") setLabel(r.key, { kind });
    else if (kind === "outcome") setLabel(r.key, { kind, outcome: "tiro", team: "us" });
    else setLabel(r.key, { kind });
  };
  const setSide = (key: string, patch: Partial<SideRow>) => {
    setTouched(true);
    setSides((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  };
  const swapSides = () => {
    setTouched(true);
    setSides((list) => list.map((s) => ({ ...s, ball: s.ball === "us" ? "them" : "us" })));
  };

  const mapping = () => (byLabels ? savedLabelMapping(saved ?? {}, sides, labels, options) : savedMapping(saved ?? {}, rows));

  const run = async () => {
    if (!preview || !video || !saved) return;
    setBusy(true);
    setError("");
    try {
      await api.saveSportscodeMap(mapping());
      let tags = preview.tags;
      let added = 0;
      if (byLabels && addPlayers && newPlayers.length) {
        // The roster as it is now, plus the surnames of the file that are not in it: nothing already there is touched.
        const fresh = await api.listPlayers(project.id);
        const toAdd = playersToAdd(labels, fresh, analysed);
        if (toAdd.length) {
          const own = fresh.filter((p) => p.team === analysed);
          const after = await api.savePlayers(project.id, analysed, [...own, ...toAdd].map(rosterEntry));
          added = toAdd.length;
          tags = labelTags(file, sides, labels, options, {
            videoId, offset: offsetValue, duration: video.duration ?? 0, analysed, book, players: after, names, file: file.file,
          }).tags;
        }
      }
      const events = await api.listEvents(project.id);
      const same = skipSame ? new Set(coincidentTags(events, video.id, tags).map((t) => t.id)) : new Set<string>();
      const ops = importOps(events, video.id, tags.filter((t) => !same.has(t.id)), file.file);
      await api.applyEvents(project.id, { upsert: ops.upsert, delete: ops.delete });
      onDone({ skipped: same.size, tags: ops.upsert.length, kept: ops.kept, replaced: ops.replaced, video: `${PART_LABELS[video.part]} · ${video.file_name}`, players: added });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  };

  // Closing with choices made: they can be kept for the next file without importing now.
  const saveOnly = async () => {
    try {
      await api.saveSportscodeMap(mapping());
      notify("Abbinamenti di Sportscode salvati per le prossime gare.", { tone: "ok" });
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };
  const guard = useCloseGuard(touched && !busy, onClose, saveOnly, !!saved);

  const toMap = byLabels ? labels.filter((r) => r.target.kind === "phase" && !r.target.code).length : rows.filter((r) => !r.target).length;
  const toConfirm = byLabels ? labels.filter((r) => r.source === "guess" && r.target.kind !== "player").length : 0;
  const same = useMemo(() => (preview ? coincidentTags(existing, videoId, preview.tags).length : 0), [existing, videoId, preview]);
  // Clips already accepted or rejected from a Sportscode file are not proposed again (importOps): said before importing.
  const decided = useMemo(() => (preview ? importOps(existing, videoId, preview.tags, file.file).kept : 0), [existing, videoId, preview, file.file]);
  const toImport = preview ? preview.tags.length - (skipSame ? same : 0) - decided : 0;
  const footer = (
    <>
      <span className="muted sc-summary">
        {preview ? `${toImport} ${byLabels && options.multi === "each" ? "tag" : "clip"} diventano proposte` : "Spostamento non valido"}
        {preview && same && skipSame ? ` · ${same} uguali a tag già confermati, non importate` : ""}
        {decided ? ` · ${decided} già accettate o scartate, non riproposte` : ""}
        {preview?.unmapped ? ` · ${preview.unmapped} da abbinare, non importate` : ""}
        {preview?.ignored ? ` · ${preview.ignored} ignorate` : ""}
        {detail?.noPhaseSkipped ? ` · ${detail.noPhaseSkipped} senza fase, non importate` : ""}
        {preview?.dropped ? ` · ${preview.dropped} fuori dal video o troppo brevi` : ""}
      </span>
      <button className="btn" onClick={guard.requestClose}>
        Annulla
      </button>
      <button className="btn primary" onClick={() => void run()} disabled={busy || !toImport || !saved}>
        {busy ? "Importazione…" : "Importa come proposte"}
      </button>
    </>
  );

  const usName = teamName(analysed);
  const themName = teamName(other(analysed));
  const ballOf = (xml: string) => sides.find((s) => s.xml === xml)?.ball ?? "us";
  /** How the phase of a label reads, on the row where it is most often. */
  const reads = (r: LabelRow) => {
    const main = Object.entries(r.byCode).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    return phaseName(r.target.code ? book.byId.get(r.target.code) : undefined, ballOf(main));
  };
  const rosterName = (r: LabelRow) => {
    const p = players.find((x) => x.id === r.playerId);
    return p ? `${p.number ?? ""} ${p.name}`.trim() : "";
  };
  const playerRows = labels.filter((r) => r.target.kind === "player");
  const inRoster = playerRows.filter((r) => r.playerId).length;
  const merged = useMemo(() => mergedPhases(labels), [labels]);

  const labelRow = (r: LabelRow) => (
    <div key={r.key} className={`sc-lrow${r.source === "guess" && r.target.kind !== "player" ? " to-confirm" : ""}`} role="row">
      <span className="sc-code" role="cell" title={r.text}>{r.text}</span>
      <span role="cell" className="mono">{r.count}</span>
      <span role="cell" className="sc-with muted" title={Object.entries(r.byCode).map(([c, n]) => `${c}: ${n}`).join(" · ")}>
        {r.target.kind === "phase" || !r.with.length
          ? Object.entries(r.byCode).map(([c, n]) => `${c} ${n}`).join(" · ")
          : `con ${r.with.join(", ")}`}
      </span>
      <span role="cell">
        <select className="select" aria-label={`Tipo di ${r.text}`} value={r.target.kind} onChange={(e) => setKind(r, e.target.value as SportscodeLabelKind)}>
          {LABEL_KINDS.map((k) => (
            <option key={k.id} value={k.id}>{k.name}</option>
          ))}
        </select>
      </span>
      <span role="cell">
        {r.target.kind === "phase" && (
          <select
            className="select"
            aria-label={`Codice per ${r.text}`}
            value={r.target.code ?? ""}
            onChange={(e) => setLabel(r.key, { kind: "phase", ...(e.target.value ? { code: e.target.value } : {}) })}
          >
            <option value="">— da abbinare —</option>
            {phaseGroups.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.codes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        {r.target.kind === "outcome" && (
          <select
            className="select"
            aria-label={`Esito per ${r.text}`}
            value={`${r.target.outcome}:${r.target.team}`}
            onChange={(e) => {
              const [outcome, team] = e.target.value.split(":");
              setLabel(r.key, { kind: "outcome", outcome, team: team as "us" | "them" });
            }}
          >
            {OUTCOMES.flatMap((o) => (["us", "them"] as const).map((t) => (
              <option key={`${o.id}:${t}`} value={`${o.id}:${t}`}>{o[t]}</option>
            )))}
          </select>
        )}
        {r.target.kind === "player" && <span className="muted">{r.playerId ? `nella rosa: ${rosterName(r)}` : `non nella rosa di ${usName}`}</span>}
        {r.target.kind === "note" && <span className="muted">resta scritta nella nota del tag</span>}
        {r.target.kind === "ignore" && <span className="muted">non importata</span>}
      </span>
      <span role="cell" className="sc-reads">
        {r.target.kind === "phase" && !r.target.code ? (
          <span className="badge warn">da abbinare</span>
        ) : (
          <>
            {r.target.kind === "phase" && <span className="sc-reads-name">{reads(r)}</span>}
            {SOURCE_BADGE[r.source]}
          </>
        )}
      </span>
    </div>
  );

  return (
    <Dialog title={`Tag da Sportscode${file.file ? ` · ${file.file}` : ""}`} onClose={guard.requestClose} footer={footer} wide>
      {guard.prompt}
      {byLabels ? (
        <div className="sc-sides">
          <p className="muted">
            {file.instances.length} clip in {sides.length} righe{file.skipped ? ` (${file.skipped} clip senza codice o tempi, saltate)` : ""}: in questo
            file le righe dicono solo chi ha la palla e la fase è scritta nelle etichette, insieme a giocatori ed esiti. Squadra analizzata:{" "}
            <strong>{usName}</strong>.
          </p>
          {sides.map((s) => (
            <div key={s.key} className="sc-side">
              <span className="sc-code">
                <i className="sc-swatch" style={s.color ? { background: s.color } : undefined} />
                <strong>{s.xml}</strong>
                <span className="muted mono">{s.count}</span>
              </span>
              <span>= {s.ball === "us" ? <><strong>{usName}</strong> in possesso</> : <><strong>{usName}</strong> non in possesso (palla a {themName})</>}</span>
              <label className="sc-side-fallback">
                <span className="muted">Clip senza fase:</span>
                <select className="select" aria-label={`Clip di ${s.xml} senza fase`} value={s.fallback} onChange={(e) => setSide(s.key, { fallback: e.target.value })}>
                  <option value="">non importarle</option>
                  {phaseGroups.map((g) => (
                    <optgroup key={g.group} label={g.group}>
                      {g.codes.map((c) => (
                        <option key={c.id} value={c.id}>{phaseName(c, s.ball)}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            </div>
          ))}
          <div className="sc-side-actions">
            <button className="btn sm" onClick={swapSides} title="Se nel tuo file le righe sono riferite all'avversario">
              Scambia il significato delle righe
            </button>
            <button className="btn sm ghost bordered" onClick={() => setMode("codes")}>
              Abbina le righe come codici
            </button>
          </div>
        </div>
      ) : (
        <p className="muted">
          {file.instances.length} clip, {rows.length} codici{file.skipped ? ` (${file.skipped} clip senza codice o tempi, saltate)` : ""}. Abbina ogni
          codice alla pulsantiera e a chi lo fa: gli abbinamenti restano salvati per le prossime gare. Squadra analizzata:{" "}
          <strong>{usName}</strong>.
          {rows.length <= 4 && labels.length > 0 && (
            <>
              {" "}
              <button className="btn sm ghost bordered" onClick={() => setMode("labels")}>
                Le fasi sono nelle etichette
              </button>
            </>
          )}
        </p>
      )}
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
        {!byLabels && (
          <button
            className="btn sm"
            disabled={!marks.length || !placed.length}
            title={!placed.length ? "Servono la partita ESPN collegata e il calcio d'inizio segnato su questo video" : !marks.length ? "Nessun codice abbinato a Tiro o Gol" : ""}
            onClick={() => setFound(findOffset(marks, placed) ?? "none")}
          >
            Calcola da tiri e gol ESPN
          </button>
        )}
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
          <span className="warn-icon">
            <b>{same} clip coincidono con tag già confermati</b> su questo video (stesso codice, stessa squadra, stessi tempi): importandole
            avresti dei doppioni tra le proposte.
          </span>
          <label className="sc-same-check">
            <input type="checkbox" checked={skipSame} onChange={(e) => setSkipSame(e.target.checked)} />
            Non importare quelle che coincidono
          </label>
        </div>
      )}
      {toMap > 0 && (
        <div className="notice">
          {byLabels
            ? `${toMap} fasi da abbinare: le clip che hanno solo quelle non vengono importate finché non scegli un codice (o un altro tipo).`
            : `${toMap} codici da abbinare: le loro clip non vengono importate finché non scegli un codice (o Ignora).`}
        </div>
      )}
      {!byLabels && (
        <div className="sc-table" role="table" aria-label="Abbinamento dei codici">
          <div className="sc-row sc-row-head" role="row">
            <span role="columnheader">Codice Sportscode</span>
            <span role="columnheader">Clip</span>
            <span role="columnheader">Codice Trama Match</span>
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
                  {codeGroups.map((g) => (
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
                  <option value="us">Noi ({usName})</option>
                  <option value="them">Avversari ({themName})</option>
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
      )}
      {byLabels && (
        <div className="sc-labels" role="table" aria-label="Abbinamento delle etichette">
          <div className="sc-lrow sc-row-head" role="row">
            <span role="columnheader">Etichetta</span>
            <span role="columnheader">Clip</span>
            <span role="columnheader">Dove compare</span>
            <span role="columnheader">Tipo</span>
            <span role="columnheader">Diventa</span>
            <span role="columnheader">Si legge</span>
          </div>
          {LABEL_KINDS.map((k) => {
            const list = labels.filter((r) => r.target.kind === k.id).sort((a, b) => b.count - a.count);
            if (!list.length) return null;
            const pending = list.filter((r) => r.source === "guess" && k.id !== "player").length;
            return (
              <details key={k.id} className="sc-kind" open={openKinds[k.id]} onToggle={(e) => {
                const open = e.currentTarget.open;
                setOpenKinds((o) => (o[k.id] === open ? o : { ...o, [k.id]: open }));
              }}>
                <summary>
                  <strong>{k.plural}</strong> <span className="muted mono">{list.length}</span>
                  {pending > 0 && <span className="badge warn">{pending} da confermare</span>}
                  {k.id === "player" && <span className="muted"> · {inRoster} nella rosa{newPlayers.length ? `, ${newPlayers.length} no` : ""}</span>}
                  {!openKinds[k.id] && <span className="muted sc-kind-names"> · {list.slice(0, 8).map((r) => r.text).join(", ")}{list.length > 8 ? "…" : ""}</span>}
                </summary>
                {list.map(labelRow)}
              </details>
            );
          })}
        </div>
      )}
      {byLabels && detail && (
        <div className="sc-result" role="status" aria-label="Cosa verrà creato">
          <div>
            <strong>{detail.tags.length} proposte</strong>
            {detail.byCode.length > 0 && <>: {detail.byCode.map((c) => `${c.name} ${c.count}`).join(" · ")}</>}
          </div>
          {toConfirm > 0 && (
            <div>
              <span className="badge warn">da confermare</span> {toConfirm} abbinamenti sono proposte dal nome più vicino: controllali nelle righe evidenziate,
              restano salvati per le prossime gare.
            </div>
          )}
          {merged.length > 0 && (
            <div className="muted">
              Sullo stesso codice (nell'ordine per importanza stanno in una lista sola):{" "}
              {merged.map((m) => `${m.labels.map((l) => `«${l}»`).join(" + ")} → ${book.byId.get(m.code)?.name ?? m.code}`).join(" · ")}.
            </div>
          )}
          {playerRows.length > 0 && (
            <div className="sc-result-players">
              <span>
                Giocatori: {playerRows.length} cognomi, {inRoster} nella rosa di {usName}.
                {newPlayers.length > 0 && !addPlayers && " Quelli che mancano restano scritti nella nota del tag."}
              </span>
              {newPlayers.length > 0 && (
                <label className="sc-same-check">
                  <input type="checkbox" checked={addPlayers} onChange={(e) => setAddPlayers(e.target.checked)} />
                  Aggiungi {newPlayers.length} giocatori alla rosa di {usName} (solo il cognome, senza numero)
                </label>
              )}
            </div>
          )}
          <div className="muted">
            {detail.outcomes > 0 && `${detail.outcomes} esiti scritti nel descrittore Esito della clip (contano nell'ordine per importanza). `}
            {detail.outcomesInNote > 0 && `${detail.outcomesInNote} esiti della squadra senza palla restano nella nota. `}
            {detail.notes > 0 && `${detail.notes} tag con una nota. `}
            {detail.noPhaseTagged > 0 && `${detail.noPhaseTagged} clip senza fase importate col codice generico della riga. `}
            {detail.noPhaseSkipped > 0 && `${detail.noPhaseSkipped} clip senza fase non importate. `}
          </div>
          {detail.multi > 0 && (
            <fieldset className="sc-multi">
              <legend>{detail.multi} clip hanno più di una fase</legend>
              <label className="sc-same-check">
                <input type="radio" name="sc-multi" checked={options.multi === "primary"} onChange={() => { setTouched(true); setOptions({ multi: "primary" }); }} />
                Un tag per clip: la prima fase scritta che è del lato della riga (fasi di possesso su Possesso, di non possesso su NonPossesso); le altre
                nella nota («anche: …»)
              </label>
              <label className="sc-same-check">
                <input type="radio" name="sc-multi" checked={options.multi === "each"} onChange={() => { setTouched(true); setOptions({ multi: "each" }); }} />
                Un tag per ogni fase, con gli stessi tempi
              </label>
            </fieldset>
          )}
        </div>
      )}
      <p className="muted external-help">
        {byLabels
          ? "Le clip tengono inizio e fine di Sportscode, anche se si sovrappongono; il testo libero della clip va nella nota. Gli abbinamenti restano salvati: la prossima gara con le stesse etichette si abbina da sola. Importare di nuovo lo stesso file sostituisce le proposte non ancora riviste."
          : "Le etichette con lo stesso nome dei descrittori diventano descrittori; i numeri di maglia (gruppo Giocatore) diventano giocatori; le altre vanno nella nota del tag. Le clip tengono inizio e fine di Sportscode, anche se si sovrappongono. Importare di nuovo lo stesso file sostituisce le proposte non ancora riviste."}
      </p>
      {error && <div className="notice error">{error}</div>}
    </Dialog>
  );
}
