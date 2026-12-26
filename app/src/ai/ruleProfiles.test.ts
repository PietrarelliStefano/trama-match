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
  profileLine,
  readProfileFile,
  startingProfile,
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
    { id: "serie-c", name: "Serie C", values: { buildUpEndM: 30, counterS: 12 } },
    { id: "giovanili", name: "Giovanili", values: { finalThirdStartM: 60 } },
  ],
};

describe("profili delle regole", () => {
  it("il vecchio file (solo le differenze) diventa il profilo «Predefinito»", () => {
    expect(readRulesSettings({ buildUpEndM: 31, minScore: 0.6, sconosciuta: 3 })).toEqual({
      version: 2, default: "predefinito", profiles: [{ id: "predefinito", name: "Predefinito", values: { buildUpEndM: 31, minScore: 0.6 } }],
    });
    expect(readRulesSettings({})).toEqual(emptySettings());
    expect(readRulesSettings(null)).toEqual(emptySettings());
  });

  it("il nuovo formato si legge com'è, con valori ripuliti e predefinito valido", () => {
    expect(readRulesSettings(settings)).toEqual(settings);
    const odd = readRulesSettings({ default: "nessuno", profiles: [{ id: "a", name: "A", values: { buildUpEndM: 999 } }, { id: "a", name: "B" }, { id: "b", name: " a " }] });
    expect(odd).toEqual({ version: 2, default: "a", profiles: [{ id: "a", name: "A", values: { buildUpEndM: 50 } }] });
  });

  it("regole di una gara = predefinite ← profilo ← valori della gara", () => {
    const own = effectiveRules(settings, { rules_profile: "giovanili", rules_overrides: JSON.stringify({ buildUpEndM: 25, minScore: 0.7 }) });
    expect(own.profile.id).toBe("giovanili");
    expect(own.rules).toEqual({ ...DEFAULT_RULES, finalThirdStartM: 60, buildUpEndM: 25, minScore: 0.7 });
    expect(own.overrides).toEqual({ buildUpEndM: 25, minScore: 0.7 });
    expect(own.missingProfile).toBe(false);
    // No choice: the installation's default profile.
    expect(effectiveRules(settings, { rules_profile: "", rules_overrides: "" }).rules).toEqual({ ...DEFAULT_RULES, buildUpEndM: 30, counterS: 12 });
    expect(effectiveRules(settings, null).profile.id).toBe("serie-c");
  });

  it("un profilo cancellato fa usare il predefinito, e lo dice", () => {
    const gone = effectiveRules(settings, { rules_profile: "cancellato", rules_overrides: "" });
    expect(gone.profile.id).toBe("serie-c");
    expect(gone.missingProfile).toBe(true);
  });

  it("un valore della gara uguale al profilo non conta come cambiato; i valori rotti si ignorano", () => {
    const same = effectiveRules(settings, { rules_profile: "serie-c", rules_overrides: JSON.stringify({ buildUpEndM: 30 }) });
    expect(same.overrides).toEqual({});
    expect(parseOverrides("rotto")).toEqual({});
    expect(parseOverrides("[1]")).toEqual({});
    expect(parseOverrides(JSON.stringify({ buildUpEndM: 99, nuova: 1 }))).toEqual({ buildUpEndM: 50 });
    // The two ladders stay in order whatever the match says.
    const ladder = effectiveRules(settings, { rules_profile: "giovanili", rules_overrides: JSON.stringify({ buildUpEndM: 42 }) });
    expect(ladder.rules.buildUpEndM).toBeLessThan(ladder.rules.finalThirdStartM);
  });

  it("da dove viene ogni valore: gara, profilo o predefinito", () => {
    const e = effectiveRules(settings, { rules_profile: "serie-c", rules_overrides: JSON.stringify({ minScore: 0.7 }) });
    expect(ruleSource("minScore", e.profile, e.overrides)).toBe("match");
    expect(ruleSource("buildUpEndM", e.profile, e.overrides)).toBe("profile");
    expect(ruleSource("counterM", e.profile, e.overrides)).toBe("default");
    expect(overridesFor(mergeRules({ buildUpEndM: 30, counterS: 12, counterM: 25 }), e.profileRules)).toEqual({ counterM: 25 });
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
    expect(file.values).toEqual({ ...DEFAULT_RULES, buildUpEndM: 30, counterS: 12 });
    const back = readProfileFile(JSON.stringify(file));
    expect(back).toEqual({ ok: true, name: "Serie C", values: { buildUpEndM: 30, counterS: 12 }, notices: [] });
    expect(profileFileName({ id: "x", name: "A/B: casa", values: {} })).toBe("Regole AB casa.json");
  });

  it("chiavi sconosciute ignorate e valori fuori dai limiti riportati dentro, con un avviso ciascuno", () => {
    const text = JSON.stringify({ format: "matchmind-regole-fasi", version: 1, name: "Altro staff", values: { buildUpEndM: 5, minScore: 2, vecchia: 1, nuovissima: true, counterM: "venti", counterS: 4 } });
    const r = readProfileFile(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.values).toEqual({ buildUpEndM: 20, minScore: 0.95, counterS: 4 });
    expect(r.notices).toHaveLength(4);
    expect(r.notices[0]).toContain("2 regole sconosciute");
    expect(r.notices[0]).toContain("vecchia, nuovissima");
    expect(r.notices.join(" ")).toContain("Contropiede: palla avanti di");
    expect(r.notices.join(" ")).toContain("Costruzione bassa fino a: 5 m fuori dai limiti, portato a 20 m");
    expect(r.notices.join(" ")).toContain("Affidabilità minima: 200 % fuori dai limiti, portato a 95 %");
  });

  it("un profilo salvato prima delle fasi minime si apre: le soglie del blocco sono regole sconosciute", () => {
    const r = readProfileFile(JSON.stringify({ format: "matchmind-regole-fasi", version: 1, name: "X", values: { lineLowM: 40, lineHighM: 50, buildUpEndM: 30 } }));
    expect(r.ok && r.values).toEqual({ buildUpEndM: 30 });
    expect(r.ok && r.notices.join(" ")).toContain("lineLowM, lineHighM");
  });

  it("i file che non sono profili si rifiutano con un messaggio chiaro", () => {
    expect(readProfileFile("non json")).toMatchObject({ ok: false });
    expect(readProfileFile("[]")).toMatchObject({ ok: false });
    expect(readProfileFile(JSON.stringify({ buildUpEndM: 30 }))).toMatchObject({ ok: false, error: expect.stringContaining("Trama Match") });
    expect(readProfileFile(JSON.stringify({ format: "matchmind-regole-fasi", version: 9, values: {} }))).toMatchObject({ ok: false, error: expect.stringContaining("più recente") });
    expect(readProfileFile(JSON.stringify({ format: "matchmind-regole-fasi", version: 1 }))).toMatchObject({ ok: false });
  });

  it("importato con un nome già usato diventa «(2)»", () => {
    const { settings: next, profile } = withImported(settings, "Serie C", { buildUpEndM: 33 });
    expect(profile).toEqual({ id: "serie-c-2", name: "Serie C (2)", values: { buildUpEndM: 33 } });
    expect(next.profiles).toHaveLength(4);
    expect(next.default).toBe("serie-c");
  });
});

