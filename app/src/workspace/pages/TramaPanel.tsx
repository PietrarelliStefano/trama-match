import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, type TramaModel, type TramaSent, type TramaStatus, type TramaTeam } from "../../api/client";
import type { Project, TagEvent } from "../../api/types";
import { buildCodebook, type CodebookSettings } from "../../analysis/codebook";
import { buildSummary, OUTCOMES, tagRows, type Outcome, type TagMapping } from "../../analysis/tramaSummary";
import { notify } from "../../lib/notify";
import "./TramaPanel.css";
import { Select } from "../../components/Select";

const PHASES: Record<string, string> = {
  possession: "Fase offensiva",
  non_possession: "Fase difensiva",
  transition_pos: "Transizione positiva",
  transition_neg: "Transizione negativa",
  set_pieces: "Palle inattive",
};
const message = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

/**
 * Link to the Trama suite (Gara › Trama): sign-in, the team the analyses go to, tag → principle mapping and the
 * summary by principle with «Invia a Trama». Without a link nothing here calls the network.
 */
export function TramaPanel({ project }: { project: Project }) {
  const [status, setStatus] = useState<TramaStatus | null>(null);
  const [model, setModel] = useState<TramaModel>({});
  const [mapping, setMapping] = useState<TagMapping>({});
  const [events, setEvents] = useState<TagEvent[]>([]);
  const [book, setBook] = useState(() => buildCodebook());
  const [teams, setTeams] = useState<TramaTeam[] | null>(null);
  const [sent, setSent] = useState<TramaSent>({ state: "never" });
  const [form, setForm] = useState({ url: "", key: "" });
  const [score, setScore] = useState<{ for: string; against: string }>({ for: "", against: "" });
  const [eventId, setEventId] = useState("");
  const [calendar, setCalendar] = useState<{ event_id: string; starts_at: string; opponent: string | null }[]>([]);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const team = project.analysis_team || "home";

  const refresh = useCallback(async () => {
    const s = await api.tramaStatus();
    setStatus(s);
    return s;
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [s, m, map, ev, settings, last] = await Promise.all([
          refresh(), api.tramaModel(), api.tramaMapping(), api.listEvents(project.id),
          api.getCodebook().catch(() => ({})), api.tramaSent(project.id),
        ]);
        if (!live) return;
        setModel(m);
        setMapping(map);
        setEvents(ev);
        setBook(buildCodebook(settings as CodebookSettings));
        setSent(last);
        setForm({ url: s.url, key: "" });
        if (s.linked && s.team_id) {
          void api.tramaModel(true).then((fresh) => live && setModel(fresh), () => undefined);
          void api.tramaFlush().then(() => live && void refresh(), () => undefined);
        }
      } catch (e) {
        if (live) setError(message(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [project.id, refresh]);

  // After «Collega» the sign-in happens in the system browser: wait here until the engine has the session.
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(async () => {
      const s = await refresh().catch(() => null);
      if (s?.linked) {
        setWaiting(false);
        setTeams(await api.tramaTeams().catch(() => []));
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [waiting, refresh]);

  const principles = useMemo(() => model.principles ?? [], [model.principles]);
  const known = useMemo(() => new Set(principles.map((p) => p.id)), [principles]);
  const rows = useMemo(() => tagRows(events, team, book), [events, team, book]);
  const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.min(99, Math.round(Number(v)) || 0)));
  const summary = useMemo(
    () =>
      buildSummary({
        project, events, team, book, mapping, knownPrinciples: known, eventId: eventId || null,
        score: { for: num(score.for), against: num(score.against) },
      }),
    [project, events, team, book, mapping, known, eventId, score],
  );
  const principleName = (id: string) => principles.find((p) => p.id === id)?.name ?? "Principio non più nel modello";

  useEffect(() => {
    if (!status?.linked || !status.team_id || !summary.body.played_on) return;
    void api.tramaSuggestEvent(summary.body.played_on, summary.body.opponent).then(setCalendar, () => setCalendar([]));
  }, [status?.linked, status?.team_id, summary.body.played_on, summary.body.opponent]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const setTag = (key: string, patch: Partial<{ principle_id: string; outcome: Outcome }>) => {
    const next = { ...mapping };
    const row = { principle_id: next[key]?.principle_id ?? "", outcome: next[key]?.outcome ?? ("negative" as Outcome), ...patch };
    if (row.principle_id) next[key] = row;
    else delete next[key];
    setMapping(next);
    void api.saveTramaMapping(next).catch((e) => setError(message(e)));
  };

  if (!status) return <section className="panel trama-panel">{error ? <div className="notice error">{error}</div> : <p className="muted">Caricamento…</p>}</section>;

  return (
    <div className="trama-panel">
      <section className="panel">
        <div className="panel-head">
          <h3>Collegamento a Trama</h3>
          {status.linked && <span className="trama-ok">Collegato{status.email ? ` come ${status.email}` : ""}</span>}
        </div>
        <div className="panel-body trama-grid">
          {!status.keychain && (
            <div className="notice">Su questo computer manca il Portachiavi: il collegamento si fa dall'app per Mac.</div>
          )}
          {!status.linked && (
            <>
              <p className="muted">
                Collegando Trama Match all'account Trama, i principi del modello di gioco arrivano qui e il riepilogo della
                partita (solo conteggi per principio: nessun video, nome o traccia) va in Trama Train. Senza collegamento
                Trama Match resta com'è, tutto sul tuo Mac.
              </p>
              <label className="field">
                <span>Indirizzo di Trama (https://…supabase.co)</span>
                <input className="input" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
              </label>
              <label className="field">
                <span>Chiave pubblica di Trama{status.configured ? " (già salvata: lascia vuoto per tenerla)" : ""}</span>
                <input className="input" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
              </label>
              <div className="trama-actions">
                <button
                  className="btn primary"
                  disabled={busy || waiting || !status.keychain || !(form.url && (form.key || status.configured))}
                  onClick={() =>
                    run(async () => {
                      if (form.key) setStatus(await api.tramaSettings(form));
                      await api.tramaLogin();
                      setWaiting(true);
                    })
                  }
                >
                  {waiting ? "Completa l'accesso nel browser…" : "Collega a Trama"}
                </button>
                {waiting && (
                  <button className="btn ghost bordered" onClick={() => setWaiting(false)}>
                    Annulla
                  </button>
                )}
              </div>
            </>
          )}
          {status.linked && (
            <>
              <div className="trama-row">
                <span>
                  Squadra: <b>{status.team_name || "da scegliere"}</b>
                  {status.principles > 0 && <span className="muted"> · {status.principles} principi nel modello di gioco</span>}
                  {status.queued > 0 && <span className="muted"> · {status.queued} riepiloghi in attesa di rete</span>}
                </span>
                <span className="trama-actions">
                  <button className="btn sm ghost bordered" disabled={busy} onClick={() => run(async () => setTeams(await api.tramaTeams()))}>
                    Cambia squadra
                  </button>
                  <button className="btn sm ghost bordered" disabled={busy} onClick={() => run(async () => setModel(await api.tramaModel(true)))}>
                    Aggiorna il modello
                  </button>
                  <button className="btn sm ghost danger" disabled={busy} onClick={() => run(async () => { setStatus(await api.tramaLogout()); setTeams(null); })}>
                    Scollega
                  </button>
                </span>
              </div>
              {teams && (
                <div className="trama-teams">
                  {teams.length === 0 && <span className="muted">Nessuna squadra con Trama Match attivo per questo account.</span>}
                  {teams.map((t) => (
                    <button
                      key={t.team_id}
                      className={`btn${t.team_id === status.team_id ? " on" : ""}`}
                      disabled={busy}
                      onClick={() => run(async () => { setStatus(await api.tramaTeam(t)); setModel(await api.tramaModel()); setTeams(null); })}
                    >
                      {t.team_name}
                      {t.org_name ? ` · ${t.org_name}` : ""}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          {error && <div className="notice error">{error}</div>}
        </div>
      </section>

      {principles.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h3>Tag di questa partita → principi</h3>
            <span className="muted">vale per tutte le gare</span>
          </div>
          <div className="panel-body">
            {rows.length === 0 ? (
              <p className="muted">Nessun tag confermato in questa gara: tagga in Analisi, poi torna qui.</p>
            ) : (
              <table className="trama-table">
                <thead>
                  <tr>
                    <th>Tag</th>
                    <th className="num">Clip</th>
                    <th>Principio</th>
                    <th>Esito</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key}>
                      <td>{r.name}</td>
                      <td className="num tabular">{r.clips}</td>
                      <td>
                        <Select className="select" aria-label={`Principio per ${r.name}`} value={mapping[r.key]?.principle_id ?? ""} onChange={(value) => setTag(r.key, { principle_id: value })}>
                          <option value="">— non inviare —</option>
                          {Object.entries(PHASES).map(([phase, label]) => (
                            <optgroup key={phase} label={label}>
                              {principles.filter((p) => p.phase === phase).map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.parent_id ? "· " : ""}
                                  {p.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </Select>
                      </td>
                      <td>
                        <Select className="select" aria-label={`Esito per ${r.name}`} disabled={!mapping[r.key]} value={mapping[r.key]?.outcome ?? "negative"} onChange={(value) => setTag(r.key, { outcome: value as Outcome })}>
                          {OUTCOMES.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.label}
                            </option>
                          ))}
                        </Select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {principles.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h3>Riepilogo per principi</h3>
            <span className="muted">
              {sent.state === "sent" && sent.sent_at ? `inviato il ${new Date(sent.sent_at).toLocaleString("it-IT")}` : sent.state === "queued" ? "in attesa di rete" : "mai inviato"}
            </span>
          </div>
          <div className="panel-body trama-grid">
            <p className="muted">
              Contro {summary.body.opponent} · {summary.body.played_on || "data della gara mancante"} · {summary.body.analyzed_minutes}′ di video. È esattamente ciò che viene inviato.
            </p>
            {summary.body.findings.length === 0 ? (
              <p className="muted">Ancora nessun tag collegato a un principio.</p>
            ) : (
              <table className="trama-table">
                <thead>
                  <tr>
                    <th>Principio</th>
                    <th>Esito</th>
                    <th className="num">Clip</th>
                    <th className="num">Secondi</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.body.findings.map((f) => (
                    <tr key={`${f.principle_id}${f.outcome}`}>
                      <td>{principleName(f.principle_id)}</td>
                      <td>{OUTCOMES.find((o) => o.id === f.outcome)?.label}</td>
                      <td className="num tabular">{f.clip_count}</td>
                      <td className="num tabular">{f.total_seconds}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {summary.stale.length > 0 && <div className="notice">Tag collegati a principi non più nel modello di gioco (non inviati): {summary.stale.join(", ")}.</div>}
            <div className="trama-row">
              <label className="field">
                <span>Gol fatti</span>
                <input className="input trama-num" inputMode="numeric" value={score.for} onChange={(e) => setScore({ ...score, for: e.target.value })} />
              </label>
              <label className="field">
                <span>Gol subiti</span>
                <input className="input trama-num" inputMode="numeric" value={score.against} onChange={(e) => setScore({ ...score, against: e.target.value })} />
              </label>
              {calendar.length > 0 && (
                <label className="field">
                  <span>Partita nel calendario di Trama</span>
                  <Select className="select" value={eventId} onChange={(value) => setEventId(value)}>
                    <option value="">Non collegare</option>
                    {calendar.map((c) => (
                      <option key={c.event_id} value={c.event_id}>
                        {new Date(c.starts_at).toLocaleDateString("it-IT")} · {c.opponent ?? "partita"}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
            </div>
            <div className="trama-actions">
              <button
                className="btn primary"
                disabled={busy || !status.linked || !status.team_id || !summary.body.played_on || summary.body.findings.length === 0}
                onClick={() =>
                  run(async () => {
                    const result = await api.tramaSend(project.id, summary.body);
                    setSent(result);
                    await refresh();
                    notify(result.state === "sent" ? "Riepilogo inviato a Trama" : "Senza rete: il riepilogo parte alla prossima connessione");
                  })
                }
              >
                {sent.state === "never" ? "Invia a Trama" : "Invia di nuovo a Trama"}
              </button>
              {!status.linked && <span className="muted">Collega Trama Match per inviare.</span>}
              {status.linked && !summary.body.played_on && <span className="muted">Imposta la data della gara per inviare.</span>}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
