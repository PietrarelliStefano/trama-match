import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Icon } from "../components/Icon";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { ClaudeStatus, MatchSheet, Project, ProjectSummary, ReportDoc, ReportMatch, ReportSection, SetPieceDoc, SetPieceItem, SquadRow } from "../api/types";
import { blocks as buildBlocks, COMMENT_BLOCKS, dateIt, facts, score, type ComposeInput, type ReportImages } from "./compose";
import type { Computed } from "./compute";
import { probableXI, playerLine } from "./formations";
import { LineupsEditor } from "./LineupsEditor";
import { MomentsEditor } from "./MomentsEditor";
import { ClipsEditor } from "./ClipsEditor";
import { clipCards, orphanKeys } from "./clips";
import { useClipMontages } from "./useClipMontages";
import { withLogo, withLook, type MontageLook } from "./look";
import { keepEdited, sheetFromRoster } from "./sheets";
import { logoData, reportImages } from "./images";
import { safeComputed, safeOnly, safeSetPieces } from "./safe";
import { dayAfter, findProject, matchesFromProjects, sideOf } from "./inputs";
import { DEFAULT_SPLIT, MIN_FORM, MIN_PREVIEW, NARROW_WIDTH, PANEL_WIDTH, panelWidthAt, splitAt } from "./layout";
import { autoName, isAutoName, withAutoName } from "./listing";
import { mergeSquad, seasonOf } from "./model";
import { sameTeam as sameName } from "./names";
import type { Target } from "./pageMap";
import { PagedPreview, pdfTexts } from "./PagedPreview";
import { EDITOR_SECTIONS, missingAdvice, neighbour, sectionStatuses, STATE_LABEL, type EditorSection, type SectionStatus } from "./sections";
import { defaultSetPieces } from "./setPieces";
import { SetPieceColumn, SetPieceItemEditor, type SetPieceChange } from "./SetPieceEditor";
import { panelKey, panelOf, sectionBlocks, sectionPanel, type BlockPanel } from "./blockPanel";
import { notify } from "../lib/notify";
import { SquadEditor, type SquadChange } from "./SquadEditor";
import type { WorkerIn, WorkerOut } from "./report.worker";
import { DateField } from "../components/DateField";
import { Autosave } from "../lib/autosave";
import { useCommands } from "../lib/useCommands";
import { FORMATIONS } from "../editor/lineupCard";
import { Select } from "../components/Select";

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
const today = () => new Date().toISOString().slice(0, 10);

const read = (key: string) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const write = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* private window: not remembered */ }
};
const SPLIT_KEY = "trama-match.report.split";
const HIDDEN_KEY = "trama-match.report.previewHidden";
const PANEL_KEY = "trama-match.report.panelWidth";

interface EditorProps {
  initial: ReportDoc;
  project: Project;
  onSaved: () => void;
  isDeleted: (id: string) => boolean;
  onBack: () => void;
}

/** The report worker: one at a time, the latest request wins. */
function useReportWorker() {
  const worker = useRef<Worker | null>(null);
  const seq = useRef(0);
  useEffect(() => () => worker.current?.terminate(), []);
  return useCallback((matches: WorkerIn["matches"]): Promise<Computed> => {
    if (!worker.current) worker.current = new Worker(new URL("./report.worker.ts", import.meta.url), { type: "module" });
    const id = ++seq.current;
    const w = worker.current;
    return new Promise((resolve, reject) => {
      const onMessage = ({ data }: MessageEvent<WorkerOut>) => {
        if (data.id !== id) return;
        w.removeEventListener("message", onMessage);
        if (data.ok) resolve(data.result);
        else reject(new Error(data.error));
      };
      w.addEventListener("message", onMessage);
      w.postMessage({ id, matches } satisfies WorkerIn);
    });
  }, []);
}