describe("profili di partenza (A4)", () => {
  const settings = readRulesSettings({
    version: 2, default: "predefinito", starters: 1,
    profiles: [
      { id: "predefinito", name: "Predefinito", values: {} },
      { id: "professionisti", name: "Professionisti", values: {} },
      { id: "femminile", name: "Femminile", values: {} },
      { id: "dilettanti", name: "Dilettanti", values: {} },
    ],
  });

  it("nascono con i valori di oggi: stesse regole del Predefinito", () => {
    for (const id of ["professionisti", "femminile", "dilettanti"])
      expect(effectiveRules(settings, { rules_profile: id }).rules).toEqual(DEFAULT_RULES);
  });

  it("una gara femminile parte da «Femminile», le altre dal profilo dell'installazione", () => {
    expect(startingProfile("women", settings)).toBe("femminile");
    expect(startingProfile("men", settings)).toBe("");
    expect(startingProfile("", settings)).toBe("");
    const renamed = { ...settings, profiles: settings.profiles.map((p) => (p.id === "femminile" ? { ...p, id: "mio", name: "femminile" } : p)) };
    expect(startingProfile("women", renamed)).toBe("mio");
    const gone = { ...settings, profiles: settings.profiles.filter((p) => p.id !== "femminile") };
    expect(startingProfile("women", gone)).toBe("");
    expect(startingProfile("women", { ...settings, default: "femminile" })).toBe("");
  });

  it("riga del profilo di una gara", () => {
    expect(profileLine(settings, { rules_profile: "dilettanti" })).toBe("Dilettanti");
    expect(profileLine(settings, null)).toBe("Predefinito");
    const key = Object.keys(DEFAULT_RULES)[0] as keyof typeof DEFAULT_RULES;
    const v = DEFAULT_RULES[key];
    const other = typeof v === "boolean" ? !v : (v as number) + 1;
    expect(profileLine(settings, { rules_profile: "femminile", rules_overrides: JSON.stringify({ [key]: other }) })).toBe("Femminile · 1 valore di questa gara");
  });
});
