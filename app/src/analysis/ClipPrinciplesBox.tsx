import { X } from "lucide-react";
import { Icon } from "../components/Icon";
import { useState } from "react";
import type { ClipOutcome, TagEvent } from "../api/types";
import { principleLabel, searchPrinciples, withOutcome, withPrinciple, withoutPrinciple, type ModelPrinciple } from "./clipPrinciples";
import { clipPrinciples, OUTCOMES } from "./tramaSummary";

/**
 * «Principi (Trama)» in the clip's panel: the principles of the suite's game model and the outcome of this clip.
 * Shown only when the game model has been downloaded (Gara › Trama). They win over the tag mapping in the summary.
 */
export function ClipPrinciplesBox({
  ev,
  model,
  onChange,
}: {
  ev: TagEvent;
  model: ModelPrinciple[];
  onChange: (fn: (ev: TagEvent) => TagEvent) => void;
}) {
  const [query, setQuery] = useState("");
  const chosen = clipPrinciples(ev);
  const results = query.trim() ? searchPrinciples(model, query, chosen, 6) : [];
  const add = (id: string) => {
    onChange((e) => withPrinciple(e, id));
    setQuery("");
  };
  return (
    <div className="insp-group insp-principles">
      <div className="insp-group-name">Principi (Trama)</div>
      <div className="insp-values">
        {chosen.map((id) => {
          const p = model.find((x) => x.id === id);
          return (
            <button
              key={id}
              className={`insp-value on${p ? "" : " stale"}`}
              onClick={() => onChange((e) => withoutPrinciple(e, id))}
              title={p ? "Togli" : "Principio non più nel modello di gioco: non viene inviato"}
            >
              {p ? principleLabel(p, model) : "Non più nel modello"} <Icon icon={X} size={12} />
            </button>
          );
        })}
        <input
          className="input insp-principle-search"
          aria-label="Cerca un principio del modello di gioco"
          placeholder={chosen.length ? "Aggiungi…" : "Cerca un principio…"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results[0]) {
              e.preventDefault();
              add(results[0].id);
            }
            if (e.key === "Escape") setQuery("");
          }}
        />
      </div>
      {results.length > 0 && (
        <div className="insp-values" role="listbox" aria-label="Principi trovati">
          {results.map((p) => (
            <button key={p.id} role="option" aria-selected={false} className="insp-value" onClick={() => add(p.id)}>
              {principleLabel(p, model)}
            </button>
          ))}
        </div>
      )}
      <div className="insp-values" role="group" aria-label="Esito della clip">
        {OUTCOMES.map((o) => (
          <button
            key={o.id}
            className={`insp-value outcome-${o.id}${ev.outcome === o.id ? " on" : ""}`}
            aria-pressed={ev.outcome === o.id}
            onClick={() => onChange((e) => withOutcome(e, o.id as ClipOutcome))}
          >
            {o.label}
          </button>
        ))}
        {!ev.outcome && <span className="muted insp-hint">senza esito vale quello del tag</span>}
      </div>
    </div>
  );
}
