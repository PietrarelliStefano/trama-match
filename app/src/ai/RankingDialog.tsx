import { useState } from "react";
import { Dialog, useCloseGuard } from "../components/Dialog";
import { describeModel, MIN_POSITIVES, SIGNAL_LABELS, SIGNALS, type LearnResult } from "./learn";
import { RANKING_DEFAULTS, type RankingSettings } from "./patterns";
import { cleanRanking, isDefaultRanking, RANKING_GROUPS, rankingProblems, type RankingChoice } from "./rankingSettings";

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
          <button className="btn primary" onClick={() => void save()} disabled={busy || problems.length > 0 || !changed || !!learning}>Salva e riordina</button>
        </>
      }
    >
      <p className="muted hint">
        Con questi numeri MatchMind ordina i tag importati di ogni codice: importanza = quanto una situazione si ripete × quanto funziona.
        Valgono per tutte le gare di questo programma; l'ordine si ricalcola subito, i tag già accettati tengono il loro.
      </p>
      {guard.prompt}
      {error && <div className="notice error">{error}</div>}
      {problems.map((p) => <div key={p} className="notice error">{p}</div>)}

      <div className="rk-groups">
        {RANKING_GROUPS.map((g) => (
          <section key={g.title} className="rk-group">
            <h3>{g.title}</h3>
            {g.note && <p className="muted hint">{g.note}</p>}
            {g.title === LEARNED_GROUP && (
              <div className="rk-learn">
                <p className="muted hint">
                  Dalle clip importate che hai accettato, MatchMind guarda quali hai segnalato («Momento chiave», «Per lo staff») o messo in un montaggio,
                  e impara quali numeri contano per te. Servono almeno {MIN_POSITIVES} scelte; finché è una prova resta spento.
                </p>
                <div className="rk-learn-row">
                  <button className="btn sm" onClick={() => void learn()} disabled={!!learning}>
                    {learning ? `Leggo le gare${learning.total ? ` (${Math.min(learning.total, learning.done + 1)} di ${learning.total})` : ""}…` : model ? "Impara di nuovo dalle mie scelte" : "Impara dalle mie scelte"}
                  </button>
                  {learnNote && <span className="rk-learn-note">{learnNote}</span>}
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
            )}
            {g.fields.map((f) => {
              const isDiff = draft[f.key] !== RANKING_DEFAULTS[f.key];
              return (
                <label key={f.key} className="rk-row">
                  <span className="rk-label">{f.label}</span>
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
                  <span className="rk-default muted" title="Valore predefinito">{isDiff ? `(${num(RANKING_DEFAULTS[f.key])})` : ""}</span>
                </label>
              );
            })}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
