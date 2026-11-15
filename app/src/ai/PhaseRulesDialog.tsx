import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { AnalysisData, AnalysisInfo } from "../api/types";
import { ConfirmDialog, Dialog, useCloseGuard } from "../components/Dialog";
import { FileBrowser } from "../components/FileBrowser";
import { download } from "../analysis/exporters";
import type { PreviewIn, PreviewOut } from "./phasePreview.worker";
import { changedRules, DEFAULT_RULES, phaseSummary, RULE_GROUPS, ruleProblems, type PhaseRules, type PhaseSummary } from "./rules";
import {
  effectiveRules,
  nameProblem,
  newProfileId,
  overridesFor,
  profileFile,
  profileFileName,
  profileOf,
  readProfileFile,
  ruleSource,
  uniqueName,
  withImported,
  type MatchRules,
  type RulesSettings,
} from "./ruleProfiles";
import { propose } from "./proposals";
import "./PhaseRulesDialog.css";

/** What the dialog gives back: the profiles of the installation and this match's choice. */
export interface RulesChoice {
  settings: RulesSettings;
  /** "" = the installation's default profile. */
  profile: string;
  overrides: Partial<PhaseRules>;
}

interface Props {
  settings: RulesSettings;
  /** This match's choice (the project's rules_profile / rules_overrides). */
  match: MatchRules;
  /** The pre-analysis of the video on screen, for the preview; without it the rules can still be set. */
  analysis: { data: AnalysisData; map: AnalysisInfo["team_map"]; names: { home: string; away: string } } | null;
  onSave: (choice: RulesChoice, remake: boolean) => Promise<void>;
  onClose: () => void;
}

const ATTACK_NAMES: Record<string, string> = { costruzione_bassa: "Costruzione bassa", sviluppo_medio: "Sviluppo medio", sviluppo_alto: "Sviluppo alto", gioco_diretto: "Gioco diretto" };
const DEFENSE_NAMES: Record<string, string> = { blocco_basso: "Blocco basso", blocco_medio: "Blocco medio", pressing_alto: "Pressing alto", difesa_palla_lunga: "Difesa palla lunga" };
const TRANSITION_NAMES: Record<string, string> = { contropiede: "Contropiede", consolidamento: "Consolidamento" };
const EVENT_NAMES: Record<string, string> = { tiro: "Tiri", cross: "Cross", ingresso_area: "Ingressi in area" };

type Scope = "profile" | "match";
type Naming = { mode: "new" | "rename" | "duplicate"; name: string } | null;

function shownValue(key: keyof PhaseRules, v: number | boolean): string {
  if (typeof v === "boolean") return v ? "sì" : "no";
  const f = RULE_GROUPS.flatMap((g) => g.fields).find((x) => x.key === key);
  return String(Math.round(v * (f?.scale ?? 1) * 100) / 100).replace(".", ",");
}

/**
 * The rules of the proposals: named profiles for all matches, values of this match only on top of its profile,
 * metres on a pitch, a preview on this match, profiles to and from a file.
 */
