import { ChevronDown, ChevronRight, Ellipsis } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { api } from "../api/client";
import type { AnalysisData, AnalysisInfo } from "../api/types";
import { ConfirmDialog, Dialog, useCloseGuard } from "../components/Dialog";
import { FileBrowser } from "../components/FileBrowser";
import { download } from "../analysis/exporters";
import type { PreviewIn, PreviewOut } from "./phasePreview.worker";
import { changedRules, DEFAULT_RULES, phaseSummary, RULE_GROUPS, ruleProblems, type PhaseRules, type PhaseSummary, type RuleField } from "./rules";
import { groupsAt, searchGroups } from "./settingsLevels";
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
  const canSave = !busy && problems.length === 0 && changed;

  /** Back to the defaults (profile) or to the profile (this match), for some values only: a section's «Ripristina». */
  const resetKeys = (keys: (keyof PhaseRules)[]) => {
    if (scope === "profile") {
      const values = { ...profile.values } as Record<string, unknown>;
      for (const k of keys) delete values[k];
      setProfileValues(values as Partial<PhaseRules>);
    } else {
      setOverrides((o) => {
        const next = { ...o };
        for (const k of keys) delete next[k];
        return next;
      });
    }
  };
  /** What a «Ripristina» would change in this scope. */
  const resettable = (keys: (keyof PhaseRules)[]) => keys.some((k) => (scope === "profile" ? k in profile.values : k in eff.overrides));

  const [hover, setHover] = useState<keyof PhaseRules | null>(null);
  const [focused, setFocused] = useState<keyof PhaseRules | null>(null);
  const active = hover ?? focused;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const essentials = groupsAt(RULE_GROUPS, "essential");
  const advanced = groupsAt(RULE_GROUPS, "advanced");
  const advancedKeys = [...advanced.flatMap((g) => g.fields.map((f) => f.key as keyof PhaseRules)), "fillLabels" as const];
  const advancedChanged = advancedKeys.filter((k) => resettable([k])).length;
  const found = searchGroups(advanced, query);
  const showAdvanced = advancedOpen || query.trim() !== "";
  // Opening «Avanzate» (or searching) brings its row to the top of the window: the values appear under it.
  const advancedHead = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (showAdvanced) advancedHead.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [showAdvanced]);

  const row = (f: RuleField, essential: boolean) => {
    const scale = f.scale ?? 1;
    const value = Math.round(shown[f.key] * scale * 100) / 100;
    const source = ruleSource(f.key, profile, eff.overrides);
    const mark = scope === "match" ? (source === "match" ? " own" : source === "profile" ? " changed" : "") : source !== "default" ? " changed" : "";
    return (
      <label key={f.key} className={`pr-row${essential ? " essential" : ""}${active === f.key ? " active" : ""}`} title={f.hint ?? f.label}
        onMouseEnter={() => setHover(f.key)} onMouseLeave={() => setHover(null)}>
        <span className="pr-label">
          <span className="pr-label-text">{f.label}</span>
          {essential && f.hint && <span className="pr-hint muted">{f.hint}</span>}
        </span>
        <input
          className={`input pr-num${mark}`}
          type="number"
          min={f.min * scale}
          max={f.max * scale}
          step={f.step * scale}
          value={value}
          onFocus={() => setFocused(f.key)}
          onBlur={() => setFocused((k) => (k === f.key ? null : k))}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && e.target.value !== "") set({ [f.key]: n / scale } as Partial<PhaseRules>);
          }}
        />
        <span className="pr-unit muted">{f.unit}</span>
        <RowNote rkey={f.key} scope={scope} source={source} profileRules={eff.profileRules} overrides={eff.overrides} profileName={profile.name} />
      </label>
    );
  };

  const resetButton = (keys: (keyof PhaseRules)[], what: string) => (
    <button className="btn ghost sm pr-reset" onClick={() => resetKeys(keys)} disabled={!resettable(keys)}
      title={scope === "profile" ? `${what}: i valori del profilo tornano ai predefiniti` : `${what}: questa gara torna ai valori del profilo`}>
      Ripristina
    </button>
  );

  const menuItems: MenuItem[] = [
    { label: "Nuovo profilo…", hint: "Con le regole che questa gara usa adesso", run: () => setNaming({ mode: "new", name: uniqueName(settings.profiles.map((p) => p.name), "Nuovo profilo") }) },
    { label: "Rinomina…", run: () => setNaming({ mode: "rename", name: profile.name }) },
    { label: "Duplica…", run: () => setNaming({ mode: "duplicate", name: uniqueName(settings.profiles.map((p) => p.name), `${profile.name} copia`) }) },
    {
      label: isDefaultProfile ? "È il profilo predefinito" : "Predefinito per le gare nuove", disabled: isDefaultProfile,
      hint: "Lo usano le gare nuove e quelle che non hanno scelto un profilo", run: () => setSettings((s) => ({ ...s, default: profile.id })),
    },
    { label: "Esporta profilo…", hint: "Scarica il file .json, da passare a un altro staff", run: () => void exportFile(), separator: true },
    { label: "Salva in una cartella…", hint: "Scrive il file .json in una cartella a scelta", run: () => setPickFolder(true) },
    { label: "Importa profilo…", hint: "Aggiunge un profilo da un file .json", run: () => fileInput.current?.click() },
    {
      label: "Elimina profilo…", danger: true, separator: true, disabled: isDefaultProfile || settings.profiles.length < 2,
      hint: isDefaultProfile ? "Il predefinito non si elimina: prima scegline un altro come predefinito" : undefined, run: () => setConfirmDelete(true),
    },
  ];

  // Enter in a value saves (as «Salva»): the window is a form of numbers.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(t instanceof HTMLInputElement) || t.type !== "number") return;
    e.preventDefault();
    if (canSave) void save(false);
  };

  return (
    <Dialog
      title="Regole delle proposte AI"
      wide
      onClose={() => (menuOpen ? setMenuOpen(false) : guard.requestClose())}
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
          <button className="btn" onClick={() => void save(false)} disabled={!canSave} title="Salva (Invio in un valore)">Salva</button>
          <button className="btn primary" onClick={() => void save(true)} disabled={busy || problems.length > 0 || !analysis}
            title={analysis ? "Salva e rifà le proposte di questa gara con queste regole" : "Serve prima la pre-analisi AI"}>
            Salva e rifai le proposte
          </button>
        </>
      }
    >
      <div className="pr-root" onKeyDown={onKeyDown}>
        <section className="pr-head" aria-label="Profilo delle regole">
          <label className="pr-profile-pick">
            <span className="muted">Profilo</span>
            <select className="select" value={profile.id} onChange={(e) => chooseProfile(e.target.value)} aria-label="Profilo di questa gara">
              {settings.profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.id === settings.default ? " (predefinito)" : ""}</option>
              ))}
            </select>
          </label>
          <div className="pr-scope" role="group" aria-label="Dove valgono le modifiche">
            <button className={`btn sm${scope === "profile" ? " on" : ""}`} aria-pressed={scope === "profile"} onClick={() => setScope("profile")}
              title={`Le modifiche valgono per tutte le gare che usano «${profile.name}»`}>
              Tutte le gare del profilo
            </button>
            <button className={`btn sm${scope === "match" ? " on" : ""}`} aria-pressed={scope === "match"} onClick={() => setScope("match")}
              title="Le modifiche valgono solo per questa gara, sopra al profilo">
              Solo per questa gara{ownCount ? ` (${ownCount})` : ""}
            </button>
          </div>
          <p className="muted pr-scope-note">
            {scope === "profile"
              ? <>Modifichi «{profile.name}», per tutte le gare che lo usano.{ownCount ? ` Questa gara ha ${ownCount === 1 ? "un valore suo" : `${ownCount} valori suoi`} (blu), che restano sopra.` : ""}</>
              : <>Modifichi solo questa gara, sopra a «{profile.name}»: in blu i valori della gara, in giallo quelli del profilo.</>}
            {" "}Non rifà la pre-analisi.
          </p>
          <MoreMenu open={menuOpen} setOpen={setMenuOpen} items={menuItems} label="Azioni sui profili" />
          <input ref={fileInput} type="file" accept=".json,application/json" hidden tabIndex={-1} aria-hidden
            onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ""; }} />
        </section>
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
        {eff.missingProfile && <div className="notice">Il profilo scelto per questa gara non esiste più: uso «{profile.name}».</div>}
        {error && <div className="notice error">{error}</div>}
        {notices.length > 0 && (
          <div className="notice pr-notice" role="status">
            {notices.map((n) => <p key={n}>{n}</p>)}
          </div>
        )}
        {problems.map((p) => <div key={p} className="notice error">{p}</div>)}

        <div className="pr-main">
          <PitchScheme rules={shown} active={active} />
          <div className="pr-essentials">
            {essentials.map((g) => {
              const keys = g.fields.map((f) => f.key as keyof PhaseRules);
              return (
                <section key={g.title} className="pr-group" aria-label={g.short ?? g.title}>
                  <div className="pr-group-head">
                    <h3 title={g.note}>{g.short ?? g.title}</h3>
                    {resetButton(keys, g.short ?? g.title)}
                  </div>
                  {g.fields.map((f) => row(f, true))}
                </section>
              );
            })}
            <div className="pr-adv-head" ref={advancedHead}>
              <button className="btn ghost sm pr-adv-toggle" aria-expanded={showAdvanced} aria-controls="pr-adv-body" onClick={() => { if (showAdvanced) { setAdvancedOpen(false); setQuery(""); } else setAdvancedOpen(true); }}>
                <span className="pr-caret" aria-hidden>{showAdvanced ? <Icon icon={ChevronDown} /> : <Icon icon={ChevronRight} />}</span> Avanzate
                <span className="muted"> · {advancedKeys.length} valori{advancedChanged ? `, ${advancedChanged} cambiati` : ""}</span>
              </button>
              <input className="input pr-search" type="search" placeholder="Cerca una regola…" aria-label="Cerca tra le regole avanzate" value={query}
                onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
              {showAdvanced && resetButton(advancedKeys, "Avanzate")}
            </div>
          </div>
          <aside className="pr-preview">
            <h3 title={`Regole: «${profile.name}»${ownCount ? ` + ${ownCount === 1 ? "un valore" : `${ownCount} valori`} di questa gara` : ""}`}>Su questa gara</h3>
            <Preview state={preview} />
          </aside>
        </div>

        <section className="pr-advanced" aria-label="Regole avanzate" hidden={!showAdvanced}>
          {showAdvanced && (
            <div className="pr-adv-body" id="pr-adv-body">
              {found.length === 0 && <p className="muted hint">Nessuna regola avanzata con «{query.trim()}».</p>}
              {found.map((g) => {
                const keys = g.fields.map((f) => f.key as keyof PhaseRules);
                const withCheck = g.title.startsWith("Informazioni");
                return (
                  <section key={g.title} className="pr-group" aria-label={g.title}>
                    <div className="pr-group-head">
                      <h3>{g.title}</h3>
                      {resetButton(withCheck ? [...keys, "fillLabels"] : keys, g.title)}
                    </div>
                    {g.note && <p className="muted hint">{g.note}</p>}
                    {g.fields.map((f) => row(f, false))}
                    {withCheck && (
                      <label className="check pr-check">
                        <input type="checkbox" checked={shown.fillLabels} onChange={(e) => set({ fillLabels: e.target.checked })} />
                        <span>Compila «Pressione avversaria» (libera / contrastata) nella costruzione bassa e nello sviluppo medio</span>
                        <RowNote rkey="fillLabels" scope={scope} source={ruleSource("fillLabels", profile, eff.overrides)} profileRules={eff.profileRules} overrides={eff.overrides} profileName={profile.name} />
                      </label>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </section>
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

interface MenuItem {
  label: string;
  hint?: string;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** A line above it. */
  separator?: boolean;
}

/** «⋯»: the actions on the profiles, out of the way. Arrows move, Esc closes (through the dialog's onClose). */
function MoreMenu({ open, setOpen, items, label }: { open: boolean; setOpen: (open: boolean) => void; items: MenuItem[]; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
    else if (wasOpen.current && box.current?.contains(document.activeElement)) button.current?.focus();
    wasOpen.current = open;
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open, setOpen]);
  useEffect(() => {
    // Closed by Esc (the dialog's onClose): the focus goes back to «⋯».
    if (!open && document.activeElement === document.body) button.current?.focus();
  }, [open]);
  const move = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const list = Array.from(box.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? []);
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
    list[next]?.focus();
  };
  return (
    <div className="pr-more" ref={box}>
      <button ref={button} className="btn ghost bordered sm icon" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label}>
        <Icon icon={Ellipsis} />
      </button>
      {open && (
        <div className="pr-menu" role="menu" aria-label={label} onKeyDown={move}>
          {items.map((it) => (
            <button key={it.label} role="menuitem" className={`pr-menu-item${it.danger ? " danger" : ""}${it.separator ? " sep" : ""}`} disabled={it.disabled}
              title={it.hint} onClick={() => { setOpen(false); it.run(); }}>
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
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

/** Which strip of the pitch scheme a value belongs to: hovered or focused, that strip is highlighted. */
const STRIP_OF: Partial<Record<keyof PhaseRules, Strip>> = {
  lineLowM: "line", lineHighM: "line", pressPlayers: "press", pressZoneM: "press", buildUpEndM: "ball", finalThirdStartM: "ball", counterM: "counter", counterS: "counter",
};
type Strip = "line" | "press" | "ball" | "counter";

const L = 105;
const H = 13;

/** A pitch seen from the side as a strip, the reference goal on the left: halfway line and the two boxes. */
function MiniPitch({ children, label }: { children: ReactNode; label: string }) {
  return (
    <svg className="pr-strip" viewBox={`-1 -6.5 ${L + 2} ${H + 7.5}`} role="img" aria-label={label}>
      <rect x={0} y={0} width={L} height={H} className="pr-pitch" />
      <line x1={L / 2} y1={0} x2={L / 2} y2={H} className="pr-line" />
      <rect x={0} y={H * 0.2} width={16.5} height={H * 0.6} className="pr-line" />
      <rect x={L - 16.5} y={H * 0.2} width={16.5} height={H * 0.6} className="pr-line" />
      {children}
    </svg>
  );
}

function Tick({ at, on, text }: { at: number; on: boolean; text?: string }) {
  return (
    <g className={`pr-tick${on ? " on" : ""}`}>
      <line x1={at} y1={-1} x2={at} y2={H} />
      <text x={Math.min(L - 4, Math.max(4, at))} y={-2.2} textAnchor="middle">{text ?? `${String(at).replace(".", ",")} m`}</text>
    </g>
  );
}

function Bands({ marks }: { marks: { at: number; label: string; tone: string }[] }) {
  return (
    <>
      {marks.map((m, i) => {
        const start = i === 0 ? 0 : marks[i - 1].at;
        return (
          <g key={m.label}>
            <rect x={start} y={0} width={Math.max(0, m.at - start)} height={H} className={`pr-band ${m.tone}`} />
            {m.at - start > 9 && <text x={(start + m.at) / 2} y={H / 2 + 1.3} className="pr-band-text" textAnchor="middle">{m.label}</text>}
          </g>
        );
      })}
    </>
  );
}

/**
 * The essential thresholds on the pitch, as the analyst thinks of them: metres from a goal, which one written over
 * each strip. The strip of the value being edited (hovered or focused) is highlighted, with its line.
 */
function PitchScheme({ rules, active }: { rules: PhaseRules; active: keyof PhaseRules | null }) {
  const on = active ? STRIP_OF[active] ?? null : null;
  const cls = (strip: Strip) => `pr-strip-box${on === strip ? " on" : on ? " dim" : ""}`;
  const counterFrom = Math.max(0, rules.finalThirdStartM - rules.counterM);
  const highLine = L - rules.lineHighM;
  return (
    <div className="pr-scheme" aria-label="Le soglie sul campo">
      <div className={cls("line")}>
        <p className="pr-caption"><b>Senza palla</b> · linea di chi difende, m dalla <i>sua</i> porta</p>
        <MiniPitch label={`Blocco basso sotto ${rules.lineLowM} m, alto da ${rules.lineHighM} m`}>
          <Bands marks={[
            { at: rules.lineLowM, label: "basso", tone: "low" },
            { at: rules.lineHighM, label: "medio", tone: "mid" },
            { at: L, label: "alto: pressing o medio", tone: "high" },
          ]} />
          <Tick at={rules.lineLowM} on={active === "lineLowM"} />
          <Tick at={rules.lineHighM} on={active === "lineHighM"} />
        </MiniPitch>
      </div>
      <div className={cls("press")}>
        <p className="pr-caption"><b>Pressing alto</b> · m dalla porta di <i>chi ha palla</i></p>
        <MiniPitch label={`Pressing alto: almeno ${rules.pressPlayers} giocatori nei primi ${rules.pressZoneM} m`}>
          <rect x={0} y={0} width={rules.pressZoneM} height={H} className={`pr-band high${active === "pressPlayers" ? " strong" : ""}`} />
          <text x={rules.pressZoneM / 2} y={H / 2 + 1.3} className="pr-band-text" textAnchor="middle">almeno {rules.pressPlayers} di chi difende</text>
          <line x1={highLine} y1={0} x2={highLine} y2={H} className="pr-defline" />
          <text x={highLine + 1.2} y={H - 2} className="pr-small">linea alta</text>
          <Tick at={rules.pressZoneM} on={active === "pressZoneM"} />
        </MiniPitch>
      </div>
      <div className={cls("ball")}>
        <p className="pr-caption"><b>Con palla</b> · palla, m dalla porta di <i>chi attacca</i></p>
        <MiniPitch label={`Costruzione bassa fino a ${rules.buildUpEndM} m, sviluppo alto da ${rules.finalThirdStartM} m`}>
          <Bands marks={[
            { at: rules.buildUpEndM, label: "costruzione", tone: "low" },
            { at: rules.finalThirdStartM, label: "sviluppo medio", tone: "mid" },
            { at: L, label: "sviluppo alto", tone: "high" },
          ]} />
          <Tick at={rules.buildUpEndM} on={active === "buildUpEndM"} />
          <Tick at={rules.finalThirdStartM} on={active === "finalThirdStartM"} />
        </MiniPitch>
      </div>
      <div className={cls("counter")}>
        <p className="pr-caption"><b>Contropiede</b> · dal recupero fino all'ultimo terzo</p>
        <MiniPitch label={`Contropiede: palla avanti di ${rules.counterM} m entro ${rules.counterS} s`}>
          <line x1={rules.finalThirdStartM} y1={0} x2={rules.finalThirdStartM} y2={H} className="pr-defline" />
          <line x1={counterFrom} y1={H / 2} x2={rules.finalThirdStartM - 1.6} y2={H / 2} className={`pr-arrow${on === "counter" ? " on" : ""}`} />
          <path d={`M ${rules.finalThirdStartM} ${H / 2} l -2.4 -1.8 v 3.6 z`} className={`pr-arrow-head${on === "counter" ? " on" : ""}`} />
          <circle cx={counterFrom} cy={H / 2} r={1} className={`pr-arrow-head${on === "counter" ? " on" : ""}`} />
          {counterFrom >= 16 && <text x={counterFrom - 1.8} y={H / 2 + 1.3} className="pr-band-text" textAnchor="end">recupero</text>}
          <Tick at={rules.finalThirdStartM} on={active === "counterM" || active === "counterS"} text={`+${rules.counterM} m in ${String(rules.counterS).replace(".", ",")} s`} />
        </MiniPitch>
      </div>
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
