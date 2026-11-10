import { useEffect, useMemo, useRef, useState } from "react";
import type { AnalysisData, AnalysisInfo } from "../api/types";
import { Dialog } from "../components/Dialog";
import type { PreviewIn, PreviewOut } from "./phasePreview.worker";
import { DEFAULT_RULES, isDefault, mergeRules, phaseSummary, RULE_GROUPS, ruleProblems, type PhaseRules, type PhaseSummary } from "./rules";
import { propose } from "./proposals";
import "./PhaseRulesDialog.css";

interface Props {
  rules: PhaseRules;
  /** The pre-analysis of the video on screen, for the preview; without it the rules can still be set. */
  analysis: { data: AnalysisData; map: AnalysisInfo["team_map"]; names: { home: string; away: string } } | null;
  onSave: (rules: PhaseRules, remake: boolean) => Promise<void>;
  onClose: () => void;
}

const ATTACK_NAMES: Record<string, string> = { costruzione_bassa: "Costruzione bassa", sviluppo_medio: "Sviluppo medio", sviluppo_alto: "Sviluppo alto", gioco_diretto: "Gioco diretto" };
const DEFENSE_NAMES: Record<string, string> = { blocco_basso: "Blocco basso", blocco_medio: "Blocco medio", pressing_alto: "Pressing alto", difesa_palla_lunga: "Difesa palla lunga" };
const TRANSITION_NAMES: Record<string, string> = { contropiede: "Contropiede", consolidamento: "Consolidamento" };
const EVENT_NAMES: Record<string, string> = { tiro: "Tiri", cross: "Cross", ingresso_area: "Ingressi in area" };

/** The rules of the proposals: metres on a pitch, a preview on this match, and back to the defaults at any time. */
export function PhaseRulesDialog({ rules, analysis, onSave, onClose }: Props) {
  const [draft, setDraft] = useState<PhaseRules>(rules);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const problems = ruleProblems(draft);
  const set = (patch: Partial<PhaseRules>) => setDraft((d) => ({ ...d, ...patch }));
  const preview = usePreview(analysis, draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(rules);

  const save = async (remake: boolean) => {
    setBusy(true);
    setError("");
    try {
      await onSave(mergeRules(draft), remake);
      onClose();
    } catch {
      setError("Non sono riuscito a salvare le regole.");
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Regole delle proposte AI"
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn danger" onClick={() => setDraft({ ...DEFAULT_RULES })} disabled={isDefault(draft)}>Ripristina predefinite</button>
          <span className="pr-spacer" />
          <button className="btn" onClick={onClose}>Annulla</button>
          <button className="btn" onClick={() => void save(false)} disabled={busy || problems.length > 0 || !changed}>Salva</button>
          <button className="btn primary" onClick={() => void save(true)} disabled={busy || problems.length > 0 || !analysis}
            title={analysis ? "Salva e rifà le proposte con queste regole" : "Serve prima la pre-analisi AI"}>
            Salva e rifai le proposte
          </button>
        </>
      }
    >
      <p className="muted hint">
        Valgono per tutte le gare di questo programma: ogni staff ha le sue. I valori di partenza sono provvisori, da tarare sulle tue revisioni.
        Cambiarli non rifà la pre-analisi: le proposte si ricalcolano in qualche secondo.
      </p>
      {error && <div className="notice error">{error}</div>}
      {problems.map((p) => <div key={p} className="notice error">{p}</div>)}

      <PitchScheme rules={draft} />

      <div className="pr-body">
        <div className="pr-fields">
          {RULE_GROUPS.map((g) => (
            <section key={g.title} className="pr-group">
              <h3>{g.title}</h3>
              {g.note && <p className="muted hint">{g.note}</p>}
              {g.fields.map((f) => {
                const scale = f.scale ?? 1;
                const value = Math.round(draft[f.key] * scale * 100) / 100;
                const isDiff = draft[f.key] !== DEFAULT_RULES[f.key];
                return (
                  <label key={f.key} className="pr-row" title={f.hint}>
                    <span className="pr-label">{f.label}</span>
                    <input
                      className={`input pr-num${isDiff ? " changed" : ""}`}
                      type="number"
                      min={f.min * scale}
                      max={f.max * scale}
                      step={f.step * scale}
                      value={value}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n)) set({ [f.key]: n / scale } as Partial<PhaseRules>);
                      }}
                    />
                    <span className="pr-unit muted">{f.unit}</span>
                    {isDiff && <span className="pr-default muted" title="Valore predefinito">({DEFAULT_RULES[f.key] * scale})</span>}
                  </label>
                );
              })}
              {g.title.startsWith("Informazioni") && (
                <label className="check pr-check">
                  <input type="checkbox" checked={draft.fillLabels} onChange={(e) => set({ fillLabels: e.target.checked })} />
                  <span>Compila «Pressione avversaria» (libera / contrastata) nella costruzione bassa e nello sviluppo medio</span>
                </label>
              )}
            </section>
          ))}
        </div>
        <aside className="pr-preview">
          <h3>Su questa gara</h3>
          <Preview state={preview} />
        </aside>
      </div>
    </Dialog>
  );
}

