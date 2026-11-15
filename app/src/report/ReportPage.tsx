import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type {
  ClaudeStatus, Project, ProjectSummary, ReportDoc, ReportListItem, ReportMatch, ReportSection, SetPieceDoc, SetPieceItem, SquadRow,
} from "../api/types";
import { blocks as buildBlocks, COMMENT_BLOCKS, dateIt, facts, score, type ReportImages } from "./compose";
import type { Computed } from "./compute";
import { probableXI, playerLine } from "./formations";
import { reportImages } from "./images";
import { dayAfter, findProject, matchesFromProjects, newDoc, sideOf } from "./inputs";
import { emptyRow, mergeSquad, normalizeDoc, seasonOf } from "./model";
import { sameTeam as sameName } from "./names";
import { defaultSetPieces } from "./setPieces";
import type { WorkerIn, WorkerOut } from "./report.worker";
import { DateField } from "../components/DateField";
import { ConfirmDialog } from "../components/Dialog";
import { Autosave } from "../lib/autosave";
import { FORMATIONS } from "../editor/lineupCard";
import { ReportPreview } from "./ReportPreview";
import "./Report.css";

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
const today = () => new Date().toISOString().slice(0, 10);

export function ReportPage({ project }: { project: Project }) {
  const [list, setList] = useState<ReportListItem[]>([]);
  const [current, setCurrent] = useState<ReportDoc | null>(null);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<ReportListItem | null>(null);
  // A report being deleted must not be saved again by its editor going away.
  const deleted = useRef(new Set<string>());

  const refresh = useCallback(() => api.listReports().then(setList).catch((e) => setError(errorText(e))), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const create = async () => {
    try {
      const doc = await api.createReport(newDoc(project));
      setCurrent(normalizeDoc(doc));
      void refresh();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const open = async (id: string) => {
    try {
      setCurrent(normalizeDoc(await api.getReport(id)));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const remove = async (id: string) => {
    deleted.current.add(id);
    if (current?.id === id) setCurrent(null);
    await api.deleteReport(id).catch((e) => setError(errorText(e)));
    void refresh();
  };

  return (
    <div className="report">
      <aside className="report-list">
        <button className="btn primary" onClick={() => void create()}>Nuovo report</button>
        {list.map((r) => (
          <div key={r.id} className={`report-item${current?.id === r.id ? " active" : ""}`} onClick={() => void open(r.id)}>
            <b>{r.name}</b>
            <span className="muted">{dateIt(r.updated_at.slice(0, 10))}</span>
            <button className="btn ghost sm icon" title="Elimina il report" aria-label={`Elimina ${r.name}`} onClick={(e) => { e.stopPropagation(); setRemoving(r); }}>✕</button>
          </div>
        ))}
        {!list.length && <p className="muted">Nessun report.</p>}
        {error && <p className="report-error">{error}</p>}
      </aside>
      {current ? (
        <ReportEditor key={current.id} initial={current} project={project} onSaved={() => void refresh()} isDeleted={(id) => deleted.current.has(id)} />
      ) : (
        <div className="report-empty muted">
          {list.length
            ? "Apri un report dall'elenco o creane uno nuovo."
            : "Il Team Report segue il modello dell'analista: copertina, rosa e statistiche, team overview, analisi dati, formazioni schierate e palle inattive, dalle ultime 5 partite e dalle tue gare in MatchMind. Crea il primo con «Nuovo report»."}
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title="Elimina report"
          message={<>Eliminare il report <b>{removing.name}</b>? Si perdono anche i commenti e le modifiche fatte. Le gare e i tag non vengono toccati.</>}
          confirmLabel="Elimina"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const target = removing;
            setRemoving(null);
            void remove(target.id);
          }}
        />
      )}
    </div>
  );
}

interface EditorProps {
  initial: ReportDoc;
  project: Project;
  onSaved: () => void;
  isDeleted: (id: string) => boolean;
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

function ReportEditor({ initial, project, onSaved, isDeleted }: EditorProps) {
  const [doc, setDoc] = useState<ReportDoc>(initial);
  const [saved, setSaved] = useState(true);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [computed, setComputed] = useState<Computed | null>(null);
  const [computing, setComputing] = useState(false);
  const [images, setImages] = useState<ReportImages>({});
  const [espnLeagues, setEspnLeagues] = useState<{ id: string; name: string }[]>([]);
  const first = useRef(true);
  const savedCallback = useRef(onSaved);
  savedCallback.current = onSaved;
  const compute = useReportWorker();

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

  const set = (patch: Partial<ReportDoc>) => setDoc((d) => ({ ...d, ...patch }));

  // Linked matches → maps, shapes, figures and set plays (worker).
  const linked = doc.matches.filter((m) => m.project_id && m.side);
  const linkKey = linked.map((m) => `${m.project_id}:${m.side}:${m.sheet ? 1 : 0}`).join(",");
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

  // What is shown when the analyst has not edited it: the probable formation and the set pieces from the data.
  const sheets = useMemo(() => doc.matches.flatMap((m) => (m.sheet ? [{ ...m.sheet, side: m.side ?? m.sheet.side }] : [])), [doc.matches]);
  const autoXI = useMemo(() => probableXI(sheets, doc.squad ?? [], doc.overview?.formation ?? ""), [sheets, doc.squad, doc.overview?.formation]);
  const setPieces: SetPieceDoc = useMemo(
    () => doc.set_pieces ?? defaultSetPieces(computed?.setPlays ?? { plays: [], tags: [] }, doc.squad ?? [], sheets),
    [doc.set_pieces, computed, doc.squad, sheets],
  );
  const view: ReportDoc = useMemo(() => ({
    ...doc,
    overview: {
      ...doc.overview!,
      formation: doc.overview?.formation || autoXI?.formation || "",
      slots: doc.overview?.slots ?? autoXI?.slots ?? null,
    },
  }), [doc, autoXI]);

  // Pictures: redrawn a moment after the last change.
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      reportImages(view, computed).then((im) => live && setImages(im)).catch((e) => live && setError(errorText(e)));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [view, computed]);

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
      const patch: Partial<ReportDoc> = {
        matches: link(form.matches), warnings: [...form.warnings, ...(squad?.warnings ?? [])], sources: form.sources,
        league: form.league_name, logo: form.logo || squad?.logo, players: form.players, formations: form.formations, formation: form.formation, source_team: "",
      };
      if (squad) {
        patch.squad = mergeSquad(doc.squad ?? [], squad.players);
        patch.squad_info = { coach: squad.coach, color: squad.color, season_matches: squad.season_matches, sources: squad.sources, warnings: squad.warnings };
        patch.next = squad.next;
        patch.cover = { ...doc.cover!, season: doc.cover?.season || seasonOf(squad.next?.date || doc.until || today()) };
        const injured = squad.players.filter((p) => p.injured).map((p) => `${p.name} (${p.injured})`).join(", ");
        if (injured && !doc.overview?.injured) patch.overview = { ...doc.overview!, injured };
      }
      if (!form.matches.length) setError(`Nessuna partita giocata di ${form.team} in ${form.league_name}${doc.until ? ` fino al ${dateIt(doc.until)}` : ""}.`);
      set(patch);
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
      const out = (await api.reportSummary(doc.id, facts(view, computed))) as unknown as Record<string, unknown>;
      const comments = { ...(doc.comments ?? {}) };
      for (const b of COMMENT_BLOCKS) {
        const text = out[b.id];
        if (typeof text === "string" && text.trim() && !comments[b.id]?.trim()) comments[b.id] = text.trim();
      }
      set({ comments, summary_at: new Date().toISOString() });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const blocks = useMemo(() => buildBlocks({ doc: view, computed, images, setPieces, today: today() }), [view, computed, images, setPieces]);
  const exportPdf = async () => {
    setBusy("pdf");
    setError("");
    try {
      // The pictures of the current state, drawn now (the preview may still be waiting for its redraw).
      const im = await reportImages(view, computed);
      const final = buildBlocks({ doc: view, computed, images: im, setPieces, today: today() });
      const file = `Team Report ${doc.team} ${today()}.pdf`;
      const blob = await api.reportPdf(doc.id, { blocks: final, title: `Team Report ${doc.team}`, footer: `MatchMind · Team Report ${doc.team}`, file_name: file });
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

  const gameTeams = [project.home_name, project.away_name].filter(Boolean);
  const espnReason = !doc.espn_league ? "Scegli la competizione ESPN." : !doc.team.trim() ? "Scrivi il nome della squadra." : "";
  const comment = (id: string, label: string, hint?: string) => (
    <label className="field" key={id}><span>{label}{hint ? <em className="muted"> · {hint}</em> : null}</span>
      <textarea className="input report-comment" rows={2} value={doc.comments?.[id] ?? ""} onChange={(e) => set({ comments: { ...doc.comments, [id]: e.target.value } })} placeholder="Commento (entra nel PDF sotto il blocco)" />
    </label>
  );
  const sectionToggle = (id: ReportSection) => (
    <label className="report-include" onClick={(e) => e.stopPropagation()}>
      <input type="checkbox" checked={doc.sections?.[id] !== false} onChange={(e) => set({ sections: { ...doc.sections!, [id]: e.target.checked } })} /> nel PDF
    </label>
  );

  return (
    <div className="report-main">
      <div className="report-form">
        <div className="report-head">
          <input className="input report-name" value={doc.name} onChange={(e) => set({ name: e.target.value })} aria-label="Nome del report" />
          <span className="muted save-ok">{saved ? "Salvato" : "Salvataggio…"}</span>
        </div>

        <section className="report-sec">
          <h3>Squadra e partite</h3>
          <div className="report-grid">
            <label className="field"><span>Squadra del report</span>
              <input className="input" value={doc.team} onChange={(e) => set({ team: e.target.value })} list="report-teams" />
              <datalist id="report-teams">{gameTeams.map((t) => <option key={t} value={t} />)}</datalist>
            </label>
            {gameTeams.length > 0 && (
              <div className="field">
                <span>Squadre di questa gara</span>
                <div className="report-teams" role="group" aria-label="Squadre di questa gara">
                  {gameTeams.map((t) => (
                    <button key={t} className={`btn sm${sameName(t, doc.team) ? " active" : ""}`} aria-pressed={sameName(t, doc.team)} onClick={() => set({ team: t, name: `${t} · Team Report` })}>{t}</button>
                  ))}
                </div>
              </div>
            )}
            <label className="field"><span>Competizione (ESPN)</span>
              <select className="select" value={doc.espn_league ?? ""} onChange={(e) => set({ espn_league: e.target.value })}>
                <option value="">Nessuna</option>
                {espnLeagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
            <DateField label="Partite fino al" value={doc.until ?? ""} onChange={(iso) => set({ until: iso })} />
          </div>
          <div className="report-actions">
            <button className="btn primary sm" onClick={() => void loadEspn()} disabled={!!espnReason || busy === "espn"}>
              {busy === "espn" ? "Scarico da ESPN… (la prima volta fino a un minuto)" : "Carica da ESPN: ultime 5, rosa e prossima partita"}
            </button>
            <button className="btn sm" onClick={() => set({ matches: matchesFromProjects(doc.team, projects) })} disabled={!teamProjects.length} title="Le gare in MatchMind in cui compare la squadra">
              Usa le gare in MatchMind ({teamProjects.length})
            </button>
            {espnReason && <span className="hint report-reason">{espnReason}</span>}
          </div>
          {!doc.matches.length ? <p className="muted">Nessuna partita.</p> : (
            <table className="report-table">
              <thead><tr><th>Data</th><th>Avversario</th><th>Ris.</th><th>Gara in MatchMind (tag e AI)</th><th /></tr></thead>
              <tbody>
                {doc.matches.map((m, i) => (
                  <tr key={`${m.date}-${i}`}>
                    <td className="tabular">{dateIt(m.date)}</td>
                    <td>{m.opponent} <span className="muted">({m.venue || "–"})</span></td>
                    <td className="tabular">{score(m)} {m.result}</td>
                    <td>
                      <select className="select sm" value={m.project_id ?? ""} onChange={(e) => {
                        const p = projects.find((x) => x.id === e.target.value);
                        const matches = [...doc.matches];
                        matches[i] = { ...m, project_id: p?.id ?? null, side: p ? sideOf(p, doc.team) : null };
                        set({ matches });
                      }}>
                        <option value="">— solo dati ESPN</option>
                        {teamProjects.map((p) => <option key={p.id} value={p.id}>{p.home_name} – {p.away_name}{p.match_date ? ` · ${dateIt(p.match_date)}` : ""}</option>)}
                      </select>
                    </td>
                    <td><button className="btn ghost sm icon" title="Togli" onClick={() => set({ matches: doc.matches.filter((_, k) => k !== i) })}>✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {doc.warnings.map((w) => <p key={w} className="muted report-warn">{w}</p>)}
          {computing ? <p className="muted">Calcolo mappe e formazioni dalle gare collegate…</p> : computed && (
            <p className="muted">Dalle gare collegate: {computed.zones.matches} gare, {computed.zones.analysed} con pre-analisi AI, {computed.setPlays.plays.length} palle inattive lette.</p>
          )}
        </section>

        <details className="report-sec report-panel" open>
          <summary><h3>Copertina e prossima partita</h3></summary>
          <div className="report-grid">
            <label className="field"><span>Stagione</span><input className="input" value={doc.cover?.season ?? ""} placeholder="2026-27" onChange={(e) => set({ cover: { ...doc.cover!, season: e.target.value } })} /></label>
            <label className="field"><span>Allenatore</span><input className="input" value={doc.cover?.coach || doc.squad_info?.coach || ""} onChange={(e) => set({ cover: { ...doc.cover!, coach: e.target.value } })} /></label>
            <label className="field"><span>Colore della squadra</span>
              <input className="input report-colour" type="color" value={doc.cover?.color || doc.squad_info?.color || "#123a5a"} onChange={(e) => set({ cover: { ...doc.cover!, color: e.target.value } })} />
            </label>
          </div>
          <NextMatchEditor doc={doc} onChange={(next) => set({ next })} />
        </details>

        <details className="report-sec report-panel">
          <summary><h3>1 · Rosa e statistiche</h3>{sectionToggle("rosa")}</summary>
          <SquadEditor rows={doc.squad ?? []} onChange={(squad) => set({ squad })} />
          {doc.squad_info?.warnings.map((w) => <p key={w} className="muted report-warn">{w}</p>)}
          {comment("rosa", "Commento alla rosa")}
        </details>

        <details className="report-sec report-panel">
          <summary><h3>2 · Team overview</h3>{sectionToggle("overview")}</summary>
          <OverviewEditor doc={doc} auto={autoXI} onChange={(overview) => set({ overview })} />
          {comment("overview", "Commento")}
        </details>

        <details className="report-sec report-panel">
          <summary><h3>3 · Analisi dati</h3>{sectionToggle("dati")}</summary>
          <p className="muted">Mappe di squadra dai tag confermati delle gare collegate e, dove mancano, dalla pre-analisi AI. I commenti entrano nel PDF sotto ogni mappa.</p>
          <ClaudeKey status={claude} onChange={setClaude} />
          <div className="report-actions">
            <button className="btn sm" onClick={() => void writeComments()} disabled={!claude?.configured || !doc.matches.length || busy === "claude"}>
              {busy === "claude" ? "Claude sta scrivendo… (fino a un minuto)" : "Proponi i commenti vuoti con Claude"}
            </button>
            <span className="muted">A Claude vanno solo conteggi e numeri, mai i video; riempie solo i commenti vuoti.</span>
          </div>
          {COMMENT_BLOCKS.filter((b) => b.section === "dati").map((b) => comment(b.id, b.label))}
        </details>

        <details className="report-sec report-panel">
          <summary><h3>4 · Formazioni schierate</h3>{sectionToggle("formazioni")}</summary>
          <ul className="report-matchlist">
            {doc.matches.map((m, i) => {
              const sh = m.project_id ? computed?.shapes[m.project_id] : undefined;
              return (
                <li key={i}>
                  {m.sheet ? `${m.sheet.home} – ${m.sheet.away}` : m.opponent} · {dateIt(m.date)}:{" "}
                  <span className="muted">
                    {!m.sheet ? "senza distinta ESPN (non entra)" : sh?.analysed ? `posizioni medie FP/FNP in ${sh.stretches.length} tratti tra i cambi` : m.project_id ? "gara senza pre-analisi: formazione iniziale ESPN" : "non collegata: formazione iniziale ESPN"}
                  </span>
                </li>
              );
            })}
          </ul>
          {comment("formazioni", "Commento")}
        </details>

        <details className="report-sec report-panel">
          <summary><h3>5 · Palle inattive</h3>{sectionToggle("inattive")}</summary>
          <div className="report-actions">
            <span className="muted">{doc.set_pieces ? "Modificate a mano." : "Calcolate dai dati: diventano tue alla prima modifica."}</span>
            {doc.set_pieces && <button className="btn ghost sm" onClick={() => set({ set_pieces: null })}>Ricalcola dai dati</button>}
          </div>
          <div className="report-sp">
            <SetPieceColumn title="A favore" items={setPieces.for} squad={doc.squad ?? []} onChange={(items) => set({ set_pieces: { ...setPieces, for: items } })} />
            <SetPieceColumn title="Contro" items={setPieces.against} squad={doc.squad ?? []} onChange={(items) => set({ set_pieces: { ...setPieces, against: items } })} />
          </div>
          {comment("inattive_favore", "Commento: a favore")}
          {comment("inattive_contro", "Commento: contro")}
        </details>

        <section className="report-sec">
          <h3>Note dell'analista</h3>
          <textarea className="input report-notes" value={doc.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Osservazioni tue: entrano in fondo al PDF e Claude le tiene in conto." />
        </section>

        {error && <p className="report-error">{error}</p>}
      </div>

      <div className="report-preview-col">
        <div className="report-preview-bar">
          <span className="muted">Anteprima{computing ? " (calcolo in corso…)" : ""}</span>
          <div className="report-actions">
            {!doc.matches.length && !doc.squad?.length && <span className="hint report-reason">Carica prima i dati.</span>}
            <button className="btn primary sm" onClick={() => void exportPdf()} disabled={(!doc.matches.length && !doc.squad?.length) || busy === "pdf"}>
              {busy === "pdf" ? "Creo il PDF…" : "Esporta PDF"}
            </button>
          </div>
        </div>
        {doc.matches.length || doc.squad?.length ? (
          <ReportPreview blocks={blocks} />
        ) : (
          <div className="report-preview-empty">
            <b>Carica i dati per vedere l'anteprima</b>
            <span>Qui compare il report pagina per pagina, come sarà nel PDF.</span>
          </div>
        )}
      </div>
    </div>
  );
}

function NextMatchEditor({ doc, onChange }: { doc: ReportDoc; onChange: (n: ReportDoc["next"]) => void }) {
  const n = doc.next ?? { date: "", time: "", home: doc.team, away: "", team_is_home: true, stadium: "", city: "", matchday: null, competition: doc.league || "" };
  const patch = (p: Partial<NonNullable<ReportDoc["next"]>>) => onChange({ ...n, ...p });
  return (
    <div className="report-grid">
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

const FOOT = ["", "destro", "sinistro", "ambidestro"];
const SQUAD_COLS: { key: keyof SquadRow; label: string; width: string; numeric?: boolean }[] = [
  { key: "number", label: "#", width: "4em", numeric: true },
  { key: "name", label: "Giocatore", width: "13em" },
  { key: "role", label: "Ruolo", width: "11em" },
  { key: "birth", label: "Nato il (aaaa-mm-gg)", width: "7.5em" },
  { key: "country", label: "Naz", width: "3.6em" },
  { key: "height", label: "Alt. cm", width: "3.8em", numeric: true },
  { key: "foot", label: "Piede", width: "6.5em" },
  { key: "apps", label: "Pres", width: "3.2em", numeric: true },
  { key: "goals", label: "Gol", width: "3em", numeric: true },
  { key: "minutes", label: "Min", width: "4em", numeric: true },
  { key: "shots", label: "Tiri", width: "3.2em", numeric: true },
  { key: "assists", label: "Ass.", width: "3.2em", numeric: true },
  { key: "fouls_won", label: "Falli sub.", width: "3.6em", numeric: true },
];

function SquadEditor({ rows, onChange }: { rows: SquadRow[]; onChange: (rows: SquadRow[]) => void }) {
  if (!rows.length) {
    return (
      <div className="report-actions">
        <span className="muted">Rosa non caricata: usa «Carica da ESPN» qui sopra, o aggiungi i giocatori a mano.</span>
        <button className="btn sm" onClick={() => onChange([emptyRow("Nuovo giocatore")])}>Aggiungi giocatore</button>
      </div>
    );
  }
  const edit = (i: number, key: keyof SquadRow, raw: string, numeric?: boolean) => {
    const next = [...rows];
    const value = numeric ? (raw.trim() === "" ? (key === "number" || key === "height" ? null : 0) : Number(raw.replace(",", "."))) : raw;
    if (numeric && value != null && Number.isNaN(value as number)) return;
    const edited = new Set(next[i].edited ?? []);
    edited.add(key);
    next[i] = { ...next[i], [key]: value, edited: [...edited] };
    onChange(next);
  };
  return (
    <div className="report-squad">
      {/* Every column keeps its width (the name and the role are read whole): the table scrolls sideways instead. */}
      <table className="report-table report-edit report-squad-table">
        <thead><tr><th title="Nel PDF">PDF</th>{SQUAD_COLS.map((c) => <th key={c.key} style={{ minWidth: c.width, width: c.width }}>{c.label}</th>)}<th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={r.hidden ? "off" : ""}>
              <td><input type="checkbox" checked={!r.hidden} aria-label={`${r.name} nel PDF`} onChange={(e) => { const next = [...rows]; next[i] = { ...r, hidden: !e.target.checked }; onChange(next); }} /></td>
              {SQUAD_COLS.map((c) => (
                <td key={c.key}>
                  {c.key === "foot" ? (
                    <select className="select sm" value={r.foot} onChange={(e) => edit(i, "foot", e.target.value)}>
                      {FOOT.map((f) => <option key={f} value={f}>{f || "–"}</option>)}
                    </select>
                  ) : (
                    <input className="input sm" value={r[c.key] == null ? "" : String(r[c.key])} inputMode={c.numeric ? "numeric" : undefined} onChange={(e) => edit(i, c.key, e.target.value, c.numeric)} />
                  )}
                </td>
              ))}
              <td><button className="btn ghost sm icon" title="Togli" onClick={() => onChange(rows.filter((_, k) => k !== i))}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="report-actions">
        <button className="btn sm" onClick={() => onChange([...rows, { ...emptyRow("Nuovo giocatore"), edited: ["name"] }])}>Aggiungi giocatore</button>
        <span className="muted">Le celle cambiate restano anche ricaricando da ESPN.</span>
      </div>
    </div>
  );
}

function OverviewEditor({ doc, auto, onChange }: { doc: ReportDoc; auto: ReturnType<typeof probableXI>; onChange: (o: NonNullable<ReportDoc["overview"]>) => void }) {
  const ov = doc.overview!;
  const slots = ov.slots ?? auto?.slots ?? [];
  const squad = doc.squad ?? [];
  const patch = (p: Partial<NonNullable<ReportDoc["overview"]>>) => onChange({ ...ov, ...p });
  const setSlot = (i: number, p: Partial<(typeof slots)[number]>) => patch({ slots: slots.map((s, k) => (k === i ? { ...s, ...p } : s)) });
  const formations = [...new Set([auto?.formation, ...FORMATIONS].filter((x): x is string => !!x))];
  return (
    <div className="report-overview">
      <div className="report-actions">
        <label className="field"><span>Sistema</span>
          <select className="select sm" value={ov.formation || auto?.formation || ""} onChange={(e) => patch({ formation: e.target.value, slots: null })}>
            <option value="">automatico</option>
            {formations.map((f) => <option key={f} value={f}>1-{f}</option>)}
          </select>
        </label>
        <span className="muted">{ov.slots ? "Formazione modificata a mano." : "Dalle distinte delle ultime partite (titolare = chi ha giocato di più in quel posto)."}</span>
        {ov.slots && <button className="btn ghost sm" onClick={() => patch({ slots: null })}>Ricalcola</button>}
      </div>
      {slots.length > 0 && (
        <table className="report-table report-edit">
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
      <div className="report-grid">
        <label className="field"><span>Infortunati</span><textarea className="input" rows={2} value={ov.injured} onChange={(e) => patch({ injured: e.target.value })} /></label>
        <label className="field"><span>Squalificati</span><textarea className="input" rows={2} value={ov.suspended} onChange={(e) => patch({ suspended: e.target.value })} /></label>
        <label className="field"><span>Dubbi</span><textarea className="input" rows={2} value={ov.doubts} onChange={(e) => patch({ doubts: e.target.value })} /></label>
      </div>
    </div>
  );
}

function SetPieceColumn({ title, items, squad, onChange }: { title: string; items: SetPieceItem[]; squad: SquadRow[]; onChange: (items: SetPieceItem[]) => void }) {
  const put = (i: number, it: SetPieceItem) => onChange(items.map((x, k) => (k === i ? it : x)));
  // Row headers are labels, read whole; the pencil turns one into a field to rename it.
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <div className="report-sp-col">
      <h4>{title}</h4>
      {items.map((it, i) => (
        <div key={it.id} className="report-sp-item">
          <input className="input sm report-sp-title" value={it.title} onChange={(e) => put(i, { ...it, title: e.target.value })} aria-label="Titolo" />
          {it.kind === "text" ? (
            <textarea className="input sm" rows={2} value={it.text} onChange={(e) => put(i, { ...it, text: e.target.value })} placeholder={it.id === "jumpers" && !squad.length ? "Carica la rosa per i suggerimenti" : ""} />
          ) : (
            <div className="report-sp-scroll">
            <table className="report-table report-edit report-sp-table">
              <thead>
                <tr>
                  <th />
                  {it.columns.map((c, k) => (
                    <th key={k}><input className="input sm" value={c} onChange={(e) => put(i, { ...it, columns: it.columns.map((x, j) => (j === k ? e.target.value : x)) })} /></th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {it.rows.map((r, ri) => (
                  <tr key={ri}>
                    <th scope="row" className="report-sp-row">
                      {renaming === `${it.id}:${ri}` ? (
                        <input
                          className="input sm" autoFocus value={r.label} aria-label="Nome della riga"
                          onChange={(e) => put(i, { ...it, rows: it.rows.map((x, j) => (j === ri ? { ...x, label: e.target.value } : x)) })}
                          onBlur={() => setRenaming(null)}
                          onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") setRenaming(null); }}
                        />
                      ) : (
                        <>
                          <span>{r.label}</span>
                          <button className="btn ghost sm icon report-sp-rename" title="Rinomina la riga" aria-label={`Rinomina ${r.label}`} onClick={() => setRenaming(`${it.id}:${ri}`)}>✎</button>
                        </>
                      )}
                    </th>
                    {r.cells.map((c, ci) => (
                      <td key={ci}><input className="input sm" value={c} onChange={(e) => put(i, { ...it, rows: it.rows.map((x, j) => (j === ri ? { ...x, cells: x.cells.map((y, q) => (q === ci ? e.target.value : y)) } : x)) })} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ClaudeKey({ status, onChange }: { status: ClaudeStatus | null; onChange: (s: ClaudeStatus) => void }) {
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  if (status?.configured) {
    return (
      <p className="muted report-key">
        Chiave API impostata ({status.hint}) · modello {status.model}{" "}
        <button className="btn ghost sm" onClick={() => api.removeClaudeKey().then(onChange).catch((e) => setError(errorText(e)))}>Rimuovi</button>
        {error && <span className="report-error"> {error}</span>}
      </p>
    );
  }
  return (
    <div className="report-key">
      <p className="muted">Per i commenti proposti da Claude serve una chiave API di Anthropic: platform.claude.com → Settings → API keys. Resta salvata solo su questo Mac. Senza chiave i commenti si scrivono a mano.</p>
      <div className="report-actions">
        <input className="input" type="password" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <button className="btn sm" disabled={!key.trim()} onClick={() => api.setClaudeKey(key.trim()).then((s) => { setKey(""); onChange(s); }).catch((e) => setError(errorText(e)))}>Salva chiave</button>
      </div>
      {error && <p className="report-error">{error}</p>}
    </div>
  );
}
