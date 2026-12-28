// Schermate di F10 (fermo come immagine e «Momenti chiave»): la finestra «Aggiungi il fermo al report», il pannello
// del momento e una pagina del report con due momenti. Gara e report di prova su una cartella dati temporanea.
//
//   node scripts/schermate_f10.mjs docs/screenshots/f10
//
// Serve l'interfaccia costruita (cd app && npm run build) e il motore installato (engine/.venv).
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? "schermate-f10");
mkdirSync(out, { recursive: true });
const home = mkdtempSync(path.join(tmpdir(), "trama-f10-"));
const port = 8890 + Math.floor(Math.random() * 100);
const base = `http://127.0.0.1:${port}`;
const engine = spawn(path.join(root, "engine/.venv/bin/python"), ["-m", "trama_match.main"], {
  env: { ...process.env, TRAMA_MATCH_HOME: home, TRAMA_MATCH_PORT: String(port), TRAMA_MATCH_STATIC_DIR: path.join(root, "app/dist") },
  stdio: "ignore",
});

async function api(method, url, body, raw) {
  const res = await fetch(base + url, { method, headers: { "content-type": raw ? "image/jpeg" : "application/json" }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + "/api/health")).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  const video = path.join(home, "partita.webm");
  ffmpeg("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=60", "-c:v", "libvpx-vp9", "-b:v", "300k", "-deadline", "realtime", "-cpu-used", "8", video);
  const project = await api("POST", "/api/projects", { home_name: "Blackburn", away_name: "Derby", match_date: "2026-12-20", home_color: "#1F4E9C", away_color: "#E8E8E8" });
  await api("PATCH", `/api/projects/${project.id}`, { analysis_team: "away" });
  const v = await api("POST", `/api/projects/${project.id}/videos`, { path: video, part: "1T" });
  await api("PATCH", `/api/projects/${project.id}/videos/${v.id}`, { kickoff_offset: 2 });
  await api("POST", `/api/projects/${project.id}/events/batch`, { upsert: [{
    id: "t1", video_id: v.id, kind: "moment", moment: "possesso", owner: "away", attack_phase: "costruzione_bassa", defense_phase: "",
    code: "", at: null, start: 10, end: 30, labels: {}, players: [], note: "", origin: "manual", status: "confirmed",
  }], delete: [] });
  const arrow = { id: "g1", type: "arrow", start: 0, duration: 3, fadeIn: 0.3, fadeOut: 0.3, color: "#ffd400", width: 6, points: [{ x: 0.3, y: 0.6 }, { x: 0.6, y: 0.4 }] };
  await api("POST", `/api/projects/${project.id}/sequences`, { name: "Costruzione dal basso", doc: { version: 1, items: [
    { id: "c1", kind: "clip", video_id: v.id, label: "Costruzione bassa", transition: "cut", transition_duration: 0, graphics: [], src_in: 12, src_out: 16, speed: 1 },
    { id: "f1", kind: "freeze", video_id: v.id, label: "Costruzione bassa", transition: "cut", transition_duration: 0, graphics: [arrow], at: 16, duration: 3 },
  ] } });
  const report = await api("POST", "/api/reports", { name: "Derby: preparazione", team: "Derby" });
  const pictures = [["Costruzione bassa", "31'", "0–0", "Il portiere apre sul centrale di destra; il mediano si abbassa tra i centrali e il terzino sale alto.", "Pressare il mediano quando si abbassa: chiude l'uscita centrale."],
    ["Pressing alto", "58'", "1–1", "Dopo la palla persa in avanti cinque giocatori restano sopra la linea della palla.", ""]];
  for (const [k, [title, minute, score, observation, implication]] of pictures.entries()) {
    const id = `m${k + 1}`;
    const still = path.join(home, `${id}.jpg`);
    const field = path.join(home, `${id}c.jpg`);
    ffmpeg("-ss", String(10 + k * 20), "-i", video, "-frames:v", "1", "-vf", "scale=1600:900", still);
    ffmpeg("-f", "lavfi", "-i", "color=c=0x2f7d43:s=1200x852", "-frames:v", "1", "-vf", "drawbox=x=40:y=40:w=1120:h=772:color=white@0.9:t=4,drawbox=x=598:y=40:w=4:h=772:color=white@0.9:t=fill", field);
    await api("PUT", `/api/reports/${report.id}/files/moment-${id}-fermo.jpg`, null, readFileSync(still));
    await api("PUT", `/api/reports/${report.id}/files/moment-${id}-campo.jpg`, null, readFileSync(field));
    await api("POST", `/api/reports/${report.id}/moments`, { id, project_id: project.id, video_id: v.id, t: 10 + k * 20, match: "Blackburn – Derby 1–2", date: "2026-12-20",
      minute, score, title, observation, implication, still: `moment-${id}-fermo.jpg`, field: `moment-${id}-campo.jpg` });
  }

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Montaggio: the playhead on the freeze, then «Aggiungi il fermo al report…».
  await page.goto(`${base}/#/p/${project.id}/editor`);
  await page.waitForSelector("#editor-to-report");
  await page.locator(".st-item.freeze").first().click();
  await page.waitForTimeout(600);
  await page.locator("#editor-to-report").click();
  await page.waitForSelector("#to-report-title");
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, "01-aggiungi-al-report.png") });
  await page.keyboard.press("Escape");
  // Report: the section of the key moments, with a moment's panel.
  await page.goto(`${base}/#/p/${project.id}/report`);
  await page.locator(".report-card-open").first().click();
  await page.locator(".report-index-item", { hasText: "Momenti chiave" }).click();
  await page.locator(".report-block-item", { hasText: "Costruzione bassa" }).click();
  // The preview pages are drawn by the engine: wait for the last one, the moments'.
  // The preview pages are drawn by the engine, and only once they are in view: the last one is the moments'.
  const last = page.locator(".report-page").last();
  await last.waitFor({ timeout: 30000 }).catch(async (e) => {
    throw e;
  });
  await last.scrollIntoViewIfNeeded();
  await last.locator("img").waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, "02-pannello-del-momento.png") });
  await last.screenshot({ path: path.join(out, "03-pagina-con-due-momenti.png") });
  if (errors.length) throw new Error(errors.join("\n"));
  await browser.close();
} finally {
  engine.kill();
  rmSync(home, { recursive: true, force: true });
}