export function PhaseRulesDialog({ settings: savedSettings, match, analysis, onSave, onClose }: Props) {
  const [settings, setSettings] = useState<RulesSettings>(savedSettings);
  const [profileId, setProfileId] = useState<string>(match.rules_profile ?? "");
  const [overrides, setOverrides] = useState<Partial<PhaseRules>>(() => effectiveRules(savedSettings, match).overrides);
  const [scope, setScope] = useState<Scope>(() => (Object.keys(effectiveRules(savedSettings, match).overrides).length ? "match" : "profile"));
  const [naming, setNaming] = useState<Naming>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pickFolder, setPickFolder] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notices, setNotices] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const draftMatch: MatchRules = { rules_profile: profileId, rules_overrides: JSON.stringify(overrides) };
  const eff = effectiveRules(settings, draftMatch);
  const profile = eff.profile;
  const isDefaultProfile = profile.id === settings.default;
  // What the fields show: the profile alone, or what this match uses.
  const shown: PhaseRules = scope === "profile" ? eff.profileRules : eff.rules;
  const problems = ruleProblems(eff.rules);
  const preview = usePreview(analysis, eff.rules);
  const savedEff = effectiveRules(savedSettings, match);
  const changed =
    JSON.stringify(settings) !== JSON.stringify(savedSettings) ||
    (profileId || "") !== (match.rules_profile || "") ||
    JSON.stringify(eff.overrides) !== JSON.stringify(savedEff.overrides);

  const setProfileValues = (values: Partial<PhaseRules>) =>
    setSettings((s) => ({ ...s, profiles: s.profiles.map((p) => (p.id === profile.id ? { ...p, values } : p)) }));

  const set = (patch: Partial<PhaseRules>) => {
    if (scope === "profile") {
      setProfileValues(changedRules({ ...eff.profileRules, ...patch }));
      // A value set for all the matches of the profile is no longer this match's own.
      setOverrides((o) => {
        const next = { ...o };
        for (const k of Object.keys(patch) as (keyof PhaseRules)[]) delete next[k];
        return next;
      });
    } else {
      setOverrides(overridesFor({ ...eff.rules, ...patch }, eff.profileRules));
    }
  };

  /** This match uses `id` ("" when it is the installation's default, so it follows a later change of default). */
  const chooseProfile = (id: string) => {
    setProfileId(id === settings.default ? "" : id);
    setNotices([]);
  };

  const commitName = () => {
    if (!naming) return;
    const problem = nameProblem(settings, naming.name, naming.mode === "rename" ? profile.id : undefined);
    if (problem) return;
    const name = naming.name.trim();
    if (naming.mode === "rename") {
      setSettings((s) => ({ ...s, profiles: s.profiles.map((p) => (p.id === profile.id ? { ...p, name } : p)) }));
    } else {
      // «Nuovo»: from the rules this match uses now (its own values go into the profile); «Duplica»: the profile alone.
      const values = naming.mode === "new" ? changedRules(eff.rules) : { ...profile.values };
      const id = newProfileId(settings, name);
      setSettings((s) => ({ ...s, profiles: [...s.profiles, { id, name, values }] }));
      setProfileId(id);
      if (naming.mode === "new") setOverrides({});
      setScope("profile");
    }
    setNaming(null);
  };

  const deleteProfile = () => {
    const rest = settings.profiles.filter((p) => p.id !== profile.id);
    setSettings((s) => ({ ...s, profiles: rest }));
    setProfileId("");
    setConfirmDelete(false);
    setNotices([`Profilo «${profile.name}» eliminato (al salvataggio). Questa gara e quelle che lo usavano passano a «${profileOf({ ...settings, profiles: rest }).name}».`]);
  };

  const exportFile = async (folder?: string) => {
    const health = await api.health().catch(() => null);
    const content = profileFile(profile, health?.version ?? "");
    if (!folder) {
      download(profileFileName(profile), JSON.stringify(content, null, 2), "application/json");
      setNotices([`Profilo «${profile.name}» scaricato come «${profileFileName(profile)}». Se il file non compare, usa «Salva in una cartella…».`]);
      return;
    }
    try {
      const { path } = await api.saveRuleProfileFile(folder, profileFileName(profile), content);
      setNotices([`Profilo «${profile.name}» salvato in ${path}.`]);
    } catch (e) {
      setError((e as Error).message || "Non sono riuscito a salvare il file.");
    }
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    const read = readProfileFile(await file.text());
    if (!read.ok) {
      setError(read.error);
      return;
    }
    const { settings: next, profile: added } = withImported(settings, read.name, read.values);
    setSettings(next);
    const renamed = added.name !== read.name ? ` come «${added.name}» (il nome «${read.name}» c'era già)` : "";
    setNotices([`Importato il profilo «${read.name}»${renamed}. Sceglilo qui sopra per usarlo su questa gara; si salva con «Salva».`, ...read.notices]);
  };

  const save = async (remake: boolean) => {
    setBusy(true);
    setError("");
    try {
      await onSave({ settings, profile: profileId === settings.default ? "" : profileId, overrides: eff.overrides }, remake);
      onClose();
    } catch (e) {
      setError(`Non sono riuscito a salvare le regole. ${(e as Error).message ?? ""}`.trim());
      setBusy(false);
    }
  };

  // Esc and ✕ ask before throwing away what was changed («Annulla» is an explicit choice).
  const guard = useCloseGuard(changed && !busy, onClose, () => save(false), problems.length === 0);
  const ownCount = Object.keys(eff.overrides).length;
  const nameError = naming ? nameProblem(settings, naming.name, naming.mode === "rename" ? profile.id : undefined) : "";

  return (
    <Dialog
      title="Regole delle proposte AI"
      wide
      onClose={guard.requestClose}
      footer={
        <>
          {scope === "profile" ? (
            <button className="btn danger" onClick={() => setProfileValues({})} disabled={!Object.keys(profile.values).length}
              title="Tutti i valori del profilo tornano a quelli predefiniti">
              Profilo ai predefiniti
            </button>
          ) : (
            <button className="btn danger" onClick={() => setOverrides({})} disabled={!ownCount}
              title="Toglie i valori cambiati solo per questa gara: restano quelli del profilo">
              Riporta questa gara al profilo
            </button>
          )}
          <span className="pr-spacer" />
          <button className="btn" onClick={onClose}>Annulla</button>
          <button className="btn" onClick={() => void save(false)} disabled={busy || problems.length > 0 || !changed}>Salva</button>
          <button className="btn primary" onClick={() => void save(true)} disabled={busy || problems.length > 0 || !analysis}
            title={analysis ? "Salva e rifà le proposte di questa gara con queste regole" : "Serve prima la pre-analisi AI"}>
            Salva e rifai le proposte
          </button>
        </>
      }
    >
      <section className="pr-profiles" aria-label="Profilo delle regole">
        <div className="pr-profile-row">
          <label className="pr-profile-pick">
            <span className="muted">Profilo di questa gara</span>
            <select className="select" value={profile.id} onChange={(e) => chooseProfile(e.target.value)} aria-label="Profilo di questa gara">
              {settings.profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.id === settings.default ? " (predefinito)" : ""}</option>
              ))}
            </select>
          </label>
          <div className="pr-profile-actions">
            <button className="btn sm" onClick={() => setNaming({ mode: "new", name: uniqueName(settings.profiles.map((p) => p.name), "Nuovo profilo") })}
              title="Un profilo nuovo con le regole che questa gara usa adesso">Nuovo</button>
            <button className="btn sm" onClick={() => setNaming({ mode: "rename", name: profile.name })}>Rinomina</button>
            <button className="btn sm" onClick={() => setNaming({ mode: "duplicate", name: uniqueName(settings.profiles.map((p) => p.name), `${profile.name} copia`) })}>Duplica</button>
            <button className="btn sm danger" onClick={() => setConfirmDelete(true)} disabled={isDefaultProfile || settings.profiles.length < 2}
              title={isDefaultProfile ? "Il profilo predefinito non si elimina: prima scegline un altro come predefinito" : "Elimina il profilo"}>Elimina</button>
            <button className="btn sm" onClick={() => setSettings((s) => ({ ...s, default: profile.id }))} disabled={isDefaultProfile}
              title="Lo usano le gare nuove e quelle che non hanno scelto un profilo">
              {isDefaultProfile ? "È il predefinito" : "Predefinito per le gare nuove"}
            </button>
          </div>
        </div>
        {naming && (
          <form className="pr-naming" onSubmit={(e) => { e.preventDefault(); commitName(); }}>
            <label>
              <span className="muted">{naming.mode === "rename" ? "Nuovo nome" : naming.mode === "new" ? "Nome del profilo nuovo (con le regole attuali)" : "Nome della copia"}</span>
              <input className="input" value={naming.name} autoFocus maxLength={80} onChange={(e) => setNaming({ ...naming, name: e.target.value })} />
            </label>
            <button className="btn sm primary" type="submit" disabled={!!nameError}>{naming.mode === "rename" ? "Rinomina" : "Crea"}</button>
            <button className="btn sm" type="button" onClick={() => setNaming(null)}>Annulla</button>
            {nameError && <span className="pr-name-error">{nameError}</span>}
          </form>
        )}
        <div className="pr-profile-row">
          <div className="pr-scope" role="group" aria-label="Dove valgono le modifiche">
            <button className={`btn sm${scope === "profile" ? " on" : ""}`} aria-pressed={scope === "profile"} onClick={() => setScope("profile")}>
              Per tutte le gare (profilo)
            </button>
            <button className={`btn sm${scope === "match" ? " on" : ""}`} aria-pressed={scope === "match"} onClick={() => setScope("match")}>
              Solo per questa gara{ownCount ? ` (${ownCount})` : ""}
            </button>
          </div>
          <span className="pr-spacer" />
          <button className="btn sm ghost bordered" onClick={() => void exportFile()} title="Scarica il profilo come file .json, da passare a un altro staff">Esporta profilo…</button>
          <button className="btn sm ghost bordered" onClick={() => setPickFolder(true)} title="Scrive il file .json in una cartella a scelta">Salva in una cartella…</button>
          <button className="btn sm ghost bordered" onClick={() => fileInput.current?.click()} title="Aggiunge un profilo da un file .json">Importa profilo…</button>
          <input ref={fileInput} type="file" accept=".json,application/json" hidden tabIndex={-1} aria-hidden
            onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
        <p className="muted hint">
          {scope === "profile"
            ? <>Le modifiche valgono per tutte le gare che usano «{profile.name}». {ownCount ? `Questa gara ha ${ownCount === 1 ? "un valore suo" : `${ownCount} valori suoi`}, che restano sopra al profilo.` : ""}</>
            : <>Le modifiche valgono solo per questa gara, sopra al profilo «{profile.name}». I valori della gara sono segnati in blu, quelli del profilo in giallo.</>}
          {" "}Cambiarle non rifà la pre-analisi: le proposte si ricalcolano in qualche secondo.
        </p>
        {eff.missingProfile && <div className="notice">Il profilo scelto per questa gara non esiste più: uso «{profile.name}».</div>}
      </section>
      {error && <div className="notice error">{error}</div>}
      {notices.length > 0 && (
        <div className="notice pr-notice" role="status">
          {notices.map((n) => <p key={n}>{n}</p>)}
        </div>
      )}
      {problems.map((p) => <div key={p} className="notice error">{p}</div>)}

      <PitchScheme rules={shown} />

      <div className="pr-body">
        <div className="pr-fields">
          {RULE_GROUPS.map((g) => (
            <section key={g.title} className="pr-group">
              <h3>{g.title}</h3>
              {g.note && <p className="muted hint">{g.note}</p>}
              {g.fields.map((f) => {
                const scale = f.scale ?? 1;
                const value = Math.round(shown[f.key] * scale * 100) / 100;
                const source = ruleSource(f.key, profile, eff.overrides);
                const mark = scope === "match" ? (source === "match" ? " own" : source === "profile" ? " changed" : "") : source !== "default" ? " changed" : "";
                return (
                  <label key={f.key} className="pr-row" title={f.hint}>
                    <span className="pr-label">{f.label}</span>
                    <input
                      className={`input pr-num${mark}`}
                      type="number"
                      min={f.min * scale}
                      max={f.max * scale}
                      step={f.step * scale}
                      value={value}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n) && e.target.value !== "") set({ [f.key]: n / scale } as Partial<PhaseRules>);
                      }}
                    />
                    <span className="pr-unit muted">{f.unit}</span>
                    <RowNote rkey={f.key} scope={scope} source={source} profileRules={eff.profileRules} overrides={eff.overrides} profileName={profile.name} />
                  </label>
                );
              })}
              {g.title.startsWith("Informazioni") && (
                <label className="check pr-check">
                  <input type="checkbox" checked={shown.fillLabels} onChange={(e) => set({ fillLabels: e.target.checked })} />
                  <span>Compila «Pressione avversaria» (libera / contrastata) nella costruzione bassa e nello sviluppo medio</span>
                  <RowNote rkey="fillLabels" scope={scope} source={ruleSource("fillLabels", profile, eff.overrides)} profileRules={eff.profileRules} overrides={eff.overrides} profileName={profile.name} />
                </label>
              )}
            </section>
          ))}
        </div>
        <aside className="pr-preview">
          <h3>Su questa gara</h3>
          <p className="muted hint pr-uses">
            Regole: «{profile.name}»{ownCount ? ` + ${ownCount === 1 ? "un valore" : `${ownCount} valori`} di questa gara` : ""}.
          </p>
          <Preview state={preview} />
        </aside>
      </div>
      {guard.prompt}
      {confirmDelete && (
        <ConfirmDialog
          title="Eliminare il profilo?"
          message={<>Il profilo «{profile.name}» verrà eliminato al salvataggio. Le gare che lo usano passeranno al profilo predefinito «{profileOf(settings, settings.default).name}», tenendo i loro valori propri.</>}
          confirmLabel="Elimina"
          onConfirm={deleteProfile}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {pickFolder && (
        <FileBrowser
          title="Cartella dove salvare il profilo"
          mode="folder"
          kind="data"
          onPick={(folder) => { setPickFolder(false); void exportFile(folder); }}
          onClose={() => setPickFolder(false)}
        />
      )}
    </Dialog>
  );
}

