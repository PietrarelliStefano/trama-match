import { Check } from "lucide-react";
import { Icon } from "../components/Icon";
import { useMemo, useState } from "react";
import type { Player, TeamSide } from "../api/types";
import { Dialog } from "../components/Dialog";

interface Props {
  players: Player[];
  /** Team listed first (e.g. the shooter's team for a shot). */
  firstTeam: TeamSide | "";
  teamNames: Record<TeamSide, string>;
  selected: string[];
  onToggle: (id: string) => void;
  onClose: () => void;
}

export function PlayerPicker({ players, firstTeam, teamNames, selected, onToggle, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return players
      .filter((p) => !q || p.name.toLowerCase().includes(q) || String(p.number ?? "") === q)
      .sort((a, b) =>
        (a.team === firstTeam ? 0 : 1) - (b.team === firstTeam ? 0 : 1) ||
        (a.team < b.team ? -1 : a.team > b.team ? 1 : 0) ||
        Number(b.starter) - Number(a.starter) ||
        (a.number ?? 999) - (b.number ?? 999),
      );
  }, [players, query, firstTeam]);

  return (
    <Dialog title="Giocatori coinvolti" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Fatto</button>}>
      {players.length === 0 ? (
        <p className="muted">Nessun giocatore in rosa. Aggiungi le rose nella pagina Gara.</p>
      ) : (
        <>
          <input
            id="pp-search"
            className="input"
            placeholder="Numero o nome, poi Invio"
            value={query}
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setCursor((c) => Math.min(c + 1, list.length - 1));
              if (e.key === "ArrowUp") setCursor((c) => Math.max(c - 1, 0));
              if (e.key === "Enter" && list[cursor]) {
                e.preventDefault();
                onToggle(list[cursor].id);
                setQuery("");
              }
            }}
          />
          <ul className="pp-list">
            {list.map((p, i) => (
              <li key={p.id}>
                <button className={`pp-row${i === cursor ? " cursor" : ""}${selected.includes(p.id) ? " on" : ""}`} onClick={() => onToggle(p.id)}>
                  <span className="pp-num mono">{p.number ?? "–"}</span>
                  <span className="pp-name">{p.name}</span>
                  <span className="muted pp-team">{teamNames[p.team]}{p.starter ? "" : " · panchina"}</span>
                  {selected.includes(p.id) && <span aria-hidden><Icon icon={Check} size={14} /></span>}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Dialog>
  );
}
