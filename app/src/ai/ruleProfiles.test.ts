import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, mergeRules } from "./rules";
import {
  effectiveRules,
  emptySettings,
  nameProblem,
  newProfileId,
  overridesFor,
  parseOverrides,
  profileFile,
  profileFileName,
  readProfileFile,
  readRulesSettings,
  ruleSource,
  uniqueName,
  withImported,
  type RulesSettings,
} from "./ruleProfiles";

const settings: RulesSettings = {
  version: 2,
  default: "serie-c",
  profiles: [
    { id: "predefinito", name: "Predefinito", values: {} },
    { id: "serie-c", name: "Serie C", values: { lineLowM: 30, fillLabels: false } },
    { id: "giovanili", name: "Giovanili", values: { lineHighM: 40 } },
  ],
};

describe("profili delle regole", () => {
  it("il vecchio file (solo le differenze) diventa il profilo «Predefinito»", () => {
    expect(readRulesSettings({ lineLowM: 31, minScore: 0.6, sconosciuta: 3 })).toEqual({
      version: 2, default: "predefinito", profiles: [{ id: "predefinito", name: "Predefinito", values: { lineLowM: 31, minScore: 0.6 } }],
    });
    expect(readRulesSettings({})).toEqual(emptySettings());
    expect(readRulesSettings(null)).toEqual(emptySettings());
  });

  it("il nuovo formato si legge com'è, con valori ripuliti e predefinito valido", () => {
    expect(readRulesSettings(settings)).toEqual(settings);
    const odd = readRulesSettings({ default: "nessuno", profiles: [{ id: "a", name: "A", values: { lineLowM: 999 } }, { id: "a", name: "B" }, { id: "b", name: " a " }] });
    expect(odd).toEqual({ version: 2, default: "a", profiles: [{ id: "a", name: "A", values: { lineLowM: 44 } }] });
  });

  it("regole di una gara = predefinite ← profilo ← valori della gara", () => {
    const own = effectiveRules(settings, { rules_profile: "giovanili", rules_overrides: JSON.stringify({ lineLowM: 25, minScore: 0.7 }) });
    expect(own.profile.id).toBe("giovanili");
    expect(own.rules).toEqual({ ...DEFAULT_RULES, lineHighM: 40, lineLowM: 25, minScore: 0.7 });
    expect(own.overrides).toEqual({ lineLowM: 25, minScore: 0.7 });
    expect(own.missingProfile).toBe(false);
    // No choice: the installation's default profile.
    expect(effectiveRules(settings, { rules_profile: "", rules_overrides: "" }).rules).toEqual({ ...DEFAULT_RULES, lineLowM: 30, fillLabels: false });
    expect(effectiveRules(settings, null).profile.id).toBe("serie-c");
  });

  it("un profilo cancellato fa usare il predefinito, e lo dice", () => {
    const gone = effectiveRules(settings, { rules_profile: "cancellato", rules_overrides: "" });
    expect(gone.profile.id).toBe("serie-c");
    expect(gone.missingProfile).toBe(true);
  });

  it("un valore della gara uguale al profilo non conta come cambiato; i valori rotti si ignorano", () => {
    const same = effectiveRules(settings, { rules_profile: "serie-c", rules_overrides: JSON.stringify({ lineLowM: 30 }) });
    expect(same.overrides).toEqual({});
    expect(parseOverrides("rotto")).toEqual({});
    expect(parseOverrides("[1]")).toEqual({});
    expect(parseOverrides(JSON.stringify({ lineLowM: 99, nuova: 1 }))).toEqual({ lineLowM: 44 });
    // The two ladders stay in order whatever the match says.
    const ladder = effectiveRules(settings, { rules_profile: "giovanili", rules_overrides: JSON.stringify({ lineLowM: 42 }) });
    expect(ladder.rules.lineLowM).toBeLessThan(ladder.rules.lineHighM);
  });

  it("da dove viene ogni valore: gara, profilo o predefinito", () => {
    const e = effectiveRules(settings, { rules_profile: "serie-c", rules_overrides: JSON.stringify({ minScore: 0.7 }) });
    expect(ruleSource("minScore", e.profile, e.overrides)).toBe("match");
    expect(ruleSource("lineLowM", e.profile, e.overrides)).toBe("profile");
    expect(ruleSource("counterM", e.profile, e.overrides)).toBe("default");
    expect(overridesFor(mergeRules({ lineLowM: 30, fillLabels: false, counterM: 25 }), e.profileRules)).toEqual({ counterM: 25 });
  });

  it("nomi e identificativi unici", () => {
    const names = settings.profiles.map((p) => p.name);
    expect(uniqueName(names, "Nuovo")).toBe("Nuovo");
    expect(uniqueName(names, "serie c")).toBe("serie c (2)");
    expect(uniqueName([...names, "Serie C (2)"], "Serie C")).toBe("Serie C (3)");
    expect(newProfileId(settings, "Serie C")).toBe("serie-c-2");
    expect(newProfileId(settings, "Città è")).toBe("citta-e");
    expect(newProfileId(settings, "!!!")).toBe("profilo");
    expect(nameProblem(settings, "  ")).toBeTruthy();
    expect(nameProblem(settings, "SERIE C")).toBeTruthy();
    expect(nameProblem(settings, "Serie C", "serie-c")).toBe("");
    expect(nameProblem(settings, "x".repeat(61))).toBeTruthy();
  });
});

