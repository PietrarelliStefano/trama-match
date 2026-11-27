import { ChevronDown, ChevronRight } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Dialog, useCloseGuard } from "../components/Dialog";
import { describeModel, MIN_POSITIVES, SIGNAL_LABELS, SIGNALS, type LearnResult } from "./learn";
import { RANKING_DEFAULTS, type RankingSettings } from "./patterns";
import {
  cleanRanking, isDefaultRanking, RANKING_GROUPS, rankingProblems, repeatLevel, REPEAT_LEVELS, withRepeatLevel,
  type RankingChoice, type RankingField, type RankingGroup,
} from "./rankingSettings";
import { groupsAt, searchGroups } from "./settingsLevels";
import "./RankingDialog.css";

interface Props {
  choice: RankingChoice;
  /** Saves for the whole installation and ranks again. */
  onSave: (choice: RankingChoice) => Promise<void>;
  /** Fits the model on the analyst's choices in every match (useOtherMatches.learnFromChoices). */
  onLearn: (settings: RankingSettings, onProgress: (done: number, total: number) => void) => Promise<LearnResult>;
  onClose: () => void;
}

const LEARNED_GROUP = "Le mie scelte (sperimentale)";
const num = (v: number) => String(Math.round(v * 100) / 100).replace(".", ",");

