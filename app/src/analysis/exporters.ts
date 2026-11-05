/** Export of the tags, named from the analysed team's perspective. */
import { PART_LABELS, type Player, type Project, type TagEvent, type Video } from "../api/types";
import { formatTime } from "../lib/format";
import { FLAGS, MOMENTO_INFO, type Codebook, type Team } from "./codebook";
import { autoOutcome, matchMinute, outcomeGroup, possessionNumbers } from "./derive";
import { groupName, readEvent, valueName, zoneName } from "./perspective";

interface Described {
  ev: TagEvent;
  code: string;
  momento: string;
  owner: string;
  possession: number | undefined;
  outcome: string;
  zone: string;
  players: string;
  flags: string;
  labels: { group: string; text: string }[];
}

function describe(events: TagEvent[], team: Team, book: Codebook, project: Project, players: Player[]): Described[] {
  const playerName = new Map(players.map((p) => [p.id, `${p.number ?? ""} ${p.name}`.trim()]));
  const teamName = (t: string) => (t === "home" ? project.home_name : t === "away" ? project.away_name : "");
  const byVideo = new Map<string, TagEvent[]>();
  for (const e of events) {
    const list = byVideo.get(e.video_id);
    if (list) list.push(e);
    else byVideo.set(e.video_id, [e]);
  }
  const possession = new Map<string, number>();
  for (const list of byVideo.values()) for (const [id, n] of possessionNumbers(list)) possession.set(id, n);

  return events
    .filter((e) => e.status === "confirmed" && (e.kind !== "moment" || e.end > e.start))
    .map((ev) => {
      const r = readEvent(ev, team, book);
      const labels: { group: string; text: string }[] = [];
      let outcome = "";
      const og = outcomeGroup(ev);
      for (const [groupId, value] of Object.entries(ev.labels)) {
        const group = book.groups.get(groupId);
        if (!group) continue;
        for (const v of Array.isArray(value) ? value : [value]) {
          const text = valueName(group, v, ev, team);
          if (groupId === og) outcome = text;
          else labels.push({ group: groupName(group, ev, team), text });
        }
      }
      if (!outcome && og) {
        const auto = autoOutcome(byVideo.get(ev.video_id) ?? [], ev);
        const group = book.groups.get(og);
        if (auto && group) outcome = valueName(group, auto, ev, team);
      }
      const flags = (Array.isArray(ev.labels.flag) ? ev.labels.flag : ev.labels.flag ? [ev.labels.flag] : [])
        .map((f) => FLAGS.find((x) => x.id === f)?.name ?? f);
      return {
        ev,
        code: r.momento ? `${MOMENTO_INFO[r.momento].label} · ${r.name}` : r.name,
        momento: r.momento ? MOMENTO_INFO[r.momento].long : ev.kind === "marker" ? "Segnaposto" : "Evento",
        owner: teamName(ev.owner),
        possession: possession.get(ev.id),
        outcome,
        zone: typeof ev.labels.zona === "string" ? zoneName(ev.labels.zona, ev.owner, team) : "",
        players: ev.players.map((id) => playerName.get(id) ?? "").filter(Boolean).join(", "),
        flags: flags.join(", "),
        labels,
      };
    });
}

const csvCell = (value: string | number | undefined) => {
  const s = value === undefined ? "" : String(value);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const decimal = (n: number) => n.toFixed(2).replace(".", ",");

/** CSV for Excel in Italian (semicolons, decimal comma), all parts of the match. */
export function toCsv(project: Project, events: TagEvent[], team: Team, book: Codebook, players: Player[]): string {
  const videos = new Map(project.videos.map((v) => [v.id, v]));
  const order = new Map(project.videos.map((v, i) => [v.id, i]));
  const rows = describe(events, team, book, project, players).sort(
    (a, b) => (order.get(a.ev.video_id) ?? 0) - (order.get(b.ev.video_id) ?? 0) || a.ev.start - b.ev.start,
  );
  const header = [
    "Parte", "Minuto", "Inizio", "Fine", "Inizio (s)", "Fine (s)", "Durata (s)", "Momento", "Codice", "Protagonista",
    "Possesso", "Esito", "Zona", "Giocatori", "Segnala", "Descrittori", "Nota",
  ];
  const lines = rows.map((d) => {
    const video = videos.get(d.ev.video_id);
    return [
      video ? PART_LABELS[video.part] : "",
      video ? (matchMinute(video, d.ev.at ?? d.ev.start) ?? "") : "",
      formatTime(d.ev.start), formatTime(d.ev.end),
      decimal(d.ev.start), decimal(d.ev.end), decimal(d.ev.end - d.ev.start),
      d.momento, d.code, d.owner, d.possession, d.outcome, d.zone, d.players, d.flags,
      d.labels.map((l) => `${l.group}: ${l.text}`).join(" | "), d.ev.note,
    ].map(csvCell).join(";");
  });
  // BOM so Excel reads accents correctly.
  return "﻿" + [header.join(";"), ...lines].join("\r\n");
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function rgb16(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return [32768, 32768, 32768];
  return [1, 2, 3].map((i) => parseInt(m[i], 16) * 257) as [number, number, number];
}

/** Sportscode / Hudl XML for one video file (instances are relative to that file). */
export function toSportscodeXml(project: Project, video: Video, events: TagEvent[], team: Team, book: Codebook, players: Player[]): string {
  const list = describe(events.filter((e) => e.video_id === video.id), team, book, project, players).sort((a, b) => a.ev.start - b.ev.start);
  const colors = new Map<string, string>();
  const instances = list.map((d, i) => {
    colors.set(d.code, readEvent(d.ev, team, book).color);
    const labels = [
      ...(d.outcome ? [{ group: "Esito", text: d.outcome }] : []),
      ...d.labels,
      ...(d.zone ? [{ group: "Zona", text: d.zone }] : []),
      ...(d.possession ? [{ group: "Possesso", text: String(d.possession) }] : []),
      ...(d.owner ? [{ group: "Squadra", text: d.owner }] : []),
      ...d.players.split(", ").filter(Boolean).map((p) => ({ group: "Giocatore", text: p })),
      ...d.flags.split(", ").filter(Boolean).map((f) => ({ group: "Segnala", text: f })),
      ...(d.ev.note ? [{ group: "Nota", text: d.ev.note }] : []),
    ];
    return [
      "    <instance>",
      `      <ID>${i + 1}</ID>`,
      `      <start>${d.ev.start.toFixed(2)}</start>`,
      `      <end>${d.ev.end.toFixed(2)}</end>`,
      `      <code>${xml(d.code)}</code>`,
      ...labels.map((l) => `      <label><group>${xml(l.group)}</group><text>${xml(l.text)}</text></label>`),
      "    </instance>",
    ].join("\n");
  });
  const rows = [...colors].map(([code, hex]) => {
    const [r, g, b] = rgb16(hex);
    return `    <row><code>${xml(code)}</code><R>${r}</R><G>${g}</G><B>${b}</B></row>`;
  });
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<file>",
    "  <ALL_INSTANCES>",
    ...instances,
    "  </ALL_INSTANCES>",
    "  <ROWS>",
    ...rows,
    "  </ROWS>",
    "</file>",
    "",
  ].join("\n");
}

export function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeFileName(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, "_").slice(0, 80) || "export";
}