/** Next to a value: where it comes from, and what it would be without this match's / the profile's change. */
function RowNote({ rkey, scope, source, profileRules, overrides, profileName }: {
  rkey: keyof PhaseRules;
  scope: Scope;
  source: "match" | "profile" | "default";
  profileRules: PhaseRules;
  overrides: Partial<PhaseRules>;
  profileName: string;
}) {
  const def = DEFAULT_RULES[rkey];
  if (scope === "match") {
    if (source === "match") return <span className="pr-default pr-own-note" title={`Valore solo di questa gara. Nel profilo «${profileName}»: ${shownValue(rkey, profileRules[rkey])}`}>profilo {shownValue(rkey, profileRules[rkey])}</span>;
    if (source === "profile") return <span className="pr-default muted" title={`Valore del profilo «${profileName}». Predefinito: ${shownValue(rkey, def)}`}>predef. {shownValue(rkey, def)}</span>;
    return <span />;
  }
  // In the profile: the default next to a changed value, and this match's own value when it has one.
  const own = rkey in overrides ? <span className="pr-own-note" title="Questa gara usa un valore suo (vedi «Solo per questa gara»)">gara {shownValue(rkey, overrides[rkey] as number | boolean)}</span> : null;
  const changed = profileRules[rkey] !== def ? <span className="muted" title="Valore predefinito">predef. {shownValue(rkey, def)}</span> : null;
  return <span className="pr-default">{changed}{changed && own && " · "}{own}</span>;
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
    // In a block of its own: straight in the dialog's grid, the row was sized before the SVG's height and it covered the fields.
    <div className="pr-scheme-box">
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
    </div>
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
