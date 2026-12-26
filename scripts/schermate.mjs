// Schermate delle pagine principali per i blocchi estetici (docs/PIANO_ESTETICA.md, docs/PIANO_MATCH_3.md): prima e
// dopo, a 1280, 1440 e 390 px.
//
//   node scripts/schermate.mjs <cartella di uscita>
//
// Serve l'interfaccia costruita (cd app && npm run build) e il motore installato (engine/.venv). Lo script avvia il
// motore su una cartella dati temporanea, crea una gara di prova (video WebM sintetico, rose, tag, proposte, un montaggio
// e un report; più una gara esportata e importata col video da ricollegare) e fotografa Gare, Gara, Analisi (Taggare e Rivedere), Editor ed Export, Report
// (elenco, poi modulo e anteprima con la gara di prova collegata, senza rete). Non tocca i dati veri.
// Finisce con un errore se una pagina si rompe (errore non intercettato o riquadro «Questa pagina ha avuto un problema»)
// o se una schermata è quasi tutta di un colore (PROGETTAZIONE.md §14.A0): le schermate si scrivono comunque.
// Trama Match ha solo il tema scuro: le schermate sono tutte in quello.
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? "schermate");
mkdirSync(out, { recursive: true });
const home = mkdtempSync(path.join(tmpdir(), "trama-schermate-"));
const port = 8790 + Math.floor(Math.random() * 100);
const base = `http://127.0.0.1:${port}`;

const engine = spawn(path.join(root, "engine/.venv/bin/python"), ["-m", "trama_match.main"], {
  env: { ...process.env, TRAMA_MATCH_HOME: home, TRAMA_MATCH_PORT: String(port), TRAMA_MATCH_STATIC_DIR: path.join(root, "app/dist") },
  stdio: "ignore",
});

async function api(method, url, body) {
  const res = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

// A7: the marks of the last report preview of each page (where the blocks are drawn), and how many came.
const previewsOf = new WeakMap();
function watchPreviews(page) {
  const seen = { marks: [], count: 0 };
  previewsOf.set(page, seen);
  page.on("response", async (res) => {
    if (res.request().method() !== "POST" || !res.ok() || !/\/api\/reports\/[^/]+\/preview$/.test(new URL(res.url()).pathname)) return;
    try {
      seen.marks = (await res.json()).marks ?? seen.marks;
      seen.count++;
    } catch { /* the page went away */ }
  });
}

async function ready() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + "/api/health")).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Il motore non parte");
}

function event(id, video, start, end, moment, owner, phase, extra = {}) {
  const attack = owner === "home";
  return {
    id, video_id: video, kind: "moment", moment, owner, attack_phase: attack ? phase : "", defense_phase: attack ? "" : phase,
    code: "", at: null, start, end, labels: {}, players: [], note: "", origin: "manual", status: "confirmed", ...extra,
  };
}

