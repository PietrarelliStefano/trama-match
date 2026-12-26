import { Select } from "../components/Select";
import { effectiveRules, profileLine, type MatchRules, type RulesSettings } from "./ruleProfiles";

interface Props {
  id: string;
  settings: RulesSettings;
  match: MatchRules;
  /** The profile chosen for this match: "" = the installation's default. */
  onChange: (profile: string) => void;
  disabled?: boolean;
}

/**
 * The rules profile of a match (A4), in «Impostazioni AI» and in Prepara › «Regole dell'AI»: the same choice as the
 * Regole window, saved at once. The match's own values stay on top of whatever profile it picks.
 */
export function ProfileSelect({ id, settings, match, onChange, disabled }: Props) {
  const eff = effectiveRules(settings, match);
  const own = Object.keys(eff.overrides).length;
  return (
    <span className="profile-select">
      <Select
        id={id}
        className="select sm"
        value={eff.profile.id}
        disabled={disabled}
        aria-label="Profilo delle regole dell'AI per questa gara"
        title="Il profilo delle regole con cui l'AI propone i tag su questa gara"
        onChange={(value) => onChange(value === settings.default ? "" : value)}
      >
        {settings.profiles.map((p) => (
          <option key={p.id} value={p.id}>{p.id === settings.default ? `${p.name} (di base)` : p.name}</option>
        ))}
      </Select>
      {own > 0 && <span className="muted profile-own" title={profileLine(settings, match)}>{own === 1 ? "Con 1 valore di questa gara" : `Con ${own} valori di questa gara`}</span>}
    </span>
  );
}