/** «Pesi dell'importanza»: what the order of the imported tags is made of, and back to the defaults at any time. */
export function RankingDialog({ choice, onSave, onLearn, onClose }: Props) {
  const [draft, setDraft] = useState<RankingSettings>(choice.settings);
  const [useLearned, setUseLearned] = useState(choice.useLearned);
  const [model, setModel] = useState(choice.model);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [learning, setLearning] = useState<{ done: number; total: number } | null>(null);
  const [learnNote, setLearnNote] = useState("");
  const problems = rankingProblems(draft);
  const changed = JSON.stringify({ draft, useLearned, model }) !== JSON.stringify({ draft: choice.settings, useLearned: choice.useLearned, model: choice.model });

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await onSave({ settings: cleanRanking(draft), useLearned: useLearned && !!model, model });
      onClose();
    } catch {
      setError("Non sono riuscito a salvare i pesi.");
      setBusy(false);
    }
  };

  const learn = async () => {
    setLearnNote("");
    setLearning({ done: 0, total: 0 });
    try {
      const res = await onLearn(cleanRanking(draft), (done, total) => setLearning({ done, total }));
      if (res.ok) setModel(res.model);
      else setLearnNote(res.message);
    } catch {
      setLearnNote("Non sono riuscito a leggere le tue scelte.");
    } finally {
      setLearning(null);
    }
  };

  // Esc and ✕ ask before throwing away what was changed («Annulla» is an explicit choice).
  const guard = useCloseGuard(changed && !busy, onClose, save, problems.length === 0 && !learning);

  const reset = () => {
    setDraft({ ...RANKING_DEFAULTS });
    setUseLearned(false);
  };
  const resetKeys = (keys: (keyof RankingSettings)[]) => setDraft((d) => ({ ...d, ...Object.fromEntries(keys.map((k) => [k, RANKING_DEFAULTS[k]])) }));
  const differs = (keys: (keyof RankingSettings)[]) => keys.some((k) => draft[k] !== RANKING_DEFAULTS[k]);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [query, setQuery] = useState("");
  const essentials = groupsAt(RANKING_GROUPS, "essential");
  const advanced = groupsAt(RANKING_GROUPS, "advanced");
  const advancedKeys = advanced.flatMap((g) => g.fields.map((f) => f.key));
  const advancedChanged = advancedKeys.filter((k) => draft[k] !== RANKING_DEFAULTS[k]).length;
  const found = searchGroups(advanced, query);
  const showAdvanced = advancedOpen || query.trim() !== "";
  // Opening «Avanzate» (or searching) brings its row to the top of the window: the values appear under it.
  const advancedHead = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (showAdvanced) advancedHead.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [showAdvanced]);
  const hasEssentials = new Set(essentials.map((g) => g.title));
  const repeat = repeatLevel(draft);
  const canSave = !busy && problems.length === 0 && changed && !learning;

  const row = (f: RankingField, essential: boolean) => {
    const isDiff = draft[f.key] !== RANKING_DEFAULTS[f.key];
    return (
      <label key={f.key} className={`rk-row${essential ? " essential" : ""}`} title={essential ? f.label : f.hint ?? f.label}>
        <span className="rk-label">
          <span className="rk-label-text">{essential ? f.short ?? f.label : f.label}</span>
          {essential && f.hint && <span className="rk-hint muted">{f.hint}</span>}
        </span>
        <input
          className={`input rk-num${isDiff ? " changed" : ""}`}
          type="number"
          min={f.min}
          max={f.max}
          step={f.step}
          value={draft[f.key]}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (e.target.value !== "" && Number.isFinite(n)) setDraft((d) => ({ ...d, [f.key]: n }));
          }}
          onBlur={() => setDraft((d) => ({ ...d, [f.key]: cleanRanking({ [f.key]: d[f.key] })[f.key] }))}
        />
        <span className="rk-unit muted">{f.unit}</span>
        <span className="rk-default muted" title="Valore predefinito">{isDiff ? `predef. ${num(RANKING_DEFAULTS[f.key])}` : ""}</span>
      </label>
    );
  };

  const resetButton = (keys: (keyof RankingSettings)[], what: string) => (
    <button className="btn ghost sm rk-reset" onClick={() => resetKeys(keys)} disabled={!differs(keys)} title={`${what}: tornano i valori predefiniti`}>
      Ripristina
    </button>
  );

  const section = (g: RankingGroup, essential: boolean, extra?: ReactNode) => {
    const keys = g.fields.map((f) => f.key);
    const title = essential ? g.short ?? g.title : hasEssentials.has(g.title) ? `${g.title}: gli altri` : g.title;
    return (
      <section key={g.title} className="rk-group" aria-label={title}>
        <div className="rk-group-head">
          <h3 title={essential ? g.note : undefined}>{title}</h3>
          {resetButton(keys, title)}
        </div>
        {!essential && g.note && <p className="muted hint">{g.note}</p>}
        {extra}
        {g.fields.map((f) => row(f, essential))}
      </section>
    );
  };

  const learnBlock = (
    <div className="rk-learn">
      <p className="muted hint">
        Dalle clip importate che hai accettato, Trama Match guarda quali hai segnalato («Momento chiave», «Per lo staff») o messo in un montaggio,
        e impara quali numeri contano per te. Servono almeno {MIN_POSITIVES} scelte; finché è una prova resta spento.
      </p>
      <div className="rk-learn-row">
        <button className="btn sm" onClick={() => void learn()} disabled={!!learning}>
          {learning ? `Leggo le gare${learning.total ? ` (${Math.min(learning.total, learning.done + 1)} di ${learning.total})` : ""}…` : model ? "Impara di nuovo dalle mie scelte" : "Impara dalle mie scelte"}
        </button>
        {learnNote && <span className="rk-learn-note warn-icon">{learnNote}</span>}
      </div>
      {model && (
        <>
          <p className="rk-model tabular">{describeModel(model)}</p>
          <ul className="rk-weights muted tabular">
            {SIGNALS.map((k) => <li key={k}><span>{SIGNAL_LABELS[k]}</span><b>{model.weights[k] > 0 ? "+" : ""}{num(model.weights[k])}</b></li>)}
          </ul>
        </>
      )}
      <label className="check rk-check" title={model ? "" : "Prima «Impara dalle mie scelte»"}>
        <input type="checkbox" checked={useLearned && !!model} disabled={!model} onChange={(e) => setUseLearned(e.target.checked)} />
        <span>Usa le mie scelte (sperimentale)</span>
      </label>
    </div>
  );

  // Enter in a value saves (as «Salva e riordina»).
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(t instanceof HTMLInputElement) || t.type !== "number") return;
    e.preventDefault();
    if (canSave) void save();
  };

  const byTitle = (title: string) => essentials.find((g) => g.title === title);
  const outcomes = byTitle("Quanto vale ogni esito");
  const efficacy = byTitle("Efficacia di una clip");
  const recent = byTitle("Ultime gare della squadra");
  const shownEssentials = new Set([outcomes, efficacy, recent]);

  return (
    <Dialog
      title="Pesi dell'importanza"
      wide
      onClose={guard.requestClose}
      footer={
        <>
          <button className="btn danger" onClick={reset} disabled={isDefaultRanking(draft) && !useLearned}>Ripristina predefiniti</button>
          <span className="rk-spacer" />
          <button className="btn" onClick={onClose}>Annulla</button>
          <button className="btn primary" onClick={() => void save()} disabled={!canSave} title="Salva e riordina (Invio in un valore)">Salva e riordina</button>
        </>
      }
    >
      <div className="rk-root" onKeyDown={onKeyDown}>
        <p className="muted hint rk-intro">
          Importanza = quanto una situazione si ripete × quanto funziona. Vale per tutte le gare; l'ordine si ricalcola subito, i tag già accettati tengono il loro.
        </p>
        {error && <div className="notice error">{error}</div>}
        {problems.map((p) => <div key={p} className="notice error">{p}</div>)}

        <div className="rk-main">
          <div className="rk-col">{outcomes && section(outcomes, true)}</div>
          <div className="rk-col">
            {efficacy && section(efficacy, true)}
            <section className="rk-group" aria-label="Quanto devono ripetersi le situazioni">
              <div className="rk-group-head">
                <h3>Quanto devono ripetersi le situazioni</h3>
                {resetButton(["patternChance", "minCodeClips"], "Quanto devono ripetersi")}
              </div>
              <div className="rk-repeat" role="radiogroup" aria-label="Quanto devono ripetersi le situazioni per essere una costante">
                {REPEAT_LEVELS.map((l) => (
                  <button key={l.id} role="radio" aria-checked={repeat === l.id} className={`btn sm${repeat === l.id ? " on" : ""}`} title={l.hint}
                    onClick={() => setDraft((d) => withRepeatLevel(d, l.id))}>
                    {l.label}
                  </button>
                ))}
              </div>
              <p className="rk-hint muted">
                {repeat ? REPEAT_LEVELS.find((l) => l.id === repeat)!.hint : "Valori scelti a mano in «Avanzate» › Costanti."}
                {" "}Numeri: caso sotto {num(draft.patternChance)}, almeno {draft.minCodeClips} clip per codice.
              </p>
            </section>
            {recent && section(recent, true)}
            {essentials.filter((g) => !shownEssentials.has(g)).map((g) => section(g, true))}
          </div>
        </div>

        <section className="rk-advanced" aria-label="Pesi avanzati">
          <div className="rk-adv-head" ref={advancedHead}>
            <button className="btn ghost sm rk-adv-toggle" aria-expanded={showAdvanced} aria-controls="rk-adv-body"
              onClick={() => { if (showAdvanced) { setAdvancedOpen(false); setQuery(""); } else setAdvancedOpen(true); }}>
              <span className="rk-caret" aria-hidden>{showAdvanced ? <Icon icon={ChevronDown} /> : <Icon icon={ChevronRight} />}</span> Avanzate
              <span className="muted"> · {advancedKeys.length} valori{advancedChanged ? `, ${advancedChanged} cambiati` : ""}</span>
            </button>
            <input className="input rk-search" type="search" placeholder="Cerca un peso…" aria-label="Cerca tra i pesi avanzati" value={query}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
            {showAdvanced && resetButton(advancedKeys, "Avanzate")}
          </div>
          {showAdvanced && (
            <div className="rk-groups" id="rk-adv-body">
              {found.length === 0 && <p className="muted hint">Nessun peso avanzato con «{query.trim()}».</p>}
              {found.map((g) => section(g, false, g.title === LEARNED_GROUP ? learnBlock : undefined))}
            </div>
          )}
        </section>
      </div>
      {guard.prompt}
    </Dialog>
  );
}