try {
  await ready();
  const video = path.join(home, "partita.webm");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=120",
    "-c:v", "libvpx-vp9", "-b:v", "300k", "-deadline", "realtime", "-cpu-used", "8", video]);
  const project = await api("POST", "/api/projects", {
    home_name: "Frosinone", away_name: "Sassuolo", name: "Frosinone – Sassuolo", competition: "Serie A", match_date: "2026-10-16",
    venue: "Stirpe", home_color: "#F2C230", away_color: "#1E8F4E",
  });
  await api("PATCH", `/api/projects/${project.id}`, { analysis_team: "home", home_formation: "4-3-3", away_formation: "4-2-3-1" });
  const v = await api("POST", `/api/projects/${project.id}/videos`, { path: video, part: "ALTRO" });
  await api("PATCH", `/api/projects/${project.id}/videos/${v.id}`, { kickoff_offset: 2.5, second_half: 60 });
  const players = (prefix, n) => Array.from({ length: 14 }, (_, i) => ({
    number: i + 1, name: `${prefix} ${String.fromCharCode(65 + i)}.`, role: i === 0 ? "G" : i < 5 ? "D" : i < 8 ? "M" : "F",
    starter: i < 11, minutes: i < 11 ? 90 : 0,
  }));
  await api("PUT", `/api/projects/${project.id}/players/home`, { players: players("Rossi", 14) });
  await api("PUT", `/api/projects/${project.id}/players/away`, { players: players("Bianchi", 14) });
  const phases = [["possesso", "home", "costruzione_bassa"], ["possesso", "away", "pressing_alto"], ["transizione", "home", "contropiede"],
    ["possesso", "home", "sviluppo_medio"], ["transizione", "away", "riaggressione"], ["possesso", "away", "blocco_medio"]];
  const upsert = phases.map(([moment, owner, phase], i) => event(`t${i}`, v.id, 5 + i * 14, 17 + i * 14, moment, owner, phase));
  upsert.push(event("p1", v.id, 92, 104, "possesso", "home", "sviluppo_alto", {
    origin: "ai", status: "proposed", ai_score: 0.72, ai_reason: "Palla oltre la metà campo per 9 s con 6 giocatori avanti",
  }));
  await api("POST", `/api/projects/${project.id}/events/batch`, { upsert, delete: [] });
  await api("POST", `/api/projects/${project.id}/sequences`, { name: "Costruzione dal basso", doc: null });
  // A second match with the halves in two videos and no kickoff set: what Gara says when it is missing.
  const bare = await api("POST", "/api/projects", { home_name: "Lecce", away_name: "Pisa", competition: "Serie A", match_date: "2026-11-02" });
  await api("POST", `/api/projects/${bare.id}/videos`, { path: video, part: "1T" });
  await api("POST", `/api/projects/${bare.id}/videos`, { path: video, part: "2T" });
  // A third match without a video, with logos (F9: the colours placeholder); logos are only set by ESPN, so here
  // two synthetic ones go straight into the cache and the database.
  const empty = await api("POST", "/api/projects", { home_name: "Roma", away_name: "Lazio", competition: "Serie A", match_date: "2026-11-09",
    home_color: "#8E1F2F", away_color: "#87D8F7" });
  const logos = path.join(home, "cache", "loghi");
  mkdirSync(logos, { recursive: true });
  for (const [name, color] of [["espn-1.png", "0xF2C230"], ["espn-2.png", "0x1E8F4E"], ["espn-3.png", "0x8E1F2F"], ["espn-4.png", "0x87D8F7"]]) {
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${color}:s=96x96`,
      "-vf", "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(hypot(X-48,Y-48),44),255,0)'", "-frames:v", "1", path.join(logos, name)]);
  }
  const setLogos = (id, homeLogo, awayLogo) => execFileSync(path.join(root, "engine/.venv/bin/python"), ["-c",
    "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('UPDATE project SET home_logo=?, away_logo=?', sys.argv[2:]); c.commit()",
    path.join(home, "progetti", id, "project.db"), homeLogo, awayLogo]);
  setLogos(project.id, "espn-1.png", "espn-2.png");
  setLogos(empty.id, "espn-3.png", "espn-4.png");
  // With its team, as the interface makes them: a report without one used to take the whole page down (A0).
  await api("POST", "/api/reports", { name: "Frosinone: ultime partite", team: "Frosinone" });
  // F8: a match exported and imported again whose video is not where it was: Gara offers «Trova il file…».
  const moved = path.join(home, "udinese-genoa.webm");
  copyFileSync(video, moved);
  const travelling = await api("POST", "/api/projects", { home_name: "Udinese", away_name: "Genoa", competition: "Serie A", match_date: "2026-11-23" });
  await api("POST", `/api/projects/${travelling.id}/videos`, { path: moved, part: "1T" });
  mkdirSync(path.join(home, "zip"));
  const file = await api("POST", `/api/projects/${travelling.id}/export`, { folder: path.join(home, "zip") });
  await api("DELETE", `/api/projects/${travelling.id}`);
  rmSync(moved);
  const imported = (await api("POST", "/api/projects/import", { path: file.path })).project;
  // The card pictures are made in the background (F9): wait for those of the two matches with a video.
  for (let i = 0; i < 100; i++) {
    const listed = await api("GET", "/api/projects");
    if (listed.filter((p) => p.poster).length >= 2) break;
    await new Promise((r) => setTimeout(r, 200));
  }

  const browser = await chromium.launch();
  // A0: what makes the run fail. A blank page to count colours in (no image library needed), the errors seen.
  const problems = [];
  const checker = await (await browser.newContext()).newPage();
  const FLAT_SHARE = 0.995;   // black pages were 100%; the sparsest good one (one report listed, 1440 px) 98.3%
  async function flatShare(png) {
    return checker.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const counts = new Map();
      let best = 0;
      for (let i = 0; i < data.length; i += 4) {
        const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);   // 16 levels a channel
        const n = (counts.get(key) ?? 0) + 1;
        counts.set(key, n);
        if (n > best) best = n;
      }
      return best / (data.length / 4);
    }, png.toString("base64"));
  }
  async function shot(page, name, options = {}) {
    const file = path.join(out, `${name}.png`);
    const png = await page.screenshot({ path: file, ...options });
    const share = await flatShare(png);
    if (share > FLAT_SHARE) problems.push(`${name}: ${Math.round(share * 1000) / 10}% dei pixel di un solo colore`);
    if (await page.locator(".page-error").count()) problems.push(`${name}: «Questa pagina ha avuto un problema»`);
    // A6: one amber action at most in view and usable, in the top layer (the open window, if any: the page under
    // its scrim is dimmed and out of use). A disabled one is drawn neutral, so it does not count.
    const amber = await page.evaluate(() => {
      const layers = document.querySelectorAll(".scrim");
      const root = layers.length ? layers[layers.length - 1] : document.body;
      return [...root.querySelectorAll(".btn.primary")]
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return !b.disabled && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && getComputedStyle(b).visibility !== "hidden";
        })
        .map((b) => (b.textContent ?? "").trim());
    });
    if (amber.length > 1) problems.push(`${name}: ${amber.length} azioni ambra (${amber.join(" · ")})`);
  }
  const watch = (page, suffix) => page.on("pageerror", (e) => problems.push(`${page.url().split("#")[1] ?? "/"} (${suffix}): ${e.message}`));
  const pages = [
    ["01-gare", "#/"],
    ["02-gara", `#/p/${project.id}/gara`],
    ["02c-gara-senza-calcio", `#/p/${bare.id}/gara`],
    ["02d-gara-importata", `#/p/${imported.id}/gara`],
    ["03-analisi", `#/p/${project.id}/analisi`],
    ["05-editor", `#/p/${project.id}/editor`],
    ["07-report", `#/p/${project.id}/report`],
  ];
  // Every page also at 1440 px (PIANO_MATCH_3.md), the width where a capped page left empty bands at the sides (EM6).
  for (const [width, height, suffix] of [[1280, 800, "1280"], [1440, 900, "1440"], [390, 844, "390"]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    watch(page, suffix);
    watchPreviews(page);
    for (const [name, hash] of pages) {
      await page.goto(`${base}/${hash}`);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(800);
      if (name === "07-report") {
        // The list first, then the report open with the test match linked: form and preview, without the network.
        await shot(page, `07b-report-elenco-${suffix}`);
        try {
          await page.locator(".report-card-open").first().click({ timeout: 10000 });
          // The first width links the test match; the report keeps it, so the next ones find it already there.
          await page.getByText("Squadra e partite").first().waitFor({ timeout: 10000 });
          const useMatches = page.getByRole("button", { name: /Usa le gare in Trama Match/ });
          if (await useMatches.isVisible()) await useMatches.click();
          await page.locator('img[alt="Pagina 1 del report"]').waitFor({ timeout: 20000 }).catch(() => {});
          await page.waitForTimeout(400);
        } catch (e) {
          problems.push(`07-report-${suffix}: il report non si apre (${e.message.split("\n")[0]})`);
        }
      }
      await shot(page, `${name}-${suffix}`);
      if (name === "07-report" && width >= 1280) {
        // A7: the comment of section 2 and the probable eleven changed from the preview, never opening «Tutti i campi».
        const tag = (t) => `07-report-${suffix}: ${t}`;
        try {
          const report = (await api("GET", "/api/reports")).find((r) => r.matches?.length) ?? (await api("GET", "/api/reports"))[0];
          const seen = previewsOf.get(page);
          const clickRef = async (ref) => {
            for (let i = 0; i < 40 && !seen.marks.some((m) => m.ref === ref); i++) {
              // The marks come with the next preview: nudge it by opening the section from the index.
              if (i === 0) await page.locator(".report-index-item", { hasText: "Team overview" }).first().click();
              await page.waitForTimeout(250);
            }
            const m = seen.marks.find((k) => k.ref === ref);
            if (!m) throw new Error(`nell'anteprima manca il blocco ${ref}`);
            const img = page.locator(`img[alt="Pagina ${m.page} del report"]`);
            await img.scrollIntoViewIfNeeded();
            const box = await img.boundingBox();
            await page.mouse.click(box.x + box.width * (m.x + m.w / 2), box.y + box.height * (m.y + m.h / 2));
            await page.waitForTimeout(400);
          };
          const text = `Pressa alto con la punta (${suffix}).`;
          await clickRef("comment:overview");
          const area = page.locator('.report-block textarea[data-field="comment:overview"]');
          if (!(await area.count())) throw new Error("il clic sul commento non apre il pannello del blocco");
          await area.fill("");
          await area.focus();
          const before = seen.count;
          await page.keyboard.type(text, { delay: 15 });
          for (let i = 0; i < 40 && seen.count === before; i++) await page.waitForTimeout(250);
          await page.waitForTimeout(800);
          const kept = await page.evaluate(() => document.activeElement?.getAttribute("data-field"));
          if (seen.count === before) problems.push(tag("l'anteprima non si rigenera dopo il commento"));
          if (kept !== "comment:overview") problems.push(tag(`l'anteprima che si rigenera toglie il fuoco al commento (${kept})`));
          if ((await area.inputValue()) !== text) problems.push(tag("il testo del commento si è perso mentre l'anteprima si rigenerava"));
          await shot(page, `07c-report-commento-${suffix}`);
          const want = suffix === "1280" ? "4-4-2" : "3-5-2";
          await clickRef("field:overview:slots");
          const system = page.locator('.report-block [data-field="formation"] [role=combobox]').first();
          if (!(await system.count())) throw new Error("il clic sulla probabile formazione non apre i suoi campi");
          await system.click();
          await page.locator(".tsel-list .tsel-option", { hasText: `1-${want}` }).first().click();
          await page.waitForTimeout(600);
          await shot(page, `07d-report-formazione-${suffix}`);
          if (await page.locator(".report-all-bar").count()) problems.push(tag("si è aperto «Tutti i campi»"));
          await page.getByText("Salvato", { exact: true }).first().waitFor({ timeout: 10000 }).catch(() => {});
          await page.waitForTimeout(1200);
          const saved = await api("GET", `/api/reports/${report.id}`);
          if (saved.comments?.overview !== text) problems.push(tag("il commento della sezione 2 non è nel report salvato"));
          if (saved.overview?.formation !== want) problems.push(tag(`la probabile formazione salvata è «${saved.overview?.formation}» invece di «${want}»`));
          await page.locator("#report-all-fields").click();
          await page.waitForTimeout(500);
          await shot(page, `07e-report-tutti-i-campi-${suffix}`);
          if (suffix === "1280") {
            await page.setViewportSize({ width: 1100, height: 800 });
            await page.waitForTimeout(600);
            await shot(page, `07f-report-schede-1100`);
            await page.setViewportSize({ width, height });
          }
        } catch (e) {
          problems.push(tag(e.message.split("\n")[0]));
        }
      }
      if (name.startsWith("02")) {
        // A2: one amber action at most, and the list (or the summary) with the player without scrolling.
        const check = await page.evaluate(() => {
          const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const primaries = [...document.querySelectorAll(".gara-page .btn.primary")].filter(visible).length;
          const side = document.querySelector(".prep-side")?.getBoundingClientRect();
          return { primaries, sideBottom: side ? side.bottom : 0, height: innerHeight };
        });
        if (check.primaries > 1) problems.push(`${name}-${suffix}: ${check.primaries} azioni ambra in Prepara`);
        if (width >= 1280 && check.sideBottom > check.height) problems.push(`${name}-${suffix}: la lista di preparazione esce dallo schermo`);
      }
      if (name === "02-gara") {
        const edit = page.getByRole("button", { name: "Modifica" }).first();
        if (await edit.count()) {
          await edit.click();
          await page.waitForTimeout(300);
          await shot(page, `02e-prepara-lista-${suffix}`);
          await page.getByRole("button", { name: "Fatto" }).first().click();
        } else problems.push(`02-gara-${suffix}: la gara di prova non arriva a «Pronta»`);
        await page.getByRole("button", { name: "Rose", exact: true }).first().click().catch(() => {});
        await page.waitForTimeout(500);
        await shot(page, `02f-prepara-rose-${suffix}`);
        // A4: «Regole AI» says the profile of the match and lets it change.
        await page.getByRole("button", { name: "Regole AI", exact: true }).first().click().catch(() => {});
        await page.waitForTimeout(500);
        if (await page.locator("#prep-profile").count()) {
          await shot(page, `02g-prepara-regole-${suffix}`);
          await page.locator("#prep-profile").click();
          await page.waitForTimeout(300);
          const names = await page.locator(".tsel-list .tsel-option").allTextContents();
          for (const want of ["Professionisti", "Femminile", "Dilettanti"])
            if (!names.includes(want)) problems.push(`02-gara-${suffix}: manca il profilo di partenza «${want}» (${names.join(", ")})`);
          await shot(page, `02h-prepara-profili-${suffix}`);
          await page.keyboard.press("Escape");
          if (suffix === "1280") {
            await page.getByRole("button", { name: "Apri le regole…" }).click();
            await page.waitForTimeout(1200);
            if (!(await page.locator(".scrim").count())) problems.push(`02-gara-${suffix}: «Apri le regole…» non apre la finestra Regole in Analisi`);
            await page.keyboard.press("Escape");
            await page.goto(`${base}/#/p/${project.id}/gara`);
            await page.waitForLoadState("networkidle");
            await page.waitForTimeout(500);
          }
        } else problems.push(`02-gara-${suffix}: in «Regole AI» manca il profilo della gara`);
        await page.getByRole("button", { name: "Rose", exact: true }).first().click().catch(() => {});
        const calendar = page.getByRole("button", { name: /Scegli dal calendario/ }).first();
        if (await calendar.count()) {
          await calendar.click();
          await page.waitForTimeout(400);
          await shot(page, `02b-calendario-${suffix}`);
          await page.keyboard.press("Escape");
        }
        // The panel is remembered: back to Video for the next width.
        await page.getByRole("button", { name: "Video", exact: true }).first().click().catch(() => {});
      }
      if (name === "01-gare") {
        await page.getByRole("button", { name: "Cerca un comando o una gara" }).click();
        await page.waitForTimeout(400);
        await shot(page, `01b-paletta-${suffix}`);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Nuova gara" }).first().click();
        await page.waitForTimeout(400);
        await shot(page, `01c-nuova-gara-${suffix}`);
        await page.keyboard.press("Escape");
        // F8: the card's buttons, «Esporta la gara», «Importa una gara».
        await page.locator(".match-card").first().hover();
        await page.waitForTimeout(200);
        await shot(page, `01d-gare-scheda-${suffix}`);
        await page.locator(".match-card").first().getByRole("button", { name: /^Esporta / }).click();
        await page.waitForTimeout(500);
        await shot(page, `01e-esporta-gara-${suffix}`);
        await page.keyboard.press("Escape");
        const importButton = page.getByRole("button", { name: "Importa una gara…" }).first();
        if (await importButton.isVisible()) await importButton.click();
        else await page.evaluate(() => window.tramaMatch?.command("projects:import"));   // phone width: from the palette
        await page.waitForTimeout(500);
        await shot(page, `01f-importa-gara-${suffix}`);
        await page.keyboard.press("Escape");
        // F7b: «Coda» → «Più gare…», with three matches to analyse (one with a video that is gone).
        await page.route("**/api/queue/candidates", (route) => route.fulfill({ json: [
          { project_id: "a", name: "Frosinone – Sassuolo", videos: 2, seconds: 5760, missing: 0 },
          { project_id: "b", name: "Lecce – Pisa", videos: 1, seconds: 5820, missing: 0 },
          { project_id: "c", name: "Roma – Lazio", videos: 2, seconds: 5700, missing: 1 },
        ] }));
        const queueButton = page.getByRole("button", { name: /^Coda/ }).first();
        if (await queueButton.isVisible()) {
          await queueButton.click();
          await page.getByRole("button", { name: "Più gare…" }).click();
          await page.waitForTimeout(400);
          await page.getByRole("checkbox").nth(0).check();
          await page.getByRole("checkbox").nth(2).check();
          await page.waitForTimeout(200);
          await shot(page, `01g-coda-piu-gare-${suffix}`);
          await page.keyboard.press("Escape");
        }
        await page.unroute("**/api/queue/candidates");
      }
      if (name === "05-editor") {
        // A1: no Export page; the window of the Montaggio (empty montage → «Clip dai tag»).
        try {
          await page.getByRole("button", { name: /^Esporta…/ }).first().click({ timeout: 10000 });
          await page.locator(".export-dialog").first().waitFor({ timeout: 10000 });
          await page.waitForTimeout(500);
          await shot(page, `06-export-finestra-${suffix}`);
          // A6: Esc on an open Select closes its list, not the window.
          const quality = page.locator(".export-dialog [role='combobox']").first();
          if (await quality.count()) {
            await quality.click();
            await page.waitForTimeout(200);
            if (!(await page.locator(".tsel-list").count())) problems.push(`06-export-finestra-${suffix}: il Select non apre l'elenco`);
            await page.keyboard.press("Escape");
            await page.waitForTimeout(200);
            if (await page.locator(".tsel-list").count()) problems.push(`06-export-finestra-${suffix}: Esc non chiude l'elenco`);
            if (!(await page.locator(".export-dialog").count())) problems.push(`06-export-finestra-${suffix}: Esc sul Select ha chiuso la finestra`);
          }
          await page.keyboard.press("Escape");
        } catch (e) {
          problems.push(`06-export-finestra-${suffix}: la finestra di export non si apre (${e.message.split("\n")[0]})`);
        }
        // The job centre with an export going here, one done, one queued for the night and one of another match.
        const job = (id, status, extra = {}) => ({ id, name: `Montaggio ${id}`, mode: "sequence", status, progress: 0.46, step: "Unione delle clip",
          folder: "/Users/analista/Movies", outputs: status === "done" ? ["/Users/analista/Movies/Costruzione dal basso.mp4"] : [], error: "",
          created_at: "2026-12-17T18:00:00+00:00", finished_at: status === "done" ? "2026-12-17T18:05:00+00:00" : null, ...extra });
        await page.route(`**/api/projects/${project.id}/exports`, (route) => route.fulfill({ json: [
          job("Pressing alto", "running"), job("Notte", "queued"), job("Costruzione dal basso", "done"),
        ] }));
        await page.route("**/api/exports?*", (route) => route.fulfill({ json: [
          job("Palle inattive", "running", { progress: 0.2, project_id: bare.id, project_name: "Lecce – Pisa" }),
        ] }));
        await page.reload();
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(800);
        await page.locator(".jobs-btn").first().click();
        await page.waitForTimeout(600);
        await shot(page, `06b-centro-lavori-${suffix}`);
        await page.keyboard.press("Escape");
        await page.unroute(`**/api/projects/${project.id}/exports`);
        await page.unroute("**/api/exports?*");
        const help = page.getByRole("button", { name: "Come si usa il montaggio" }).first();
        if (await help.count()) {
          await help.click();
          await page.waitForTimeout(400);
          await shot(page, `05b-editor-aiuto-${suffix}`);
          await page.keyboard.press("Escape");
        }
      }
      if (name === "03-analisi") {
        // A4: «Impostazioni AI» with «Avanzate» closed shows at most six commands; «Avanzate» is remembered.
        const settings = page.getByRole("button", { name: /^Impostazioni AI/ }).first();
        const commands = () => page.evaluate(() => [...document.querySelectorAll(".ai-commands button, .ai-commands [role=combobox]")]
          .filter((b) => b.getBoundingClientRect().width > 0 && !b.closest(".tsel-list")).map((b) => b.textContent.trim()));
        if (await settings.count()) {
          await settings.click();
          await page.waitForTimeout(500);
          const advanced = page.locator("#ai-advanced");
          if ((await advanced.getAttribute("aria-expanded")) !== "false") problems.push(`03-analisi-${suffix}: «Avanzate» non parte chiuso`);
          const shown = await commands();
          if (shown.length > 6) problems.push(`03-analisi-${suffix}: ${shown.length} comandi in «Impostazioni AI» senza Avanzate (${shown.join(" | ")})`);
          await shot(page, `03e-impostazioni-ai-${suffix}`);
          await advanced.click();
          await page.waitForTimeout(400);
          await shot(page, `03f-impostazioni-ai-avanzate-${suffix}`);
          await page.reload();
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(800);
          await page.getByRole("button", { name: /^Impostazioni AI/ }).first().click();
          await page.waitForTimeout(400);
          if ((await page.locator("#ai-advanced").getAttribute("aria-expanded")) !== "true") problems.push(`03-analisi-${suffix}: «Avanzate» non resta aperto dopo il riavvio`);
          await page.locator("#ai-advanced").click();
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
        } else problems.push(`03-analisi-${suffix}: manca «Impostazioni AI»`);
        // A3: the pad in «Essenziale» is all in view with the formations open, and no name is cut.
        const lineups = page.locator("button[aria-expanded='false']", { hasText: "Formazioni" }).first();
        if (await lineups.count()) {
          await lineups.click();
          await page.waitForTimeout(400);
          await shot(page, `03a-analisi-formazioni-aperte-${suffix}`);
        }
        const pad = await page.evaluate(() => {
          const cw = document.querySelector(".cw");
          if (!cw) return { missing: true };
          let scrolls = false;
          const bottom = cw.getBoundingClientRect().bottom;
          for (let el = cw.parentElement; el && el !== document.body; el = el.parentElement) {
            const st = getComputedStyle(el);
            if (/(auto|scroll|hidden)/.test(st.overflowY) && bottom > el.getBoundingClientRect().bottom + 1) scrolls = true;
          }
          if (bottom > window.innerHeight) scrolls = true;
          const cut = [...cw.querySelectorAll(".cw-name")].filter((n) => n.scrollWidth > n.clientWidth + 1 || /…$/.test(n.textContent ?? "")).map((n) => n.textContent);
          return { missing: false, scrolls, cut };
        });
        if (pad.missing) problems.push(`03-analisi-${suffix}: manca la pulsantiera`);
        else {
          if (pad.scrolls) problems.push(`03-analisi-${suffix}: la pulsantiera «Essenziale» non sta tutta in vista`);
          if (pad.cut.length) problems.push(`03-analisi-${suffix}: nomi tagliati ${pad.cut.join(", ")}`);
        }
        const full = page.getByRole("radio", { name: "Completa" }).first();
        if (await full.count()) {
          await full.click();
          await page.waitForTimeout(300);
          await shot(page, `03b-pulsantiera-completa-${suffix}`);
          await page.getByRole("radio", { name: "Essenziale" }).first().click();
          await page.waitForTimeout(300);
        } else problems.push(`03b-pulsantiera-completa-${suffix}: manca il livello «Completa»`);
        // A3: a TN just tagged asks for its sub-phase in «Ultimi tag».
        await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
        await page.keyboard.press("x");
        await page.waitForTimeout(500);
        if (await page.locator(".lt-subs").count()) await shot(page, `03c-ultimi-tag-sottofase-${suffix}`);
        else problems.push(`03c-ultimi-tag-sottofase-${suffix}: dopo X non c'è la scelta della sottofase`);
        const del = page.locator(".lt-row").first().getByRole("button", { name: /^Elimina/ });
        if (await del.count()) {
          await del.click();
          await page.waitForTimeout(300);
        }
        const review = page.getByText(/^Rivedere/).first();
        if (await review.count()) {
          await review.click();
          await page.waitForTimeout(600);
          await shot(page, `04-analisi-rivedere-${suffix}`);
          // A6: the filter is the app's Select: open with the keyboard, arrows and letters move, Esc keeps the value.
          const filter = page.locator(".rq-filter").first();
          if (await filter.count()) {
            const before = await filter.getAttribute("data-value");
            await filter.focus();
            await page.keyboard.press("ArrowDown");
            await page.waitForTimeout(200);
            await page.keyboard.press("ArrowDown");
            await page.waitForTimeout(200);
            await shot(page, `04c-rivedere-filtro-aperto-${suffix}`);
            if (!(await page.locator(".tsel-list .tsel-option.active").count())) problems.push(`04c-rivedere-filtro-aperto-${suffix}: nessuna voce attiva`);
            await page.keyboard.press("Escape");
            await page.waitForTimeout(200);
            if ((await filter.getAttribute("data-value")) !== before) problems.push(`04c-rivedere-filtro-aperto-${suffix}: Esc ha cambiato il filtro`);
            if (await page.locator(".tsel-list").count()) problems.push(`04c-rivedere-filtro-aperto-${suffix}: Esc non chiude l'elenco`);
          } else problems.push(`04c-rivedere-filtro-aperto-${suffix}: manca il filtro`);
          // A1: «Clip dai tag…» on the confirmed tags of the filter.
          const clips = page.getByRole("button", { name: "Clip dai tag…" }).first();
          if (await clips.count()) {
            await clips.click();
            await page.waitForTimeout(600);
            await shot(page, `04b-rivedere-clip-dai-tag-${suffix}`);
            await page.keyboard.press("Escape");
          } else problems.push(`04b-rivedere-clip-dai-tag-${suffix}: manca «Clip dai tag…»`);
        }
      }
    }
    await ctx.close();
  }

  // A5: «Disegna», end to end. A clip in the montage, F opens Disegna on the freeze frame, ⇧A and five arrows in a
  // row, Esc (tool), Esc (out): the saved montage has the five arrows on the freeze, then a test export makes the file.
  const arrowsOnFreeze = async () => {
    const seqs = await api("GET", `/api/projects/${project.id}/sequences`);
    const freezes = seqs.flatMap((q) => q.doc?.items ?? []).filter((it) => it.kind === "freeze");
    return freezes.map((f) => (f.graphics ?? []).filter((g) => g.type === "arrow").length);
  };
  const drawArrows = async (page, n) => {
    const box = await page.locator(".editor-viewer canvas").last().boundingBox();
    for (let i = 0; i < n; i++) {
      const y = box.y + box.height * (0.25 + i * 0.1);
      await page.mouse.move(box.x + box.width * 0.3, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.5, y + 10, { steps: 6 });
      await page.mouse.move(box.x + box.width * 0.6, y + 20, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(150);
    }
    return box;
  };
  for (const [width, height, suffix] of [[1280, 800, "1280"], [1440, 900, "1440"]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    watch(page, suffix);
    const tag = (s) => `08-disegna-${suffix}: ${s}`;
    try {
      await page.goto(`${base}/#/p/${project.id}/editor`);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(800);
      if (suffix === "1280") {
        await page.locator(".bin-list:not(.bin-list-external) .bin-row button.icon").first().click();
        await page.waitForTimeout(800);
      }
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
      await page.keyboard.press("f");
      await page.waitForTimeout(600);
      if (!(await page.locator(".editor.drawing").count())) problems.push(tag("dopo F non si apre Disegna"));
      const before = (await arrowsOnFreeze()).reduce((a, b) => a + b, 0);
      await page.keyboard.press("Shift+A");
      const box = await drawArrows(page, suffix === "1280" ? 5 : 1);
      await page.waitForTimeout(500);
      await shot(page, `08-disegna-${suffix}`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      if (!(await page.locator(".editor.drawing").count())) problems.push(tag("il primo Esc è uscito da Disegna invece di lasciare lo strumento"));
      // The last arrow: its quick bar, then «Dettagli».
      const y = box.y + box.height * (0.25 + (suffix === "1280" ? 4 : 0) * 0.1);
      await page.mouse.click(box.x + box.width * 0.45, y + 8);
      await page.waitForTimeout(400);
      if (await page.locator(".gbar").count()) await shot(page, `08b-disegna-barra-${suffix}`);
      else problems.push(tag("cliccando la freccia non compare la barra rapida"));
      await page.keyboard.press("Control+i");
      await page.waitForTimeout(400);
      if (!(await page.locator(".editor.drawing.details .editor-inspector").isVisible())) {
        const details = page.locator("#draw-details");
        if (await details.count()) await details.click();
        await page.waitForTimeout(300);
      }
      if (await page.locator(".editor.drawing.details .editor-inspector").isVisible()) await shot(page, `08c-disegna-dettagli-${suffix}`);
      else problems.push(tag("«Dettagli» non si apre"));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      if (await page.locator(".editor.details").count()) problems.push(tag("Esc non chiude «Dettagli»"));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      if (await page.locator(".editor.drawing").count()) problems.push(tag("Esc non esce da Disegna"));
      // Saved: the arrows are on a freeze frame.
      await page.getByText("Salvato", { exact: true }).first().waitFor({ timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const after = (await arrowsOnFreeze()).reduce((a, b) => a + b, 0);
      const want = suffix === "1280" ? 5 : 1;
      if (after - before !== want) problems.push(tag(`nel montaggio salvato ${after - before} frecce nuove sui fermi immagine invece di ${want}`));
      if (suffix === "1280") {
        // The test export, light quality, into the script's temporary folder.
        const folder = path.join(home, "export-prova");
        mkdirSync(folder, { recursive: true });
        await page.getByRole("button", { name: /^Esporta…/ }).first().click();
        await page.locator(".export-dialog").first().waitFor({ timeout: 10000 });
        await page.locator("#ex-q").click();
        await page.locator(".tsel-list .tsel-option", { hasText: /^Leggera/ }).first().click();
        await page.locator("#ex-folder").fill(folder);
        const known = new Set((await api("GET", "/api/exports?recent_s=600")).map((j) => j.id));
        await page.locator(".export-go").click();
        let job = null;
        for (let i = 0; i < 240; i++) {
          await page.waitForTimeout(500);
          const jobs = await api("GET", "/api/exports?recent_s=600");
          job = jobs.find((j) => !known.has(j.id) && (j.status === "done" || j.status === "error")) ?? null;
          if (job) break;
        }
        if (!job) problems.push(tag("l'export di prova non finisce"));
        else if (job.status !== "done") problems.push(tag(`l'export di prova è fallito: ${job.error}`));
        else if (!(job.outputs ?? []).some((f) => existsSync(f))) problems.push(tag("l'export di prova non ha scritto il file"));
      } else {
        // 9:16: the crop window is there in Disegna too.
        await page.locator("#editor-format").click();
        await page.locator(".tsel-list .tsel-option", { hasText: /^9:16/ }).first().click();
        await page.waitForTimeout(400);
        await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
        await page.keyboard.press("d");
        await page.waitForTimeout(600);
        if (await page.locator(".editor.drawing").count()) await shot(page, `08d-disegna-9x16-${suffix}`);
        else problems.push(tag("D non apre Disegna"));
        await page.keyboard.press("Escape");
        await page.locator("#editor-format").click();
        await page.locator(".tsel-list .tsel-option", { hasText: /^16:9/ }).first().click();
        await page.waitForTimeout(800);
      }
    } catch (e) {
      problems.push(tag(e.message.split("\n")[0]));
    }
    await ctx.close();
  }
  await browser.close();
  console.log(`Schermate in ${out}`);
  if (problems.length) {
    console.error(`Schermate da controllare:\n- ${problems.join("\n- ")}`);
    process.exitCode = 1;
  }
} finally {
  engine.kill();
  rmSync(home, { recursive: true, force: true });
}
