import { describe, expect, it } from "vitest";
import type { Player, Project, TagEvent } from "../api/types";
import { buildCodebook, type EventCode, type MomentCode } from "./codebook";
import { toCsv, toSportscodeXml } from "./exporters";
import { applyOps, pressEvent, pressMoment, toggleLabel } from "./tagging";

// These tests follow the continuous chain: every moment closes the previous one.
const continuous = Object.fromEntries(buildCodebook().moments.map((m) => [m.id, { oneTouch: false }]));
const book = buildCodebook({ codes: continuous });
const project = {
  id: "p", home_name: "Atalanta", away_name: "Bologna",
  videos: [{ id: "v1", part: "1T", kickoff_offset: 10, fps: 25 }],
} as unknown as Project;
const players: Player[] = [{ id: "p10", team: "home", number: 10, name: "Rossi", role: "A", starter: true, position: 0 }];

function tag(): TagEvent[] {
  let events: TagEvent[] = [];
  const press = (t: number, id: string, shift = false) => {
    const c = book.byId.get(id)!;
    const ctx = { videoId: "v1", events, t, duration: 2700, team: "home" as const };
    const res = c.kind === "moment" ? pressMoment(ctx, c as MomentCode, shift) : pressEvent(ctx, c as EventCode, shift);
    events = applyOps(events, res.ops);
    return res.select!;
  };
  press(70, "costruzione_bassa");
  const shot = press(75, "tiro");
  press(80, "riaggressione");
  press(84, "gioco_fermo");
  press(85, "gioco_fermo");
  events = events.map((e) => (e.id === shot ? { ...toggleLabel(e, "tiro_esito", "fuori", true), players: ["p10"], note: 'tiro "debole"; da rivedere' } : e));
  return events;
}

describe("exports", () => {
  it("writes an Italian CSV from the analysed team's side", () => {
    const csv = toCsv(project, tag(), "home", book, players);
    const lines = csv.replace("﻿", "").split("\r\n");
    expect(lines[0]).toBe("Parte;Minuto;Inizio;Fine;Inizio (s);Fine (s);Durata (s);Momento;Codice;Protagonista;Possesso;Esito;Zona;Giocatori;Segnala;Descrittori;Nota");
    // Sorted by start: the shot clip (with lead) comes before the build-up.
    expect(lines[1]).toContain(";Evento;Tiro;Atalanta;");
    expect(lines[2]).toBe("1° tempo;2';01:10;01:20;70,00;80,00;10,00;Fase di possesso;FP · Costruzione bassa;Atalanta;1;Tiro;;;;;");
    const shot = lines.find((l) => l.includes(";Tiro;"))!;
    expect(shot).toContain("10 Rossi");
    expect(shot).toContain("Esito: Fuori");
    expect(shot).toContain('"tiro ""debole""; da rivedere"');
    const fromAway = toCsv(project, tag(), "away", book, players);
    expect(fromAway).toContain("FNP · Loro costruzione bassa");
    expect(fromAway).toContain(";Tiro subito;");
  });

  it("writes Sportscode XML with labels and row colours", () => {
    const xml = toSportscodeXml(project, project.videos[0], tag(), "home", book, players);
    expect(xml).toContain("<code>FP · Costruzione bassa</code>");
    expect(xml).toContain("<label><group>Esito</group><text>Tiro</text></label>");
    expect(xml).toContain("<code>TN · Riaggressione</code>");
    expect(xml).toContain("<label><group>Giocatore</group><text>10 Rossi</text></label>");
    expect(xml).toContain("&quot;debole&quot;");
    expect(xml).toMatch(/<row><code>Tiro<\/code><R>\d+<\/R><G>\d+<\/G><B>\d+<\/B><\/row>/);
    expect((xml.match(/<instance>/g) ?? []).length).toBe(4);
  });
});
