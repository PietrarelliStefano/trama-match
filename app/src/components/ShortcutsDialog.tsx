import { SIGLE } from "../analysis/codebook";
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
      ["Q A Z X", "I quattro momenti: FP, FNP, TP, TN (la sottofase si sceglie nella clip o in «Ultimi tag»)"],
      ["Y U I O P", "Palle inattive a favore (⇧ = contro)"],
      ["Cifre", "Eventi (⇧ = avversario)"],
      ["H · M", "Gioco fermo · segnaposto"],
      ["", "Tutti i tasti funzionano sia in «Essenziale» sia in «Completa»: cambiano solo i pulsanti in vista"],
    ],
  },
  {
    // A3: the abbreviations of the code window, of the tags and of the timeline.
    title: "Sigle",
    rows: SIGLE.map((x) => [x.sigla, x.long]),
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
              <div key={keys || what} className="keys-row">
                {keys ? <kbd>{keys}</kbd> : <span />}
                <span>{what}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
