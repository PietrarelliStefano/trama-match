import { EDITOR_SHORTCUTS } from "../editor/shortcuts";
import { Dialog } from "./Dialog";
import "./ShortcutsDialog.css";

/** What the keys really do: keep it in step with VideoPlayer, AnalisiPage, ReviewQueue and editor/shortcuts.ts. */
const SECTIONS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Ovunque",
    rows: [["⌘1 … ⌘4", "Prepara, Analisi, Montaggio, Report"], ["⌘N", "Nuova gara"], ["⌘K", "Cerca un comando, una gara o un minuto"], ["⌘Z · ⇧⌘Z", "Annulla · ripeti"], ["?", "Questa finestra"], ["Esc", "Chiude la finestra aperta"]],
  },
  {
    title: "Player (Prepara, Analisi)",
    rows: [
      ["Spazio", "Riproduci / pausa"],
      ["← →", "2 secondi indietro / avanti (⇧ = 10 secondi)"],
      [", .", "Un fotogramma indietro / avanti"],
      ["J K L", "5 secondi indietro · ferma · riproduci (di nuovo L: più veloce)"],
      ["↑ ↓", "Velocità più alta / più bassa"],
    ],
  },
  {
    title: "Analisi, pulsantiera",
    rows: [
      ["Lettere", "Momenti: costruzione, sviluppo, pressing, blocco…"],
      ["⇧ + lettera", "Palle inattive contro"],
      ["Cifre", "Eventi (⇧ = avversario)"],
      ["M", "Segnaposto"],
    ],
  },
  {
    title: "Analisi, tag selezionato",
    rows: [
      ["⌥ + cifra", "Descrittori del gruppo attivo (⌥9, ⌥0: segnala)"],
      ["Tab", "Gruppo di descrittori successivo"],
      ["/", "Giocatori"],
      ["[  ]", "Inizio / fine del tag alla testina"],
      ["Invio", "Riproduci il tag"],
      ["Canc", "Elimina il tag"],
      ["Esc", "Chiude il tag, o esce dalle clip in riproduzione"],
    ],
  },
  {
    title: "Analisi, modalità",
    rows: [["⇧⌘R", "Taggare ↔ Rivedere"], ["Lettere e cifre", "Taggano anche in «Rivedere»"]],
  },
  {
    title: "Analisi, Rivedere",
    rows: [
      ["↑ ↓", "Elemento precedente / successivo (il video lo segue)"],
      ["← →", "Proposta precedente / successiva"],
      ["A", "Accetta la proposta"],
      ["E", "Accetta e modifica"],
      ["X", "Scarta"],
      ["Invio · doppio clic", "Riproduci"],
    ],
  },
  EDITOR_SHORTCUTS,
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Scorciatoie da tastiera" wide onClose={onClose}>
      <div className="keys-grid">
        {SECTIONS.map((s) => (
          <section key={s.title} className="keys-section">
            <h3>{s.title}</h3>
            {s.rows.map(([keys, what]) => (
              <div key={keys} className="keys-row">
                <kbd>{keys}</kbd>
                <span>{what}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