/** The thresholds on a pitch, as the analyst thinks of them: metres from the own goal. */
function PitchScheme({ rules }: { rules: PhaseRules }) {
  const L = 105;
  const bands = (marks: { at: number; label: string; color: string }[], y: number) =>
    marks.map((m, i) => {
      const start = i === 0 ? 0 : marks[i - 1].at;
      return (
        <g key={m.label}>
          <rect x={start} y={y} width={m.at - start} height={9} fill={m.color} />
          <text x={(start + m.at) / 2} y={y + 6} className="pr-band-text" textAnchor="middle">{m.label}</text>
          {i < marks.length - 1 && <text x={m.at} y={y - 1.2} className="pr-tick" textAnchor="middle">{m.at} m</text>}
        </g>
      );
    });
  return (
    <svg className="pr-scheme" viewBox="-2 -2 109 90" role="img" aria-label="Soglie sul campo">
      <rect x={0} y={0} width={L} height={40} className="pr-pitch" />
      <line x1={L / 2} y1={0} x2={L / 2} y2={40} className="pr-line" />
      <circle cx={L / 2} cy={20} r={6} className="pr-line" />
      <rect x={0} y={9} width={16.5} height={22} className="pr-line" />
      <rect x={L - 16.5} y={9} width={16.5} height={22} className="pr-line" />
      {[rules.lineLowM, rules.lineHighM].map((x) => <line key={x} x1={x} y1={0} x2={x} y2={40} className="pr-threshold" />)}
      <text x={0.8} y={4.5} className="pr-note">porta di chi ha la palla ←</text>
      <text x={L - 0.8} y={4.5} className="pr-note" textAnchor="end">→ verso la porta avversaria</text>
      <text x={0} y={50.5} className="pr-caption">Senza palla: linea di chi difende, metri dalla sua porta</text>
      {bands([
        { at: rules.lineLowM, label: "basso", color: "#3b5b8c" },
        { at: rules.lineHighM, label: "medio", color: "#4f8a6b" },
        { at: L, label: "alto (pressing o medio)", color: "#b07a3a" },
      ], 56)}
      <text x={0} y={71} className="pr-caption">Con palla: zona della palla, metri dalla porta di chi attacca</text>
      {bands([
        { at: rules.buildUpEndM, label: "costruzione", color: "#3b5b8c" },
        { at: rules.finalThirdStartM, label: "sviluppo medio", color: "#4f8a6b" },
        { at: L, label: "sviluppo alto", color: "#b07a3a" },
      ], 76)}
    </svg>
  );
}

type PreviewState = { status: "none" } | { status: "wait" } | { status: "ready"; summary: PhaseSummary; seconds: number } | { status: "error"; message: string };

/**
 * The proposals under the draft rules, computed away from the page; the page's own copy of the code is the fallback.
 * `analysis` must keep its identity between renders (the page memoises it): a new object restarts the worker.
 */