describe("profilo come file", () => {
  it("esportato e reimportato resta uguale", () => {
    const file = profileFile(settings.profiles[1], "0.1.0", new Date("2026-11-14T10:00:00Z"));
    expect(file).toMatchObject({ format: "matchmind-regole-fasi", version: 1, name: "Serie C", app_version: "0.1.0", exported_at: "2026-11-14T10:00:00.000Z" });
    expect(file.values).toEqual({ ...DEFAULT_RULES, lineLowM: 30, fillLabels: false });
    const back = readProfileFile(JSON.stringify(file));
    expect(back).toEqual({ ok: true, name: "Serie C", values: { lineLowM: 30, fillLabels: false }, notices: [] });
    expect(profileFileName({ id: "x", name: "A/B: casa", values: {} })).toBe("Regole AB casa.json");
  });

  it("chiavi sconosciute ignorate e valori fuori dai limiti riportati dentro, con un avviso ciascuno", () => {
    const text = JSON.stringify({ format: "matchmind-regole-fasi", version: 1, name: "Altro staff", values: { lineLowM: 5, minScore: 2, vecchia: 1, nuovissima: true, counterM: "venti", directS: 3 } });
    const r = readProfileFile(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.values).toEqual({ lineLowM: 10, minScore: 0.95, directS: 3 });
    expect(r.notices).toHaveLength(4);
    expect(r.notices[0]).toContain("2 regole sconosciute");
    expect(r.notices[0]).toContain("vecchia, nuovissima");
    expect(r.notices.join(" ")).toContain("Contropiede: palla avanti di");
    expect(r.notices.join(" ")).toContain("Blocco basso sotto: 5 m fuori dai limiti, portato a 10 m");
    expect(r.notices.join(" ")).toContain("Affidabilità minima: 200 % fuori dai limiti, portato a 95 %");
  });

  it("le soglie fuori ordine si sistemano e lo si dice", () => {
    const r = readProfileFile(JSON.stringify({ format: "matchmind-regole-fasi", version: 1, name: "X", values: { lineLowM: 40, lineHighM: 35 } }));
    expect(r.ok && r.values).toEqual({ lineLowM: 34, lineHighM: 35 });
    expect(r.ok && r.notices.join(" ")).toContain("non era prima della soglia successiva");
  });

  it("i file che non sono profili si rifiutano con un messaggio chiaro", () => {
    expect(readProfileFile("non json")).toMatchObject({ ok: false });
    expect(readProfileFile("[]")).toMatchObject({ ok: false });
    expect(readProfileFile(JSON.stringify({ lineLowM: 30 }))).toMatchObject({ ok: false, error: expect.stringContaining("Trama Match") });
    expect(readProfileFile(JSON.stringify({ format: "matchmind-regole-fasi", version: 9, values: {} }))).toMatchObject({ ok: false, error: expect.stringContaining("più recente") });
    expect(readProfileFile(JSON.stringify({ format: "matchmind-regole-fasi", version: 1 }))).toMatchObject({ ok: false });
  });

  it("importato con un nome già usato diventa «(2)»", () => {
    const { settings: next, profile } = withImported(settings, "Serie C", { lineLowM: 33 });
    expect(profile).toEqual({ id: "serie-c-2", name: "Serie C (2)", values: { lineLowM: 33 } });
    expect(next.profiles).toHaveLength(4);
    expect(next.default).toBe("serie-c");
  });
});