/** True while the window is too narrow for the form and the preview side by side. */
function useNarrow(): boolean {
  const query = `(max-width: ${NARROW_WIDTH - 1}px)`;
  const [narrow, setNarrow] = useState(() => typeof matchMedia !== "undefined" && matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return narrow;
}

type Patch = (p: Partial<ReportDoc> | ((d: ReportDoc) => Partial<ReportDoc>)) => void;

export function ReportEditor({ initial, project, onSaved, isDeleted, onBack }: EditorProps) {
  // A report still carrying the old automatic name reads like the new ones as soon as it is opened.
  const [doc, setDoc] = useState<ReportDoc>(() => (isAutoName(initial.name, initial.team, initial.next) ? { ...initial, name: autoName(initial.team, initial.next) } : initial));
  const [saved, setSaved] = useState(true);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [computed, setComputed] = useState<Computed | null>(null);
  const [computing, setComputing] = useState(false);
  const [images, setImages] = useState<ReportImages>({});
  const [espnLeagues, setEspnLeagues] = useState<{ id: string; name: string }[]>([]);
  // One part of the report open at a time; the preview follows it, and a click on a page comes back here.
  const [section, setSection] = useState<EditorSection>(() => (initial.matches.length || initial.squad?.length ? "cover" : "setup"));
  // A7: what the panel beside the preview shows (a block, a section's list, or «Tutti i campi»).
  const [panel, setPanel] = useState<BlockPanel>(() => sectionPanel(initial.matches.length || initial.squad?.length ? "cover" : "setup"));
  const [panelPx, setPanelPx] = useState(() => Number(read(PANEL_KEY)) || PANEL_WIDTH);
  const [follow, setFollow] = useState(0);
  const [focus, setFocus] = useState<{ field?: string; n: number } | null>(null);
  const [split, setSplit] = useState(() => Number(read(SPLIT_KEY)) || DEFAULT_SPLIT);
  const [hidden, setHidden] = useState(() => read(HIDDEN_KEY) === "1");
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const narrow = useNarrow();
  const first = useRef(true);
  const savedCallback = useRef(onSaved);
  savedCallback.current = onSaved;
  const compute = useReportWorker();
  const formRef = useRef<HTMLDivElement>(null);
  const hasDataRef = useRef(false);
  const paneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.listProjects().then(setProjects).catch(() => undefined);
    api.espnLeagues().then(setEspnLeagues).catch(() => undefined);
    api.claudeStatus().then(setClaude).catch(() => undefined);
  }, []);

  // Autosave: shortly after the last change, and at once when the editor goes away.
  const alive = useRef(true);
  const deletedRef = useRef(isDeleted);
  deletedRef.current = isDeleted;
  const [autosave] = useState(() => new Autosave<ReportDoc>(
    (d) => api.saveReport(d),
    700,
    () => {
      if (alive.current && !autosave.dirty) setSaved(true);
      savedCallback.current();
    },
    (e) => alive.current && setError(errorText(e)),
  ));
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSaved(false);
    autosave.change(doc);
  }, [doc, autosave]);
  useEffect(() => {
    alive.current = true;
    const onHide = () => void autosave.flush();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      alive.current = false;
      if (deletedRef.current(initial.id)) autosave.discard();
      else void autosave.flush();
    };
  }, [autosave, initial.id]);

  // Every change goes through here: the callbacks handed to the fields never change, so a keystroke draws
  // again only the field it was typed in (and the name follows team and next match while it is the automatic one).
  const patch: Patch = useCallback((p) => setDoc((d) => withAutoName(d, { ...d, ...(typeof p === "function" ? p(d) : p) })), []);
  const setComment = useCallback((id: string, text: string) => patch((d) => ({ comments: { ...d.comments, [id]: text } })), [patch]);
  const changeSquad: SquadChange = useCallback((change) => patch((d) => ({ squad: change(d.squad ?? []) })), [patch]);

  const changeMatch = useCallback((index: number, change: (m: ReportMatch) => ReportMatch) =>
    patch((d) => ({ matches: d.matches.map((m, k) => (k === index ? change(m) : m)) })), [patch]);

  // Everything derived from the document (maps, pictures, states, preview) follows a moment later: typing comes first.
  const slow = useDeferredValue(doc);

  // Linked matches → maps, shapes, figures and set plays (worker).
  const linked = doc.matches.filter((m) => m.project_id && m.side);
  const linkKey = linked.map((m) => `${m.project_id}:${m.side}:${m.sheet ? sheetKey(m.sheet) : 0}`).join(",");
  useEffect(() => {
    let live = true;
    if (!linked.length) {
      setComputed(null);
      return;
    }
    setComputing(true);
    compute(linked.map((m) => ({ project_id: m.project_id!, side: m.side!, sheet: m.sheet ?? null })))
      .then((r) => live && setComputed(r))
      .catch((e) => live && setError(`Calcolo delle mappe non riuscito: ${errorText(e)}`))
      .finally(() => live && setComputing(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey, compute]);

  // A linked match without ESPN's sheet: the line-up of its own roster (Prepara › Partita e rose), read once per match.
  const rosterRead = useRef(new Set<string>());
  const lacking = linked.filter((m) => !m.sheet).map((m) => `${m.project_id}:${m.side}`).join(",");
  useEffect(() => {
    for (const key of lacking.split(",").filter(Boolean)) {
      if (rosterRead.current.has(key)) continue;
      rosterRead.current.add(key);
      const [id, side] = key.split(":") as [string, "home" | "away"];
      Promise.all([api.getProject(id), api.listPlayers(id)])
        .then(([p, players]) => {
          const sheet = sheetFromRoster(p, players, side);
          if (sheet && alive.current) patch((d) => ({ matches: d.matches.map((m) => (m.project_id === id && m.side === side && !m.sheet ? { ...m, sheet } : m)) }));
        })
        .catch(() => rosterRead.current.delete(key));   // tried again when the matches change
    }
  }, [lacking, patch]);

  // What is shown when the analyst has not edited it: the probable formation and the set pieces from the data.
  const sheets = useMemo(() => slow.matches.flatMap((m) => (m.sheet ? [{ ...m.sheet, side: m.side ?? m.sheet.side }] : [])), [slow.matches]);
  const autoXI = useMemo(() => probableXI(sheets, slow.squad ?? [], slow.overview?.formation ?? ""), [sheets, slow.squad, slow.overview?.formation]);
  const autoSetPieces: SetPieceDoc = useMemo(() => defaultSetPieces(computed?.setPlays ?? { plays: [], tags: [] }, slow.squad ?? [], sheets), [computed, slow.squad, sheets]);
  // R1 «Solo dati sicuri»: what may be printed, from what was computed and from the set pieces.
  const shown = useMemo(() => safeComputed(slow, computed), [slow.safe_only, computed]); // eslint-disable-line react-hooks/exhaustive-deps
  const setPieces = safeSetPieces(doc, doc.set_pieces ?? autoSetPieces);
  const shownSetPieces = useMemo(() => safeSetPieces(slow, slow.set_pieces ?? autoSetPieces), [slow, autoSetPieces]);
  // R2/R3: the montages explained in «Le clip del video»; the report takes colour and crest from the first one.
  const clipMontages = useClipMontages(doc.clip_links ?? []);
  const look = clipMontages.montages[0]?.look ?? null;
  const view: ReportDoc = useMemo(() => withLook({
    ...slow,
    overview: {
      ...slow.overview!,
      formation: slow.overview?.formation || autoXI?.formation || "",
      slots: slow.overview?.slots ?? autoXI?.slots ?? null,
    },
  }, look), [slow, autoXI, look]);

  const autoRef = useRef(autoSetPieces);
  autoRef.current = autoSetPieces;
  const changeSetPiece: SetPieceChange = useCallback((side, id, change) => patch((d) => {
    const base = d.set_pieces ?? autoRef.current;
    return { set_pieces: { ...base, [side]: base[side].map((it: SetPieceItem) => (it.id === id ? change(it) : it)) } };
  }), [patch]);

  // Pictures: redrawn a moment after the last change.
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      imagesWithLook(view, shown, look).then((im) => live && setImages(im)).catch((e) => live && setError(errorText(e)));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [view, shown, look]);

  // R2: the cards of the linked montages, numbered as in the video.
  const clipSections = useMemo(() => clipMontages.montages.map((m) => ({ montage: m, cards: clipCards(m, slow) })),
    [clipMontages.montages, slow.clip_notes, slow.clip_images]); // eslint-disable-line react-hooks/exhaustive-deps
  const cards = useMemo(() => clipSections.flatMap((c) => c.cards), [clipSections]);
  const orphans = useMemo(() => orphanKeys(slow, cards, clipMontages.montages.map((m) => m.sequenceId)), [slow, cards, clipMontages.montages]);
  const fromEngine = useCallback((fresh: ReportDoc) => patch({ clip_notes: fresh.clip_notes, clip_images: fresh.clip_images }), [patch]);

  const day = useMemo(today, []);
  const input: ComposeInput = useMemo(() => ({ doc: view, computed: shown, images, setPieces: shownSetPieces, today: day, clips: clipSections, look }), [view, shown, images, shownSetPieces, day, clipSections, look]);
  const statuses = useMemo(() => sectionStatuses({ doc: slow, computed: shown, setPieces: shownSetPieces, clips: clipMontages.loading ? null : cards }), [slow, shown, shownSetPieces, clipMontages.loading, cards]);

  const link = (matches: ReportMatch[]) =>
    matches.map((m) => {
      const found = m.project_id ? null : findProject(m, doc.team, projects);
      return found ? { ...m, project_id: found.id, side: found.side } : m;
    });

  const loadEspn = async () => {
    if (!doc.espn_league || !doc.team.trim()) return;
    setBusy("espn");
    setError("");
    const before = doc.until ? dayAfter(doc.until) : undefined;
    try {
      const [form, squad] = await Promise.all([
        api.teamForm(doc.espn_league, doc.team.trim(), before),
        api.teamSquad(doc.espn_league, doc.team.trim(), before).catch((e) => {
          setError(`Rosa non caricata: ${errorText(e)}`);
          return null;
        }),
      ]);
      if (!form.matches.length) setError(`Nessuna partita giocata di ${form.team} in ${form.league_name}${doc.until ? ` fino al ${dateIt(doc.until)}` : ""}.`);
      patch((d) => {
        const p: Partial<ReportDoc> = {
          matches: link(keepEdited(form.matches, d.matches)), warnings: [...form.warnings, ...(squad?.warnings ?? [])], sources: form.sources,
          league: form.league_name, logo: form.logo || squad?.logo, players: form.players, formations: form.formations, formation: form.formation, source_team: "",
        };
        if (squad) {
          p.squad = mergeSquad(d.squad ?? [], squad.players);
          p.squad_info = { coach: squad.coach, color: squad.color, season_matches: squad.season_matches, sources: squad.sources, warnings: squad.warnings };
          p.next = squad.next;
          p.cover = { ...d.cover!, season: d.cover?.season || seasonOf(squad.next?.date || d.until || today()) };
          const injured = squad.players.filter((x) => x.injured).map((x) => `${x.name} (${x.injured})`).join(", ");
          if (injured && !d.overview?.injured) p.overview = { ...d.overview!, injured };
        }
        return p;
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const teamProjects = projects.filter((p) => sideOf(p, doc.team));

  const writeComments = async () => {
    setBusy("claude");
    setError("");
    try {
      const out = (await api.reportSummary(doc.id, facts(view, shown))) as unknown as Record<string, unknown>;
      patch((d) => {
        const comments = { ...(d.comments ?? {}) };
        for (const b of COMMENT_BLOCKS) {
          const text = out[b.id];
          if (typeof text === "string" && text.trim() && !comments[b.id]?.trim()) comments[b.id] = text.trim();
        }
        return { comments, summary_at: new Date().toISOString() };
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  /** A7: Claude writes one comment only; over a text, «Annulla» in the notice puts the old one back. */
  const writeOne = async (id: string) => {
    setBusy(`claude:${id}`);
    setError("");
    const before = doc.comments?.[id] ?? "";
    try {
      const out = (await api.reportSummary(doc.id, facts(view, shown), [id])) as unknown as Record<string, unknown>;
      const text = typeof out[id] === "string" ? (out[id] as string).trim() : "";
      if (!text) {
        notify("Claude non ha trovato abbastanza dati per questo commento.");
        return;
      }
      patch((d) => ({ comments: { ...d.comments, [id]: text }, summary_at: new Date().toISOString() }));
      if (before.trim()) notify("Commento riscritto da Claude", { action: { label: "Annulla", run: () => patch((d) => ({ comments: { ...d.comments, [id]: before } })) } });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const exportPdf = async () => {
    setBusy("pdf");
    setError("");
    try {
      // The pictures of the current state, drawn now (the preview may still be waiting for its redraw).
      const full: ReportDoc = withLook({ ...doc, overview: { ...doc.overview!, formation: doc.overview?.formation || autoXI?.formation || "", slots: doc.overview?.slots ?? autoXI?.slots ?? null } }, look);
      const safeData = safeComputed(full, computed);
      const im = await imagesWithLook(full, safeData, look);
      const clips = clipMontages.montages.map((m) => ({ montage: m, cards: clipCards(m, full) }));
      const final = buildBlocks({ doc: full, computed: safeData, images: im, setPieces, today: today(), clips, look });
      const file = `Team Report ${doc.team} ${today()}.pdf`;
      const blob = await api.reportPdf(doc.id, { blocks: final, ...pdfTexts(doc.team), file_name: file });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  useCommands({ "report:pdf": () => { if (hasDataRef.current && busy !== "pdf") void exportPdf(); } });

  // Index → the preview goes to that part. A page of the preview → the form opens the part, on the field clicked.
  const open = useCallback((id: EditorSection) => {
    setSection(id);
    setPanel(sectionPanel(id));
    setFollow((n) => n + 1);
    setFocus((f) => ({ n: (f?.n ?? 0) + 1 }));
  }, []);
  /** A block chosen from a section's list (or clicked): its fields, focused. */
  const choose = useCallback((p: BlockPanel, field?: string) => {
    setSection(p.section);
    // The same block again keeps the panel as it is: what is being written stays.
    setPanel((old) => (panelKey(old) === panelKey(p) ? old : p));
    setFocus((f) => ({ field, n: (f?.n ?? 0) + 1 }));
  }, []);
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  const onPick = useCallback((t: Target) => {
    if (narrowRef.current) setTab("edit");
    choose(panelOf(t), t.field);
  }, [choose]);
  useEffect(() => {
    if (!focus) return;
    const form = formRef.current;
    if (!form) return;
    const frame = requestAnimationFrame(() => {
      if (!focus.field) {
        form.scrollTop = 0;
        return;
      }
      const at = form.querySelector<HTMLElement>(`[data-field="${focus.field.replace(/"/g, "")}"]`);
      if (!at) return;
      const control = at.matches("input, textarea, select") ? at : at.querySelector<HTMLElement>("input:not([type=checkbox]), textarea, select") ?? at;
      // In the panel of a block the fields start at the top: scrolled only as much as needed, so the controls above
      // the one focused stay where a click finds them.
      at.scrollIntoView({ block: form.classList.contains("report-block") ? "nearest" : "center" });
      control.focus({ preventScroll: true });
      at.classList.add("report-flash");
      setTimeout(() => at.classList.remove("report-flash"), 1400);
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, tab]);

  // The divider between form and preview: dragged, or ← → when it has the focus; double click = back to the start.
  // A7: the panel is on the right, so its width is what lies right of the divider.
  const dragTo = (clientX: number) => {
    const r = paneRef.current?.getBoundingClientRect();
    if (!r) return;
    if (allFields) setSplit(splitAt(r.right - clientX, r.width));
    else setPanelPx(panelWidthAt(r.right - clientX, r.width));
  };
  const keepSplit = (v: number) => {
    setSplit(v);
    write(SPLIT_KEY, String(v));
  };
  const keepPanel = (v: number) => {
    setPanelPx(v);
    write(PANEL_KEY, String(v));
  };

  const gameTeams = [project.home_name, project.away_name].filter(Boolean);
  const espnReason = !doc.espn_league ? "Scegli la competizione ESPN." : !doc.team.trim() ? "Scrivi il nome della squadra." : "";
  const comment = (id: string, label: string) => <CommentField key={id} id={id} label={label} value={doc.comments?.[id] ?? ""} onChange={setComment} />;
  // Key moments alone make a report too (F10b): preview and PDF with them only.
  const hasData = doc.matches.length > 0 || (doc.squad?.length ?? 0) > 0 || (doc.moments?.length ?? 0) > 0 || (doc.clip_links?.length ?? 0) > 0;
  hasDataRef.current = hasData;
  const showForm = !narrow || tab === "edit";
  const showPreview = narrow ? tab === "preview" : !hidden;
  // «Tutti i campi»: the whole form of the section (also «Solo i campi», the preview hidden).
  const allFields = panel.kind === "all" || (!narrow && hidden);
  const meta = EDITOR_SECTIONS.find((s) => s.id === section)!;
  const advice = computing ? "" : missingAdvice(section, { doc, computed: shown, setPieces: shownSetPieces });
  const inPdf = (["rosa", "overview", "numeri", "dati", "formazioni", "inattive", "clip", "momenti"] as string[]).includes(section) ? (section as ReportSection) : null;
  const prev = neighbour(section, -1);
  const next = neighbour(section, 1);

  let body: React.ReactNode = null;
  if (section === "setup") {
    body = (
      <>
        <div className="report-grid">
          <label className="field"><span>Squadra del report</span>
            <input className="input" value={doc.team} onChange={(e) => patch({ team: e.target.value })} list="report-teams" />
            <datalist id="report-teams">{gameTeams.map((t) => <option key={t} value={t} />)}</datalist>
          </label>
          {gameTeams.length > 0 && (
            <div className="field">
              <span>Squadre di questa gara</span>
              <div className="report-teams" role="group" aria-label="Squadre di questa gara">
                {gameTeams.map((t) => (
                  <button key={t} className={`btn sm${sameName(t, doc.team) ? " active" : ""}`} aria-pressed={sameName(t, doc.team)} onClick={() => patch({ team: t })}>{t}</button>
                ))}
              </div>
            </div>
          )}
          <label className="field"><span>Competizione (ESPN)</span>
            <Select className="select" value={doc.espn_league ?? ""} onChange={(value) => patch({ espn_league: value })}>
              <option value="">Nessuna</option>
              {espnLeagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          </label>
          <DateField label="Partite fino al" value={doc.until ?? ""} onChange={(iso) => patch({ until: iso })} />
        </div>
        <div className="report-actions">
          <button className={`btn sm${hasData ? "" : " primary"}`} onClick={() => void loadEspn()} disabled={!!espnReason || busy === "espn"}>
            {busy === "espn" ? "Scarico da ESPN… (la prima volta fino a un minuto)" : "Carica da ESPN: ultime 5, rosa e prossima partita"}
          </button>
          <button className="btn sm" onClick={() => patch({ matches: matchesFromProjects(doc.team, projects) })} disabled={!teamProjects.length} title="Le gare in Trama Match in cui compare la squadra">
            Usa le gare in Trama Match ({teamProjects.length})
          </button>
          {espnReason && <span className="hint report-reason">{espnReason}</span>}
        </div>
        {!doc.matches.length ? <p className="muted">Nessuna partita.</p> : (
          <table className="report-table">
            <thead><tr><th>Data</th><th>Avversario</th><th>Ris.</th><th>Gara in Trama Match (tag e AI)</th><th /></tr></thead>
            <tbody>
              {doc.matches.map((m, i) => (
                <tr key={`${m.date}-${i}`}>
                  <td className="tabular">{dateIt(m.date)}</td>
                  <td>{m.opponent} <span className="muted">({m.venue || "–"})</span></td>
                  <td className="tabular">{score(m)} {m.result}</td>
                  <td>
                    <Select className="select sm" value={m.project_id ?? ""} onChange={(value) => {
                      const p = projects.find((x) => x.id === value);
                      patch((d) => ({ matches: d.matches.map((x, k) => (k === i ? relink(x, p?.id ?? null, p ? sideOf(p, d.team) : null) : x)) }));
                    }}>
                      <option value="">— solo dati ESPN</option>
                      {teamProjects.map((p) => <option key={p.id} value={p.id}>{p.home_name} – {p.away_name}{p.match_date ? ` · ${dateIt(p.match_date)}` : ""}</option>)}
                    </Select>
                  </td>
                  <td><button className="btn ghost sm icon" title="Togli la gara dal report" aria-label={`Togli la gara dal report: ${m.opponent}`} onClick={() => patch((d) => ({ matches: d.matches.filter((_, k) => k !== i) }))}><Icon icon={X} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {doc.warnings.map((w) => <p key={w} className="muted report-warn">{w}</p>)}
        {computing ? <p className="muted">Calcolo mappe e formazioni dalle gare collegate…</p> : computed && (
          <p className="muted">Dalle gare collegate: {computed.zones.matches} {computed.zones.matches === 1 ? "gara" : "gare"}, {computed.zones.analysed} con pre-analisi AI, {computed.setPlays.plays.length} {computed.setPlays.plays.length === 1 ? "palla inattiva letta" : "palle inattive lette"}.</p>
        )}
        <label className="report-include">
          <input type="checkbox" checked={safeOnly(doc)} onChange={(e) => patch({ safe_only: e.target.checked })} /> Solo dati sicuri
        </label>
        <p className="muted">{safeOnly(doc)
          ? "Nel PDF solo dati ESPN e tue scelte (tag confermati, testi, momenti). Restano fuori le stime dalla pre-analisi: assetto medio, formazioni lette dal tracking, mappe senza tag, marcature e saltatori calcolati."
          : "Nel PDF anche le stime dalla pre-analisi (assetto medio, formazioni dal tracking, mappe senza tag, marcature e saltatori calcolati), ognuna con la sua etichetta."}</p>
      </>
    );
  } else if (section === "cover") {
    body = (
      <>
        <div className="report-grid three">
          <label className="field"><span>Stagione</span><input className="input" value={doc.cover?.season ?? ""} placeholder="2026-27" onChange={(e) => patch((d) => ({ cover: { ...d.cover!, season: e.target.value } }))} /></label>
          <label className="field"><span>Allenatore</span><input className="input" value={doc.cover?.coach || doc.squad_info?.coach || ""} onChange={(e) => patch((d) => ({ cover: { ...d.cover!, coach: e.target.value } }))} /></label>
          <label className="field"><span>Colore della squadra</span>
            <input className="input report-colour" type="color" disabled={!!look} value={look?.accent || doc.cover?.color || doc.squad_info?.color || "#123a5a"} onChange={(e) => patch((d) => ({ cover: { ...d.cover!, color: e.target.value } }))} />
          </label>
        </div>
        {look && <p className="muted">Colore e stemma vengono dal montaggio collegato «{look.name}»: si cambiano nel Montaggio, in «Logo e colori», e valgono per video e report.</p>}
        <h4 className="report-sub">Prossima partita</h4>
        <NextMatchEditor doc={doc} onChange={(n) => patch({ next: n })} />
      </>
    );
  } else if (section === "rosa") {
    body = (
      <>
        <SquadEditor rows={doc.squad ?? EMPTY_SQUAD} onChange={changeSquad} />
        {doc.squad_info?.warnings.map((w) => <p key={w} className="muted report-warn">{w}</p>)}
        {comment("rosa", "Commento alla rosa")}
      </>
    );
  } else if (section === "overview") {
    body = (
      <>
        <OverviewEditor doc={doc} auto={autoXI} onChange={(overview) => patch({ overview })} />
        {comment("overview", "Commento")}
      </>
    );
  } else if (section === "numeri") {
    body = (
      <>
        <p className="muted">Forma, medie a partita contro gli avversari, gol per fascia di minuti e marcatori: solo dati ESPN delle partite in «Squadra e partite». Gli stessi numeri vanno nel cartello «Numeri» del Montaggio.</p>
        {comment("numeri", "Commento ai numeri")}
      </>
    );
  } else if (section === "dati") {
    body = (
      <>
        {advice && <p className="notice">{advice}</p>}
        <p className="muted">Mappe di squadra dai tag confermati delle gare collegate e, dove mancano, dalla pre-analisi AI. I commenti entrano nel PDF sotto ogni mappa.</p>
        <ClaudeKey status={claude} onChange={setClaude} />
        <div className="report-actions">
          <button className="btn sm" onClick={() => void writeComments()} disabled={!claude?.configured || !doc.matches.length || busy === "claude"}>
            {busy === "claude" ? "Claude sta scrivendo… (fino a un minuto)" : "Proponi i commenti vuoti con Claude"}
          </button>
          <span className="muted">A Claude vanno solo conteggi e numeri, mai i video; riempie solo i commenti vuoti.</span>
        </div>
        <div className="report-grid">{COMMENT_BLOCKS.filter((b) => b.section === "dati").map((b) => comment(b.id, b.label))}</div>
      </>
    );
  } else if (section === "formazioni") {
    body = (
      <>
        <p className="muted">Nel PDF: una pagina con gli ultimi undici, i moduli e le novità da una gara all'altra, poi ogni partita. Moduli e giocatori si possono correggere: ricaricando da ESPN le tue modifiche restano.</p>
        <LineupsEditor doc={doc} computed={computed} onChange={changeMatch} />
        {comment("formazioni", "Commento")}
      </>
    );
  } else if (section === "inattive") {
    body = (
      <>
        {advice && <p className="notice">{advice}</p>}
        <div className="report-actions">
          <span className="muted">{doc.set_pieces ? "Modificate a mano." : "Calcolate dai dati: diventano tue alla prima modifica."}</span>
          {doc.set_pieces && <button className="btn ghost sm" onClick={() => patch({ set_pieces: null })}>Ricalcola dai dati</button>}
        </div>
        <div className="report-sp">
          <SetPieceColumn title="A favore" side="for" items={setPieces.for} hasSquad={!!doc.squad?.length} onChange={changeSetPiece} />
          <SetPieceColumn title="Contro" side="against" items={setPieces.against} hasSquad={!!doc.squad?.length} onChange={changeSetPiece} />
        </div>
        <div className="report-grid">
          {comment("inattive_favore", "Commento: a favore")}
          {comment("inattive_contro", "Commento: contro")}
        </div>
      </>
    );
  } else if (section === "clip") {
    body = <ClipsEditor doc={doc} cards={cards} montages={clipMontages.montages} failed={clipMontages.failed} orphans={orphans} projects={projects}
      onLinks={(clip_links) => patch({ clip_links })} onEngine={fromEngine} />;
  } else if (section === "momenti") {
    body = <MomentsEditor doc={doc} onChange={(moments) => patch({ moments })} onRemoved={(fresh) => patch({ moments: fresh.moments })} />;
  } else {
    body = (
      <textarea className="input report-notes" data-field="notes" value={doc.notes} onChange={(e) => patch({ notes: e.target.value })} placeholder="Osservazioni tue: entrano in fondo al PDF e Claude le tiene in conto." />
    );
  }

  const form = (
    <div className="report-form" ref={formRef}>
      {allFields && panel.kind !== "all" ? null : allFields && !["setup", "cover"].includes(section) && (
        <div className="report-all-bar">
          <span className="muted">Tutti i campi</span>
          <button className="btn ghost sm" onClick={() => setPanel(sectionPanel(section))} title="Torna ai blocchi della sezione">Chiudi tutti i campi</button>
        </div>
      )}
      <section className="report-sec report-panel" aria-label={meta.title}>
        <header className="report-panel-head">
          <h3>{meta.number ? `${meta.number} · ` : ""}{meta.title}</h3>
          <span className={`report-state ${statuses[section].state}${statuses[section].state === "todo" ? " warn-icon" : ""}`}>{statuses[section].text}</span>
          {inPdf && (
            <label className="report-include">
              <input type="checkbox" checked={doc.sections?.[inPdf] !== false} onChange={(e) => patch((d) => ({ sections: { ...d.sections!, [inPdf]: e.target.checked } }))} /> nel PDF
            </label>
          )}
        </header>
        {body}
      </section>
      <div className="report-step">
        {prev ? <button className="btn ghost bordered sm" onClick={() => open(prev)}><Icon icon={ChevronLeft} /> {EDITOR_SECTIONS.find((s) => s.id === prev)!.label}</button> : <span />}
        {next && <button className="btn ghost bordered sm" onClick={() => open(next)}>{EDITOR_SECTIONS.find((s) => s.id === next)!.label} <Icon icon={ChevronRight} /></button>}
      </div>
    </div>
  );

  // A7: the few fields of the block clicked in the preview, or the list of a section's blocks.
  let blockFields: React.ReactNode = null;
  if (panel.kind === "comment") {
    const id = panel.id;
    const has = !!doc.comments?.[id]?.trim();
    const why = !claude?.configured ? "Serve la chiave API di Anthropic (sezione 3, Analisi dati)" : !doc.matches.length ? "Carica prima le gare" : "";
    blockFields = (
      <>
        {comment(id, panel.label)}
        <div className="report-actions">
          <button className="btn sm" onClick={() => void writeOne(id)} disabled={!!why || busy.startsWith("claude")} title={why || "A Claude vanno solo conteggi e numeri, mai i video"}>
            {busy === `claude:${id}` ? "Claude sta scrivendo…" : has ? "Riscrivi con Claude" : "Scrivi con Claude"}
          </button>
          {why && <span className="muted">{why}</span>}
        </div>
      </>
    );
  } else if (panel.kind === "xi" || panel.kind === "absences") {
    blockFields = <OverviewEditor doc={doc} auto={autoXI} onChange={(overview) => patch({ overview })} part={panel.kind} />;
  } else if (panel.kind === "setpiece") {
    const it = shownSetPieces?.[panel.side].find((x) => x.id === panel.id);
    blockFields = it
      ? <SetPieceItemEditor it={it} side={panel.side} hint={it.id === "jumpers" && !doc.squad?.length ? "Carica la rosa per i suggerimenti" : ""} onChange={changeSetPiece} />
      : <p className="muted">Questa voce non c'è più: apri tutti i campi della sezione.</p>;
  } else if (panel.kind === "match") {
    blockFields = <LineupsEditor doc={doc} computed={computed} onChange={changeMatch} only={panel.index} />;
  } else if (panel.kind === "clip") {
    blockFields = <ClipsEditor doc={doc} cards={cards} montages={clipMontages.montages} failed={clipMontages.failed} orphans={[]} projects={projects} only={panel.key}
      onLinks={(clip_links) => patch({ clip_links })} onEngine={fromEngine} />;
  } else if (panel.kind === "moment") {
    blockFields = <MomentsEditor doc={doc} only={panel.id} onChange={(moments) => patch({ moments })} onRemoved={(fresh) => { patch({ moments: fresh.moments }); setPanel(sectionPanel("momenti")); }} />;
  } else if (panel.kind === "notes") {
    blockFields = (
      <textarea className="input report-notes" data-field="notes" value={doc.notes} onChange={(e) => patch({ notes: e.target.value })} placeholder="Osservazioni tue: entrano in fondo al PDF e Claude le tiene in conto." />
    );
  } else if (panel.kind === "section") {
    const list = sectionBlocks(section, doc, shownSetPieces);
    blockFields = (
      <>
        {advice && <p className="notice">{advice}</p>}
        <p className="muted">Clicca un blocco nell'anteprima, o scegli qui.</p>
        <ul className="report-block-list">
          {list.map((b) => (
            <li key={panelKey(b)}>
              <button className="btn ghost sm report-block-item" onClick={() => (b.kind === "all" ? setPanel(b) : choose(b))}>
                {b.label}{b.kind === "comment" && !doc.comments?.[b.id]?.trim() && <span className="muted"> · vuoto</span>}
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }
  const blockPanelView = (
    <div className="report-form report-block" ref={formRef} key={panelKey(panel)}>
      <section className="report-panel" aria-label={panel.label}>
        <header className="report-panel-head">
          <h3>{panel.kind === "section" ? `${meta.number ? `${meta.number} · ` : ""}${meta.title}` : panel.label}</h3>
          {panel.kind === "section" ? (
            <span className={`report-state ${statuses[section].state}${statuses[section].state === "todo" ? " warn-icon" : ""}`}>{statuses[section].text}</span>
          ) : (
            <span className="muted">{meta.number ? `${meta.number} · ` : ""}{meta.title}</span>
          )}
          {panel.kind === "section" && inPdf && (
            <label className="report-include">
              <input type="checkbox" checked={doc.sections?.[inPdf] !== false} onChange={(e) => patch((d) => ({ sections: { ...d.sections!, [inPdf]: e.target.checked } }))} /> nel PDF
            </label>
          )}
        </header>
        <div className="report-block-body">{blockFields}</div>
      </section>
      <div className="report-step">
        {panel.kind !== "section" ? <button className="btn ghost bordered sm" onClick={() => setPanel(sectionPanel(section))}><Icon icon={ChevronLeft} /> {meta.label}</button> : <span />}
        <button id="report-all-fields" className="btn ghost bordered sm" onClick={() => setPanel({ kind: "all", section, label: meta.title })} title="Il modulo completo della sezione">Tutti i campi</button>
      </div>
    </div>
  );
  const right = allFields ? form : blockPanelView;
  const rightWidth = allFields ? `clamp(${MIN_FORM}px, ${split * 100}%, calc(100% - ${MIN_PREVIEW}px - 10px))` : `${panelPx}px`;

  return (
    <div className="report-main">
      <div className="report-head">
        <button className="btn ghost bordered sm" onClick={onBack} title="Torna all'elenco dei report"><Icon icon={ChevronLeft} /> Report</button>
        <input className="input report-name" value={doc.name} onChange={(e) => patch({ name: e.target.value })} aria-label="Nome del report" />
        <span className="muted save-ok">{saved ? "Salvato" : "Salvataggio…"}</span>
        {narrow ? (
          <div className="report-tabs" role="tablist" aria-label="Vista del report">
            <button role="tab" aria-selected={tab === "edit"} className={`btn sm${tab === "edit" ? " on" : ""}`} onClick={() => setTab("edit")}>Modifica</button>
            <button role="tab" aria-selected={tab === "preview"} className={`btn sm${tab === "preview" ? " on" : ""}`} onClick={() => { setTab("preview"); setFollow((n) => n + 1); }}>Anteprima</button>
          </div>
        ) : (
          <button className={`btn ghost bordered sm${hidden ? " on" : ""}`} aria-pressed={hidden} onClick={() => { setHidden(!hidden); write(HIDDEN_KEY, hidden ? "0" : "1"); if (hidden) setFollow((n) => n + 1); }}
            title={hidden ? "Torna all'anteprima con il pannello del blocco" : "Tutti i campi della sezione a tutta larghezza, senza anteprima"}>
            {hidden ? "Mostra anteprima" : "Solo i campi"}
          </button>
        )}
        {!hasData && <span className="hint report-reason">Carica prima i dati.</span>}
        <button className="btn primary sm" onClick={() => void exportPdf()} disabled={!hasData || busy === "pdf"}>
          {busy === "pdf" ? "Creo il PDF…" : "Esporta PDF"}
        </button>
      </div>
      {error && <p className="report-error" role="alert">{error}</p>}

      <div className="report-body">
        <SectionIndex current={section} statuses={statuses} computing={computing} onOpen={open} />
        <div className={`report-pane${showForm && showPreview ? "" : " single"}`} ref={paneRef} style={{ ["--right" as string]: rightWidth }}>
          {showPreview && (hasData ? (
            <PagedPreview reportId={doc.id} input={input} section={section} follow={follow} onPick={onPick} />
          ) : (
            <div className="report-preview-empty">
              <b>Carica i dati per vedere l'anteprima</b>
              <span>Qui compare il report pagina per pagina, come sarà nel PDF.</span>
            </div>
          ))}
          {showForm && showPreview && (
            <div
              className="report-divider" role="separator" aria-orientation="vertical" aria-label="Larghezza di anteprima e pannello" tabIndex={0}
              title="Trascina per allargare l'anteprima o il pannello (doppio clic: torna all'inizio)"
              onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); }}
              onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) dragTo(e.clientX); }}
              onPointerUp={(e) => { e.currentTarget.releasePointerCapture(e.pointerId); if (allFields) write(SPLIT_KEY, String(split)); else write(PANEL_KEY, String(panelPx)); }}
              onDoubleClick={() => (allFields ? keepSplit(DEFAULT_SPLIT) : keepPanel(PANEL_WIDTH))}
              onKeyDown={(e) => {
                const r = paneRef.current?.getBoundingClientRect();
                if (!r || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
                e.preventDefault();
                const step = e.key === "ArrowLeft" ? 24 : -24;
                if (allFields) keepSplit(splitAt(split * r.width + step, r.width));
                else keepPanel(panelWidthAt(panelPx + step, r.width));
              }}
            />
          )}
          {showForm && right}
        </div>
      </div>
    </div>
  );
}

const EMPTY_SQUAD: SquadRow[] = [];

/** Another project for a match: the line-up read from the old one's roster goes with it. */
const relink = (m: ReportMatch, id: string | null, side: ReportMatch["side"]): ReportMatch =>
  ({ ...m, project_id: id, side, ...(m.sheet?.source === "rosa" && !m.sheet.edited ? { sheet: null } : {}) });

/** What of a sheet the shapes depend on: another formation or eleven, and the worker computes them again. */
const sheetKey = (s: MatchSheet) => `${s.formation}/${s.opp_formation}/${s.players.map((p) => `${p.starter ? "*" : ""}${p.pos}${p.number ?? ""}${p.name}`).join("|")}`;

/** The fixed index: every part of the report with its state; one is open at a time. */
const SectionIndex = memo(function SectionIndex({ current, statuses, computing, onOpen }: { current: EditorSection; statuses: Record<EditorSection, SectionStatus>; computing: boolean; onOpen: (id: EditorSection) => void }) {
  return (
    <nav className="report-index" aria-label="Sezioni del report">
      {EDITOR_SECTIONS.map((s) => {
        const st = statuses[s.id];
        return (
          <button key={s.id} className={`report-index-item${current === s.id ? " active" : ""}`} aria-current={current === s.id ? "true" : undefined} onClick={() => onOpen(s.id)} title={STATE_LABEL[st.state] ? `${s.title}: ${STATE_LABEL[st.state]}` : s.title}>
            <span className={`report-dot ${st.state}`} aria-hidden />
            <b>{s.number ? `${s.number} ` : ""}{s.label}</b>
            <span className="report-index-state">{st.text}</span>
          </button>
        );
      })}
      {computing && <p className="muted report-index-note">Calcolo le mappe…</p>}
    </nav>
  );
});

const CommentField = memo(function CommentField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (id: string, text: string) => void }) {
  return (
    <label className="field"><span>{label}</span>
      <textarea className="input report-comment" data-field={`comment:${id}`} rows={3} value={value} onChange={(e) => onChange(id, e.target.value)} placeholder="Commento (entra nel PDF)" />
    </label>
  );
});

function NextMatchEditor({ doc, onChange }: { doc: ReportDoc; onChange: (n: ReportDoc["next"]) => void }) {
  const n = doc.next ?? { date: "", time: "", home: doc.team, away: "", team_is_home: true, stadium: "", city: "", matchday: null, competition: doc.league || "" };
  const patch = (p: Partial<NonNullable<ReportDoc["next"]>>) => onChange({ ...n, ...p });
  return (
    <div className="report-grid" data-field="next">
      <label className="field"><span>Casa</span><input className="input" value={n.home} onChange={(e) => patch({ home: e.target.value })} /></label>
      <label className="field"><span>Ospiti</span><input className="input" value={n.away} onChange={(e) => patch({ away: e.target.value })} /></label>
      <DateField label="Data" value={n.date} onChange={(iso) => patch({ date: iso })} />
      <label className="field"><span>Ora</span><input className="input" value={n.time} placeholder="18:00" onChange={(e) => patch({ time: e.target.value })} /></label>
      <label className="field"><span>Stadio</span><input className="input" value={n.stadium} onChange={(e) => patch({ stadium: e.target.value })} /></label>
      <label className="field"><span>Città</span><input className="input" value={n.city} onChange={(e) => patch({ city: e.target.value })} /></label>
      <label className="field"><span>Competizione</span><input className="input" value={n.competition} onChange={(e) => patch({ competition: e.target.value })} /></label>
      <label className="field"><span>Giornata</span><input className="input" inputMode="numeric" value={n.matchday ?? ""} onChange={(e) => patch({ matchday: Number(e.target.value) || null })} /></label>
    </div>
  );
}

/** The overview's fields; `part` (A7, the panel of a block) shows only the probable eleven or only the absences. */
function OverviewEditor({ doc, auto, onChange, part }: { doc: ReportDoc; auto: ReturnType<typeof probableXI>; onChange: (o: NonNullable<ReportDoc["overview"]>) => void; part?: "xi" | "absences" }) {
  const ov = doc.overview!;
  const slots = ov.slots ?? auto?.slots ?? [];
  const squad = doc.squad ?? [];
  const patch = (p: Partial<NonNullable<ReportDoc["overview"]>>) => onChange({ ...ov, ...p });
  const setSlot = (i: number, p: Partial<(typeof slots)[number]>) => patch({ slots: slots.map((s, k) => (k === i ? { ...s, ...p } : s)) });
  const formations = [...new Set([auto?.formation, ...FORMATIONS].filter((x): x is string => !!x))];
  return (
    <div className="report-overview">
      {part !== "absences" && <>
      <div className="report-actions" data-field="formation">
        <label className="field"><span>Sistema</span>
          <Select className="select sm" value={ov.formation || auto?.formation || ""} onChange={(value) => patch({ formation: value, slots: null })}>
            <option value="">automatico</option>
            {formations.map((f) => <option key={f} value={f}>1-{f}</option>)}
          </Select>
        </label>
        <span className="muted">{ov.slots ? "Formazione modificata a mano." : "Dalle distinte delle ultime partite (titolare = chi ha giocato di più in quel posto)."}</span>
        {ov.slots && <button className="btn ghost sm" onClick={() => patch({ slots: null })}>Ricalcola</button>}
      </div>
      {slots.length > 0 && (
        <table className="report-table report-edit" data-field="slots">
          <thead><tr><th>Posto</th><th>Titolare</th><th>Alternative (una per riga: «14 Shomurodov 190 Dx»)</th></tr></thead>
          <tbody>
            {slots.map((s, i) => (
              <tr key={i}>
                <td className="muted tabular">{Math.round(s.y * 100)}/{Math.round(s.x * 100)}</td>
                <td>
                  <input className="input sm" list="report-squad-names" value={s.starter} onChange={(e) => setSlot(i, { starter: e.target.value })} />
                  <span className="muted report-line">{playerLine(s.starter, squad, null, true)}</span>
                </td>
                <td><textarea className="input sm" rows={2} value={s.alternatives} onChange={(e) => setSlot(i, { alternatives: e.target.value })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <datalist id="report-squad-names">{squad.map((r) => <option key={r.name} value={r.name} />)}</datalist>
      </>}
      {part !== "xi" && (
      <div className={`report-grid${part ? "" : " three"}`} data-field="absences">
        <label className="field"><span>Infortunati</span><textarea className="input" rows={2} value={ov.injured} onChange={(e) => patch({ injured: e.target.value })} /></label>
        <label className="field"><span>Squalificati</span><textarea className="input" rows={2} value={ov.suspended} onChange={(e) => patch({ suspended: e.target.value })} /></label>
        <label className="field"><span>Dubbi</span><textarea className="input" rows={2} value={ov.doubts} onChange={(e) => patch({ doubts: e.target.value })} /></label>
      </div>
      )}
    </div>
  );
}

function ClaudeKey({ status, onChange }: { status: ClaudeStatus | null; onChange: (s: ClaudeStatus) => void }) {
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  if (status?.configured) {
    return (
      <p className="muted report-key">
        Chiave API impostata ({status.hint}{status.storage === "keychain" ? ", nel Portachiavi" : ""}) · modello {status.model}{" "}
        <button className="btn ghost sm" onClick={() => api.removeClaudeKey().then(onChange).catch((e) => setError(errorText(e)))}>Togli</button>
        {error && <span className="report-error"> {error}</span>}
        {status.warning && <span className="report-key-warning warn-icon">{status.warning}</span>}
      </p>
    );
  }
  return (
    <div className="report-key">
      <p className="muted">Per i commenti proposti da Claude serve una chiave API di Anthropic: platform.claude.com → Settings → API keys. Resta salvata solo su questo Mac{status?.storage === "keychain" ? ", nel Portachiavi" : ""}. Senza chiave i commenti si scrivono a mano.</p>
      {status?.warning && <p className="report-key-warning warn-icon">{status.warning}</p>}
      <div className="report-actions">
        <input className="input" type="password" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <button className="btn sm" disabled={!key.trim()} onClick={() => api.setClaudeKey(key.trim()).then((s) => { setKey(""); onChange(s); }).catch((e) => setError(errorText(e)))}>Salva chiave</button>
      </div>
      {error && <p className="report-error">{error}</p>}
    </div>
  );
}

/** The report's pictures with the montage's crest (R3), when a montage is linked. */
async function imagesWithLook(doc: ReportDoc, computed: Computed | null, look: MontageLook | null): Promise<ReportImages> {
  const images = await reportImages(doc, computed);
  if (!look) return images;
  const logo = look.logo?.startsWith("data:") ? look.logo : look.logo ? (await logoData(look.logo)) ?? null : null;
  return withLogo(images, doc, logo);
}
