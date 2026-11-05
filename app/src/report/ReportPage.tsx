import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { ClaudeStatus, Project, ProjectSummary, ReportDoc, ReportListItem, ReportMatch, ReportSummary } from "../api/types";
import { buildCodebook, type CodebookSettings } from "../analysis/codebook";
import { smooth } from "../ai/ai";
import { drawHeat, drawPitch, fitPitch, PRINT_GRASS, PRINT_LINE } from "../ai/pitchCanvas";
import { aggregate, type Aggregate } from "./aggregate";
import { blocks as buildBlocks, dateIt, facts, score, type ReportImages } from "./compose";
import { dayAfter, findProject, loadInputs, matchesFromProjects, newDoc, sideOf } from "./inputs";
import { bestMatch, sameTeam as sameName } from "./names";
import { ConfirmDialog } from "../components/Dialog";
import { Autosave } from "../lib/autosave";
import { ReportPreview } from "./ReportPreview";
import "./Report.css";

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
/** The report is a synthesis: at most this many pages (the engine sets it smaller to fit). */
const MAX_PAGES = 3;
const today = () => new Date().toISOString().slice(0, 10);

function heatImage(grid: Float32Array): string | undefined {
  if (!grid.some((v) => v > 0)) return undefined;
  const c = document.createElement("canvas");
  c.width = 1050;
  c.height = 700;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  const f = fitPitch(c.width, c.height, 24);
  drawPitch(ctx, f, PRINT_GRASS, PRINT_LINE);
  drawHeat(ctx, f, smooth(grid, 2));
  // Attack direction.
  ctx.strokeStyle = ctx.fillStyle = "#16191d";
  ctx.lineWidth = 3;
  const y = c.height - 8;
  ctx.beginPath();
  ctx.moveTo(c.width / 2 - 70, y);
  ctx.lineTo(c.width / 2 + 70, y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(c.width / 2 + 80, y);
  ctx.lineTo(c.width / 2 + 66, y - 7);
  ctx.lineTo(c.width / 2 + 66, y + 7);
  ctx.fill();
  return c.toDataURL("image/png");
}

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
      setCurrent(doc);
      void refresh();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const open = async (id: string) => {
    try {
      setCurrent(await api.getReport(id));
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
            : "Il report raccoglie le ultime 5 partite di una squadra: dati aperti, le tue analisi in MatchMind e una sintesi scritta da Claude. Crea il primo con «Nuovo report»."}
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title="Elimina report"
          message={
            <>
              Eliminare il report <b>{removing.name}</b>? Si perdono anche la sintesi di Claude e le note. Le gare e i tag non
              vengono toccati.
            </>
          }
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
  /** The report was deleted: nothing left to save when the editor closes. */
  isDeleted: (id: string) => boolean;
}

function ReportEditor({ initial, project, onSaved, isDeleted }: EditorProps) {
  const [doc, setDoc] = useState<ReportDoc>(initial);
  const [saved, setSaved] = useState(true);
  const [leagues, setLeagues] = useState<{ id: string; name: string }[]>([]);
  const [season, setSeason] = useState(initial.season || new Date().getFullYear());
  const [teams, setTeams] = useState<string[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [agg, setAgg] = useState<Aggregate | null>(null);
  const [images, setImages] = useState<ReportImages>({});
  const [settings, setSettings] = useState<CodebookSettings>({});
  const [espnLeagues, setEspnLeagues] = useState<{ id: string; name: string }[]>([]);
  const [logo, setLogo] = useState<string | undefined>();
  const [pdfWarning, setPdfWarning] = useState("");
  const book = useMemo(() => buildCodebook(settings), [settings]);
  const first = useRef(true);
  const savedCallback = useRef(onSaved);
  savedCallback.current = onSaved;

  useEffect(() => {
    api.openLeagues().then((r) => {
      setLeagues(r.leagues);
      if (!initial.season) setSeason(r.season);
    }).catch(() => undefined);
    api.listProjects().then(setProjects).catch(() => undefined);
    api.espnLeagues().then(setEspnLeagues).catch(() => undefined);
    api.claudeStatus().then(setClaude).catch(() => undefined);
    api.getCodebook().then((s) => setSettings(s as CodebookSettings)).catch(() => undefined);
  }, [initial.season]);

  // Autosave: shortly after the last change, and at once when the editor goes away (another report, another page),
  // so that what was just typed is never lost. Saves go one after the other, in order.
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

  const leagueId = leagues.find((l) => l.name === doc.league)?.id ?? "";
  useEffect(() => {
    if (!leagueId) return;
    api.openTeams(leagueId, season).then((r) => {
      setTeams(r.teams);
      setDoc((d) => (d.source_team && r.teams.includes(d.source_team) ? d : { ...d, source_team: bestMatch(d.team, r.teams) ?? "" }));
    }).catch((e) => setError(errorText(e)));
  }, [leagueId, season]);

  // Tags and AI analyses of the linked matches -> aggregates and heat map images.
  const linkKey = doc.matches.map((m) => `${m.project_id ?? ""}:${m.side ?? ""}`).join(",");
  useEffect(() => {
    let alive = true;
    loadInputs(doc.matches).then((inputs) => {
      if (!alive) return;
      const a = inputs.length ? aggregate(inputs, book) : null;
      setAgg(a);
      setImages(a && a.heat.matches ? { heatFP: heatImage(a.heat.FP), heatFNP: heatImage(a.heat.FNP) } : {});
    }).catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey, book]);

  // The team logo, as a data URL for the preview and the PDF.
  useEffect(() => {
    let alive = true;
    setLogo(undefined);
    if (!doc.logo) return;
    fetch(api.logoUrl(doc.logo))
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(b);
      }))
      .then((url) => alive && setLogo(url))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [doc.logo]);

  const set = (patch: Partial<ReportDoc>) => setDoc((d) => ({ ...d, ...patch }));
  // Matches already analysed in MatchMind are linked automatically (same date and teams).
  const link = (matches: ReportMatch[]) =>
    matches.map((m) => {
      const found = m.project_id ? null : findProject(m, doc.team, projects);
      return found ? { ...m, project_id: found.id, side: found.side } : m;
    });

  const loadOpen = async () => {
    if (!leagueId || !doc.source_team) return;
    setBusy("open");
    setError("");
    try {
      const form = await api.openForm(leagueId, season, doc.source_team, 5);
      set({ matches: link(form.matches), warnings: form.warnings, sources: form.sources, season, players: [], formations: [], formation: "" });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const loadEspn = async () => {
    if (!doc.espn_league || !doc.team.trim()) return;
    setBusy("espn");
    setError("");
    try {
      const form = await api.teamForm(doc.espn_league, doc.team.trim(), doc.until ? dayAfter(doc.until) : undefined);
      if (!form.matches.length) {
        // Matches skipped by ESPN (no lineups…) are said even when none is left.
        set({ warnings: form.warnings ?? [] });
        setError(`Nessuna partita giocata di ${form.team} in ${form.league_name}${doc.until ? ` fino al ${dateIt(doc.until)}` : ""}.`);
        return;
      }
      set({
        matches: link(form.matches), warnings: form.warnings, sources: form.sources, league: form.league_name,
        logo: form.logo, players: form.players, formations: form.formations, formation: form.formation, source_team: "",
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const loadProjects = () => set({ matches: matchesFromProjects(doc.team, projects), warnings: [], sources: [] });

  const writeSummary = async () => {
    setBusy("claude");
    setError("");
    try {
      const summary: ReportSummary = await api.reportSummary(doc.id, facts(doc, agg));
      set({ summary, summary_at: new Date().toISOString() });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const blocks = useMemo(() => buildBlocks(doc, agg, { ...images, logo }, today()), [doc, agg, images, logo]);
  const exportPdf = async () => {
    setBusy("pdf");
    setError("");
    setPdfWarning("");
    try {
      const file = `Report ${doc.team} ${today()}.pdf`;
      // The engine says (X-MatchMind-Warning, read by client.reportPdf) when the PDF still runs past MAX_PAGES.
      const blob = await api.reportPdf(doc.id, { blocks, title: `Report ${doc.team}`, footer: `MatchMind · Report ${doc.team}`, file_name: file, max_pages: MAX_PAGES });
      setPdfWarning(blob.warning ?? "");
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

  const teamProjects = projects.filter((p) => sideOf(p, doc.team));
  const gameTeams = [project.home_name, project.away_name].filter(Boolean);
  // Why a button cannot be used yet: said next to it (a title on a disabled button often does not show).
  const espnReason = !doc.espn_league ? "Scegli la competizione ESPN." : !doc.team.trim() ? "Scrivi il nome della squadra." : "";
  const summaryReason = !claude?.configured ? "Serve la chiave API di Claude (qui sopra)." : !doc.matches.length ? "Carica prima le partite." : "";

  return (
    <div className="report-main">
      <div className="report-form">
        <div className="report-head">
          <input className="input report-name" value={doc.name} onChange={(e) => set({ name: e.target.value })} aria-label="Nome del report" />
          <span className="muted save-ok">{saved ? "Salvato" : "Salvataggio…"}</span>
        </div>

        <section className="report-sec">
          <h3>1 · Squadra</h3>
          <div className="report-grid">
            <label className="field"><span>Squadra analizzata</span>
              <input className="input" value={doc.team} onChange={(e) => set({ team: e.target.value })} list="report-teams" />
              <datalist id="report-teams">
                {[project.home_name, project.away_name].filter(Boolean).map((t) => <option key={t} value={t} />)}
              </datalist>
            </label>
            {gameTeams.length > 0 && (
              <div className="field">
                <span>Squadre di questa gara</span>
                <div className="report-teams" role="group" aria-label="Squadre di questa gara">
                  {gameTeams.map((t) => (
                    <button key={t} className={`btn sm${sameName(t, doc.team) ? " active" : ""}`} aria-pressed={sameName(t, doc.team)} onClick={() => set({ team: t, name: `${t} · ultime 5` })}>{t}</button>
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
            <label className="field"><span>Partite fino al</span>
              <input className="input" type="date" value={doc.until ?? ""} onChange={(e) => set({ until: e.target.value })} />
            </label>
          </div>
          <div className="report-actions">
            <button className="btn primary sm" onClick={() => void loadEspn()} disabled={!!espnReason || busy === "espn"}>
              {busy === "espn" ? "Scarico da ESPN…" : "Carica le ultime 5 (ESPN)"}
            </button>
            <button className="btn sm" onClick={loadProjects} disabled={!teamProjects.length} title="Le gare in MatchMind in cui compare la squadra">
              Usa le gare in MatchMind ({teamProjects.length})
            </button>
            {espnReason && <span className="hint report-reason">{espnReason}</span>}
          </div>
          <p className="muted">Da ESPN: risultati, moduli, rosa con minuti e gol, statistiche di squadra e logo; xG e PPDA da Understat quando c'è. Le gare già analizzate in MatchMind si collegano da sole.</p>
          <details className="report-more">
            <summary className="muted">Altra fonte: football-data.co.uk</summary>
            <div className="report-grid">
              <label className="field"><span>Campionato</span>
                <select className="select" value={doc.league} onChange={(e) => set({ league: e.target.value, source_team: "" })}>
                  <option value="">Nessuno</option>
                  {leagues.map((l) => <option key={l.id} value={l.name}>{l.name}</option>)}
                </select>
              </label>
              {leagueId && (
                <>
                  <label className="field"><span>Stagione</span>
                    <select className="select" value={season} onChange={(e) => setSeason(Number(e.target.value))}>
                      {[0, 1].map((k) => { const y = new Date().getFullYear() - k; return <option key={y} value={y}>{y}/{String((y + 1) % 100).padStart(2, "0")}</option>; })}
                    </select>
                  </label>
                  <label className="field"><span>Nome nei dati aperti</span>
                    <select className="select" value={doc.source_team} onChange={(e) => set({ source_team: e.target.value })} disabled={!teams.length}>
                      <option value="">{teams.length ? "Scegli la squadra" : "Elenco non disponibile"}</option>
                      {teams.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </label>
                </>
              )}
            </div>
            {leagueId && (
              <div className="report-actions">
                <button className="btn sm" onClick={() => void loadOpen()} disabled={!doc.source_team || busy === "open"}>
                  {busy === "open" ? "Scarico…" : "Carica le ultime 5 partite"}
                </button>
                {!doc.source_team && <span className="hint report-reason">Scegli prima il nome della squadra nei dati aperti.</span>}
              </div>
            )}
          </details>
        </section>

        <section className="report-sec">
          <h3>2 · Partite</h3>
          {!doc.matches.length ? (
            <p className="muted">Nessuna partita: caricale dal punto 1.</p>
          ) : (
            <table className="report-table">
              <thead><tr><th>Data</th><th>Avversario</th><th>Ris.</th><th>Gara in MatchMind (tag e AI)</th><th /></tr></thead>
              <tbody>
                {doc.matches.map((m, i) => (
                  <tr key={`${m.date}-${i}`}>
                    <td className="tabular">{dateIt(m.date)}</td>
                    <td>{m.opponent} <span className="muted">({m.venue || "–"})</span></td>
                    <td className="tabular">{score(m)} {m.result}</td>
                    <td>
                      <select
                        className="select sm"
                        value={m.project_id ?? ""}
                        onChange={(e) => {
                          const p = projects.find((x) => x.id === e.target.value);
                          const matches = [...doc.matches];
                          matches[i] = { ...m, project_id: p?.id ?? null, side: p ? sideOf(p, doc.team) : null };
                          set({ matches });
                        }}
                      >
                        <option value="">— solo dati partita</option>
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
          {agg && <p className="muted">Dai video: {agg.matches} partite con tag, {Math.round(agg.seconds / 60)} minuti di momenti, heat map da {agg.heat.matches} partite con pre-analisi AI.</p>}
        </section>

        <section className="report-sec">
          <h3>3 · Sintesi scritta da Claude</h3>
          <ClaudeKey status={claude} onChange={setClaude} />
          <div className="report-actions">
            <button className="btn primary sm" onClick={() => void writeSummary()} disabled={!!summaryReason || busy === "claude"}>
              {busy === "claude" ? "Claude sta scrivendo… (fino a un minuto)" : doc.summary ? "Riscrivi la sintesi" : "Scrivi la sintesi"}
            </button>
            {summaryReason ? <span className="hint report-reason">{summaryReason}</span> : <span className="muted">A Claude vanno solo numeri e conteggi, mai i video.</span>}
          </div>
          {doc.summary && <SummaryEditor summary={doc.summary} onChange={(summary) => set({ summary })} />}
        </section>

        <section className="report-sec">
          <h3>4 · Note dell'analista</h3>
          <textarea className="input report-notes" value={doc.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Osservazioni tue: entrano nel PDF e Claude le tiene in conto." />
        </section>

        {error && <p className="report-error">{error}</p>}
      </div>

      <div className="report-preview-col">
        <div className="report-preview-bar">
          <span className="muted">Anteprima</span>
          <div className="report-actions">
            {!doc.matches.length && <span className="hint report-reason">Carica prima le partite.</span>}
            <button className="btn primary sm" onClick={() => void exportPdf()} disabled={!doc.matches.length || busy === "pdf"}>
              {busy === "pdf" ? "Creo il PDF…" : "Esporta PDF"}
            </button>
          </div>
        </div>
        {pdfWarning && <p className="report-warn report-pdf-warn" role="status">{pdfWarning}</p>}
        {doc.matches.length ? (
          <ReportPreview blocks={blocks} />
        ) : (
          <div className="report-preview-empty">
            <b>Carica le partite per vedere l'anteprima</b>
            <span>Qui compare il report come sarà nel PDF (al massimo {MAX_PAGES} pagine).</span>
          </div>
        )}
      </div>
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
      <p className="muted">
        Serve una chiave API di Anthropic: platform.claude.com → Settings → API keys. Resta salvata solo su questo Mac.
      </p>
      <div className="report-actions">
        <input className="input" type="password" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <button className="btn sm" disabled={!key.trim()} onClick={() => api.setClaudeKey(key.trim()).then((s) => { setKey(""); onChange(s); }).catch((e) => setError(errorText(e)))}>
          Salva chiave
        </button>
      </div>
      {error && <p className="report-error">{error}</p>}
    </div>
  );
}

const TEXT_FIELDS: [keyof ReportSummary, string][] = [
  ["sintesi", "Sintesi"],
  ["fase_possesso", "Fase di possesso"],
  ["fase_non_possesso", "Fase di non possesso"],
  ["transizioni", "Transizioni"],
  ["palle_inattive", "Palle inattive"],
];
const LIST_FIELDS: [keyof ReportSummary, string][] = [
  ["punti_forza", "Punti di forza (uno per riga)"],
  ["punti_deboli", "Punti deboli (uno per riga)"],
  ["indicazioni", "Indicazioni (una per riga)"],
];

function SummaryEditor({ summary, onChange }: { summary: ReportSummary; onChange: (s: ReportSummary) => void }) {
  return (
    <div className="report-summary">
      {TEXT_FIELDS.map(([k, label]) => (
        <label key={k} className="field"><span>{label}</span>
          <textarea className="input" rows={k === "sintesi" ? 5 : 3} value={summary[k] as string} onChange={(e) => onChange({ ...summary, [k]: e.target.value })} />
        </label>
      ))}
      {LIST_FIELDS.map(([k, label]) => (
        <label key={k} className="field"><span>{label}</span>
          <textarea className="input" rows={4} value={(summary[k] as string[]).join("\n")} onChange={(e) => onChange({ ...summary, [k]: e.target.value.split("\n").filter((x, i, all) => x.trim() || i < all.length - 1) })} />
        </label>
      ))}
    </div>
  );
}
