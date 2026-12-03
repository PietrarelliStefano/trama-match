// Schermate delle pagine principali per i blocchi estetici (docs/PIANO_ESTETICA.md): prima e dopo, a 1280 e 390 px.
//
//   node scripts/schermate.mjs <cartella di uscita>
//
// Serve l'interfaccia costruita (cd app && npm run build) e il motore installato (engine/.venv). Lo script avvia il
// motore su una cartella dati temporanea, crea una gara di prova (video WebM sintetico, rose, tag, proposte, un montaggio
// e un report; più una gara esportata e importata col video da ricollegare) e fotografa Gare, Gara, Analisi (Taggare e Rivedere), Editor ed Export, Report. Non tocca i dati veri.
// Trama Match ha solo il tema scuro: le schermate sono tutte in quello.
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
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
  await api("POST", "/api/reports", { name: "Frosinone: ultime partite" });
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
  const pages = [
    ["01-gare", "#/"],
    ["02-gara", `#/p/${project.id}/gara`],
    ["02c-gara-senza-calcio", `#/p/${bare.id}/gara`],
    ["02d-gara-importata", `#/p/${imported.id}/gara`],
    ["03-analisi", `#/p/${project.id}/analisi`],
    ["05-editor", `#/p/${project.id}/editor`],
    ["06-export", `#/p/${project.id}/export`],
    ["07-report", `#/p/${project.id}/report`],
  ];
  // F7: the night queue with one pre-analysis running, three waiting and a summary. Without AI models here the
  // engine would only pause it: the answer of /api/queue is given by the script.
  const fakeQueue = () => {
    const ago = (h, m) => new Date(Date.now() - (h * 60 + m) * 60000).toISOString();
    const row = (id, n, name, part, file, status, progress = 0) => ({
      id, position: n, project_id: project.id, project_name: name, video_id: `v${n}`, video_name: file, part,
      duration: 2900, added_at: ago(1, 0), status, progress, elapsed_s: status === "running" ? 1260 : null,
    });
    const done = (name, part, status, reason, minutes) => ({
      project_id: project.id, video_id: name, project_name: name, video_name: "partita.mp4", part, status, reason,
      duration_s: minutes * 60, finished_at: ago(8, 0),
    });
    return {
      items: [
        row("a", 1, "Frosinone – Sassuolo", "1° tempo", "frosinone-sassuolo-1t.mp4", "running", 0.42),
        row("b", 2, "Frosinone – Sassuolo", "2° tempo", "frosinone-sassuolo-2t.mp4", "waiting"),
        row("c", 3, "Lecce – Pisa", "Partita intera", "lecce-pisa.mkv", "waiting"),
        row("d", 4, "Roma – Lazio", "1° tempo", "roma-lazio-1t.mp4", "waiting"),
      ],
      paused: false, pause_reason: "", awake: true,
      others: [{ kind: "export", label: "Export", project_id: project.id, project_name: "Frosinone – Sassuolo" }],
      summary: {
        started_at: ago(12, 0), finished_at: ago(7, 48), seen: true,
        items: [done("Udinese – Genoa", "1° tempo", "done", "", 41), done("Udinese – Genoa", "2° tempo", "done", "", 43),
          done("Como – Verona", "Partita intera", "skipped", "Video non trovato: /Volumes/Partite/como-verona.mp4", 0),
          done("Torino – Cagliari", "1° tempo", "failed", "Disco pieno: libera spazio e riavvia la coda.", 12)],
      },
    };
  };
  // Gare also at 1440 px, the width where a capped page left empty bands at the sides (EM6).
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(`${base}/#/`);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(out, "01-gare-1440.png") });
    await ctx.close();
  }
  for (const [width, height, suffix] of [[1280, 800, "1280"], [390, 844, "390"]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    for (const [name, hash] of pages) {
      await page.goto(`${base}/${hash}`);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(out, `${name}-${suffix}.png`), fullPage: false });
      if (name === "01-gare") {
        await page.getByRole("button", { name: "Cerca un comando o una gara" }).click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(out, `01b-paletta-${suffix}.png`) });
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Nuova gara" }).first().click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(out, `01c-nuova-gara-${suffix}.png`) });
        await page.keyboard.press("Escape");
        // F7: the night queue window.
        await page.route("**/api/queue", (route) => route.fulfill({ json: fakeQueue() }));
        await page.getByRole("button", { name: /^Coda/ }).first().click();
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(out, `01g-coda-${suffix}.png`) });
        await page.keyboard.press("Escape");
        await page.unroute("**/api/queue");
        // F8: the card's buttons, «Esporta la gara», «Importa una gara».
        await page.locator(".match-card").first().hover();
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(out, `01d-gare-scheda-${suffix}.png`) });
        await page.locator(".match-card").first().getByRole("button", { name: /^Esporta / }).click();
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(out, `01e-esporta-gara-${suffix}.png`) });
        await page.keyboard.press("Escape");
        const importButton = page.getByRole("button", { name: "Importa una gara…" }).first();
        if (await importButton.isVisible()) await importButton.click();
        else await page.evaluate(() => window.tramaMatch?.command("projects:import"));   // phone width: from the palette
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(out, `01f-importa-gara-${suffix}.png`) });
        await page.keyboard.press("Escape");
      }
      if (name === "02-gara") {
        const calendar = page.getByRole("button", { name: /Scegli dal calendario/ }).first();
        if (await calendar.count()) {
          await calendar.click();
          await page.waitForTimeout(400);
          await page.screenshot({ path: path.join(out, `02b-calendario-${suffix}.png`) });
          await page.keyboard.press("Escape");
        }
      }
      if (name === "05-editor") {
        const help = page.getByRole("button", { name: "Come si usa il montaggio" }).first();
        if (await help.count()) {
          await help.click();
          await page.waitForTimeout(400);
          await page.screenshot({ path: path.join(out, `05b-editor-aiuto-${suffix}.png`) });
          await page.keyboard.press("Escape");
        }
      }
      if (name === "03-analisi") {
        const review = page.getByText(/^Rivedere/).first();
        if (await review.count()) {
          await review.click();
          await page.waitForTimeout(600);
          await page.screenshot({ path: path.join(out, `04-analisi-rivedere-${suffix}.png`), fullPage: false });
        }
      }
    }
    await ctx.close();
  }
  await browser.close();
  console.log(`Schermate in ${out}`);
} finally {
  engine.kill();
  rmSync(home, { recursive: true, force: true });
}