function usePreview(analysis: Props["analysis"], draft: PhaseRules): PreviewState {
  const [state, setState] = useState<PreviewState>(analysis ? { status: "wait" } : { status: "none" });
  const worker = useRef<Worker | null | undefined>(undefined);
  const latest = useRef(0);
  const key = useMemo(() => JSON.stringify(draft), [draft]);

  useEffect(() => {
    if (!analysis) return;
    let w: Worker | null = null;
    try {
      w = new Worker(new URL("./phasePreview.worker.ts", import.meta.url), { type: "module" });
      w.postMessage({ type: "data", data: analysis.data, map: analysis.map, names: analysis.names } satisfies PreviewIn);
      w.onmessage = ({ data }: MessageEvent<PreviewOut>) => {
        if (data.id !== latest.current) return;
        setState("summary" in data ? { status: "ready", summary: data.summary, seconds: data.ms / 1000 } : { status: "error", message: "error" in data ? data.error : "Anteprima non riuscita" });
      };
      w.onerror = () => {
        w?.terminate();
        worker.current = null;
      };
    } catch {
      w = null;
    }
    worker.current = w;
    return () => w?.terminate();
  }, [analysis]);

  useEffect(() => {
    if (!analysis) return;
    setState({ status: "wait" });
    const id = ++latest.current;
    const timer = window.setTimeout(() => {
      const w = worker.current;
      if (w) {
        w.postMessage({ type: "run", id, rules: JSON.parse(key) } satisfies PreviewIn);
        return;
      }
      // No worker (a browser that does not allow it): on the page, once the "wait" notice has been drawn.
      window.setTimeout(() => {
        if (id !== latest.current) return;
        const started = Date.now();
        const tags = propose({ data: analysis.data, map: analysis.map, videoId: "preview", names: analysis.names, rules: JSON.parse(key) });
        setState({ status: "ready", summary: phaseSummary(tags), seconds: (Date.now() - started) / 1000 });
      }, 30);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [key, analysis]);
  return state;
}

function Preview({ state }: { state: PreviewState }) {
  if (state.status === "none") return <p className="muted hint">Serve la pre-analisi di questa gara per vedere l'effetto delle regole. Le regole si possono impostare lo stesso.</p>;
  if (state.status === "wait") return <p className="muted hint"><span className="spinner pr-spin" /> Calcolo le proposte…</p>;
  if (state.status === "error") return <div className="notice error">{state.message}</div>;
  const s = state.summary;
  const block = (title: string, names: Record<string, string>, rows: Record<string, { n: number; seconds: number }>) => (
    <div className="pr-sum">
      <h4>{title}</h4>
      {Object.entries(names).map(([key, label]) => {
        const r = rows[key] ?? { n: 0, seconds: 0 };
        return (
          <div key={key} className="pr-sum-row">
            <span>{label}</span>
            <b className="tabular">{r.n}</b>
            <span className="muted tabular">{Math.round(r.seconds / 60)} min</span>
          </div>
        );
      })}
    </div>
  );
  const pressed = s.pressure.contrastata ?? 0;
  const free = s.pressure.libera ?? 0;
  return (
    <>
      <p className="muted hint">{s.total} proposte di momenti, calcolate in {state.seconds.toFixed(1).replace(".", ",")} s.</p>
      {block("Senza palla", DEFENSE_NAMES, s.defense)}
      {block("Con palla", ATTACK_NAMES, s.attack)}
      {block("Dopo un recupero", TRANSITION_NAMES, s.transitions)}
      <div className="pr-sum">
        <h4>Eventi dal percorso della palla</h4>
        {Object.entries(EVENT_NAMES).map(([key, label]) => (
          <div key={key} className="pr-sum-row"><span>{label}</span><b className="tabular">{s.events?.[key] ?? 0}</b><span /></div>
        ))}
      </div>
      {pressed + free > 0 && (
        <div className="pr-sum">
          <h4>Pressione sul portatore</h4>
          <div className="pr-sum-row"><span>Libera</span><b className="tabular">{free}</b><span /></div>
          <div className="pr-sum-row"><span>Contrastata</span><b className="tabular">{pressed}</b><span /></div>
        </div>
      )}
    </>
  );
}
