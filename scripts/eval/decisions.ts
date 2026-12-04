/**
 * The analyst's decisions on the AI proposals, read from one or more match files (the `.zip` of «Esporta la gara…»):
 * per proposal type, how many were right, moved, changed, rejected or never proposed, the precision and coverage,
 * how far start and end were moved, what the wrong ones became, and how much of each match has been reviewed.
 *
 *   cd app && npx vite-node ../scripts/eval/decisions.ts -- <Gara ….zip> [altro.zip …] [--json uscita.json]
 *        [--pulsantiera ../Dati/pulsantiera.json] [--squadra casa|ospite]
 *
 * Uses the app's own code (quality.ts, perspective.ts, codebook.ts): the names are the ones of «Rivedere».
 * Prints only counts and times, never notes, players or free labels (decisions_dump.py does not even read them).
 * It measures and changes nothing: the rules are changed afterwards, only if the figures hold.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PART_LABELS, type CodebookSettings, type TagEvent, type TeamSide, type Video } from "../../app/src/api/types";
import { buildCodebook } from "../../app/src/analysis/codebook";
import {
  changedTo, coverage, precision, quality, reviewedMinutes, timeShifts,
  type ChangedTo, type QualityRow, type Reviewed, type TimeShift,
} from "../../app/src/ai/quality";

interface Dump {
  match: { name: string; home_name: string; away_name: string; analysis_team: "" | TeamSide; exported_at: string };
  videos: Pick<Video, "id" | "part" | "position" | "duration">[];
  events: TagEvent[];
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2).filter((a) => a !== "--");
const option = (name: string) => {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const jsonOut = option("--json");
const codebookFile = option("--pulsantiera");
const teamArg = option("--squadra");
const zips = args;
if (!zips.length || zips.some((z) => z.startsWith("--")) || (teamArg && !["casa", "ospite"].includes(teamArg))) {
  console.error("Uso: npx vite-node ../scripts/eval/decisions.ts -- <Gara ….zip> [altro.zip …] [--json uscita.json] [--pulsantiera pulsantiera.json] [--squadra casa|ospite]");
  process.exit(1);
}

const python = existsSync(resolve(root, "engine/.venv/bin/python")) ? resolve(root, "engine/.venv/bin/python") : "python3";
const book = buildCodebook(codebookFile ? (JSON.parse(readFileSync(codebookFile, "utf-8")) as CodebookSettings) : {});

const read = (zip: string): Dump => {
  try {
    const out = execFileSync(python, [resolve(root, "scripts/eval/decisions_dump.py"), zip], { maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(out.toString("utf-8")) as Dump;
  } catch (e) {
    const err = e as { stderr?: Buffer; message: string };
    console.error(`${zip}: ${err.stderr?.toString().trim() || err.message}`);
    process.exit(2);
  }
};

const pct = (x: number | null) => (x == null ? "  –  " : `${Math.round(x * 100)}%`.padStart(5));
const sec = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : " "}${Math.abs(x).toFixed(1).replace(".", ",")} s`;
const KEYS = ["giusta", "tempi", "corretta", "scartata", "attesa", "mancata"] as const;

const rows = new Map<string, QualityRow>();
const changes = new Map<string, ChangedTo>();
const shifts: (TimeShift & { match: string })[] = [];
const reviewed: (Reviewed & { label: string })[] = [];
const perMatch: { name: string; team: TeamSide; proposals: number }[] = [];

for (const zip of zips) {
  const dump = read(zip);
  const fromFile = dump.match.analysis_team;
  const team: TeamSide = teamArg ? (teamArg === "casa" ? "home" : "away") : fromFile || "home";
  if (!teamArg && !fromFile) console.warn(`${dump.match.name}: squadra analizzata non scelta nella gara, uso la squadra di casa (--squadra per cambiarla).`);
  const ai = dump.events.filter((e) => e.origin === "ai");
  perMatch.push({ name: dump.match.name, team, proposals: ai.length });
  for (const r of quality(dump.events, team, book).rows) {
    const sum = rows.get(r.name) ?? { ...r, giusta: 0, tempi: 0, corretta: 0, scartata: 0, attesa: 0, mancata: 0 };
    for (const k of KEYS) sum[k] += r[k];
    rows.set(r.name, sum);
  }
  for (const c of changedTo(dump.events, team, book)) {
    const key = `${c.from}\u0000${c.to}`;
    const sum = changes.get(key) ?? { ...c, n: 0 };
    sum.n += c.n;
    changes.set(key, sum);
  }
  for (const s of timeShifts(dump.events, team, book)) shifts.push({ ...s, match: dump.match.name });
  const videos = new Map(dump.videos.map((v) => [v.id, v]));
  for (const r of reviewedMinutes(dump.events)) {
    const v = videos.get(r.video_id);
    reviewed.push({ ...r, label: `${dump.match.name} · ${v ? PART_LABELS[v.part] ?? v.part : "video tolto"}` });
  }
}

const list = [...rows.values()].sort((a, b) => KEYS.reduce((s, k) => s + b[k], 0) - KEYS.reduce((s, k) => s + a[k], 0));
const total: QualityRow = { name: "Totale", color: "", giusta: 0, tempi: 0, corretta: 0, scartata: 0, attesa: 0, mancata: 0 };
for (const r of list) for (const k of KEYS) total[k] += r[k];

for (const m of perMatch) console.log(`${m.name}: ${m.proposals} proposte AI, squadra analizzata ${m.team === "home" ? "casa" : "ospite"}`);
console.log("\nRevisione per video (servono 15–20 minuti rivisti perché i numeri dicano qualcosa)");
for (const r of reviewed) console.log(`  ${r.label.padEnd(40)} ${String(r.decided).padStart(4)} decise  ${String(r.waiting).padStart(4)} in attesa  ${r.minutes.toFixed(0).padStart(4)} min rivisti`);

console.log("\nPer tipo            giuste tempi cambiate scartate attesa non-prop. precisione copertura");
for (const r of [...list, total]) {
  console.log(
    `  ${r.name.slice(0, 18).padEnd(18)}${String(r.giusta).padStart(6)}${String(r.tempi).padStart(6)}${String(r.corretta).padStart(9)}` +
      `${String(r.scartata).padStart(9)}${String(r.attesa).padStart(7)}${String(r.mancata).padStart(10)}       ${pct(precision(r))}     ${pct(coverage(r))}`,
  );
}

// Several matches: the median of each match, weighted by how many proposals it has, is enough to see the direction.
const shiftByType = new Map<string, { n: number; start: number; end: number }>();
for (const s of shifts) {
  const t = shiftByType.get(s.name) ?? { n: 0, start: 0, end: 0 };
  t.start = (t.start * t.n + s.start * s.n) / (t.n + s.n);
  t.end = (t.end * t.n + s.end * s.n) / (t.n + s.n);
  t.n += s.n;
  shiftByType.set(s.name, t);
}
if (shiftByType.size) {
  console.log("\nSpostamenti (mediana, analista − AI: + = l'AI parte o finisce troppo presto)");
  for (const [name, s] of [...shiftByType].sort((a, b) => b[1].n - a[1].n)) {
    console.log(`  ${name.slice(0, 22).padEnd(22)} inizio ${sec(s.start).padStart(8)}   fine ${sec(s.end).padStart(8)}   (${s.n})`);
  }
}
const changeList = [...changes.values()].sort((a, b) => b.n - a.n);
if (changeList.length) {
  console.log("\nCambiate in");
  for (const c of changeList) console.log(`  ${c.from} → ${c.to}: ${c.n}`);
}

if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify({
    matches: perMatch, reviewed, rows: list.map((r) => ({ ...r, precision: precision(r), coverage: coverage(r) })),
    total: { ...total, precision: precision(total), coverage: coverage(total) },
    shifts: Object.fromEntries(shiftByType), changed: changeList,
  }, null, 1));
  console.log(`\nScritto ${jsonOut}`);
}
process.exit(0);
