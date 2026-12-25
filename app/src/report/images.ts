/**
 * The pictures of the team report (keys as compose.ts reads them), drawn in the page from what the worker
 * computed. Page side only (canvas).
 */
import type { ReportDoc } from "../api/types";
import { api } from "../api/client";
import type { Computed } from "./compute";
import { shortName } from "../analysis/lineupLayout";
import { finalLineup, matchShapes } from "./formations";
import { dateIt, score, type ReportImages } from "./compose";
import { deliveryImage, gridImage, heatImage, overviewImage, pitchFonts, PRINT, recoveriesImage, shapeImage } from "./pitchDraw";
import { deliveries } from "./setPieces";
import { grid, ATTACK_GRID, BOX_GRID, BUILD_GRID, type Pt2 } from "./zones";

const logoCache = new Map<string, Promise<string | undefined>>();

/** A logo under /api/logos as a data URL (kept for the session). */
export function logoData(name: string | undefined): Promise<string | undefined> {
  if (!name) return Promise.resolve(undefined);
  let p = logoCache.get(name);
  if (!p) {
    p = fetch(api.logoUrl(name))
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(b);
      }))
      .catch(() => undefined);
    logoCache.set(name, p);
  }
  return p;
}

const turnRound = (p: Pt2): Pt2 => ({ x: 105 - p.x, y: 68 - p.y });

export async function reportImages(doc: ReportDoc, computed: Computed | null): Promise<ReportImages> {
  await pitchFonts();
  const out: ReportImages = {};
  const n = doc.next;
  const [logo, home, away] = await Promise.all([logoData(doc.logo), logoData(n?.home_logo), logoData(n?.away_logo)]);
  out.logo = logo;
  out.home_logo = home;
  out.away_logo = away;
  const colour = doc.cover?.color || doc.squad_info?.color || PRINT.red;
  const ov = doc.overview;
  if (ov?.slots?.length) out.overview = overviewImage(ov.slots, doc.squad ?? [], doc.team, ov.formation, colour);
  const z = computed?.zones;
  if (z) {
    if (z.team.buildUp.items.length) out.build = gridImage(grid(z.team.buildUp.items, BUILD_GRID), { percent: true, title: `${doc.team} | Fine del primo passaggio` });
    if (z.team.entries.items.length) out.entries = gridImage(grid(z.team.entries.items, ATTACK_GRID), { title: "Partenza degli ingressi in area" });
    const cs = z.team.crosses.items;
    if (cs.length) {
      out.cross_start = gridImage(grid(cs.map((c) => c.from), ATTACK_GRID), { title: "Cross | partenza", width: 520 });
      const ends = cs.flatMap((c) => (c.to ? [c.to] : []));
      if (ends.length) out.cross_end = gridImage(grid(ends, BOX_GRID), { title: "Cross | arrivo", palette: "green", width: 520 });
    }
    if (z.team.recoveries.items.length) out.recoveries = recoveriesImage(z.team.recoveries.items);
    const prog = z.conceded.progression.items;
    if (prog.length) {
      out.conc_prog_start = heatImage(prog.map((p) => turnRound(p.from)), { palette: "green", title: "Partenza", width: 420 });
      out.conc_prog_end = heatImage(prog.map((p) => turnRound(p.to)), { palette: "green", title: "Arrivo", width: 420 });
    }
    if (z.conceded.entries.items.length) out.conc_entries = gridImage(grid(z.conceded.entries.items, ATTACK_GRID), { title: "Partenza degli ingressi concessi", turned: true });
    const cc = z.conceded.crosses.items;
    if (cc.length) {
      out.conc_cross_start = gridImage(grid(cc.map((c) => c.from), ATTACK_GRID), { title: "Cross concessi | partenza", turned: true, width: 520 });
      const ends = cc.flatMap((c) => (c.to ? [c.to] : []));
      if (ends.length) out.conc_cross_end = gridImage(grid(ends, BOX_GRID), { title: "Cross concessi | arrivo", turned: true, palette: "green", width: 520 });
    }
  }
  // Formations per match.
  doc.matches.forEach((m, mi) => {
    const sheet = m.sheet;
    const linkedShapes = m.project_id ? computed?.shapes[m.project_id] : undefined;
    if (!sheet && !linkedShapes?.anonymous) return;
    const shapes = linkedShapes ?? matchShapes(sheet!, [], []);
    const opp = sheet ? (sheet.side === "home" ? sheet.away : sheet.home) : m.opponent;
    const team = (sheet ? (sheet.side === "home" ? sheet.home : sheet.away) : doc.team).toUpperCase();
    const vs = `${m.matchday ?? ""} vs ${shortName(opp)}`.trim();
    if (sheet && shapes?.stretches[0]?.lineup.length) {
      // «Ultime formazioni»: every match's starting eleven, small, on one page.
      out[`mini:${mi}`] = shapeImage(shapes.stretches[0].lineup, [], {
        phase: "lineup", colour, topLeft: `vs ${shortName(opp)}`, topRight: `${score(m)} ${m.result}`.trim(), bottomLeft: dateIt(m.date).slice(0, 5),
        bottomRight: sheet.formation ? `1-${sheet.formation}` : "", width: 520, squash: 0.72,
      });
    }
    if (shapes?.analysed) {
      shapes.stretches.forEach((st, si) => {
        if (st.fp) out[`fp:${mi}:${si}`] = shapeImage(st.fp.players, st.fp.opponents, { phase: "fp", colour, topLeft: vs, topRight: st.fp.oppFormation ? `FNP ${st.fp.oppFormation}` : "", bottomLeft: team, bottomRight: `FP ${st.fp.formation}`, width: 520 });
        if (st.fnp) out[`fnp:${mi}:${si}`] = shapeImage(st.fnp.players, st.fnp.opponents, { phase: "fnp", colour, topLeft: vs, topRight: st.fnp.oppFormation ? `FP ${st.fnp.oppFormation}` : "", bottomLeft: team, bottomRight: `FNP ${st.fnp.formation}`, width: 520 });
      });
    } else if (shapes?.stretches[0]) {
      out[`lineup:${mi}`] = shapeImage(shapes.stretches[0].lineup, [], { phase: "lineup", colour, topLeft: vs, topRight: "Inizio", bottomLeft: team, bottomRight: sheet?.formation ? `1-${sheet.formation}` : "", width: 520 });
      if (sheet?.subs.some((s) => s.side === sheet.side)) {
        out[`lineup_end:${mi}`] = shapeImage(finalLineup(sheet), [], { phase: "lineup", colour, topLeft: vs, topRight: "Fine gara", bottomLeft: team, bottomRight: "dopo i cambi", width: 520 });
      }
    }
  });
  const plays = computed?.setPlays.plays ?? [];
  if (plays.length) {
    const d = deliveries(plays, true);
    if (d.left.total) out.corner_left = deliveryImage(d.left, "left", `Da sinistra | ${d.left.total} corner (${d.left.corto ?? 0} corti)`);
    if (d.right.total) out.corner_right = deliveryImage(d.right, "right", `Da destra | ${d.right.total} corner (${d.right.corto ?? 0} corti)`);
  }
  return out;
}
