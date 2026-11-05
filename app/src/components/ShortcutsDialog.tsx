import { Dialog } from "./Dialog";
import "./ShortcutsDialog.css";

const SECTIONS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Ovunque",
    rows: [["⌘1 … ⌘5", "Gara, Analisi, Editor, Export, Report"], ["⌘N", "Nuova gara"], ["⌘Z · ⇧⌘Z", "Annulla · ripeti"]],
  },
  {
    title: "Player",
    rows: [["Spazio", "Riproduci / pausa"], ["← →", "Un fotogramma indietro / avanti"], [", .", "Fotogramma"], ["J K L", "Indietro, ferma, avanti"]],
  },
  {
    title: "Analisi, pulsantiera",
    rows: [
      ["Lettere", "Momenti: costruzione, sviluppo, pressing, blocco…"],
      ["⇧ + lettera", "Palle inattive contro"],
      ["Cifre", "Eventi (⇧ = avversario)"],
      ["⌥ + cifra", "Descrittori"],
      ["Tab", "Gruppo di descrittori successivo"],
      ["/", "Giocatori"],
      ["[  ]", "Inizio / fine del momento"],
      ["Invio", "Riproduci"],
      ["Canc", "Elimina"],
    ],
  },
  {
    title: "Analisi, coda delle proposte",
    rows: [["← →", "Scorri"], ["A", "Accetta"], ["E", "Accetta e modifica"], ["X", "Scarta"], ["Invio", "Riproduci"]],
  },
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Scorciatoie da tastiera" wide onClose={onClose}>
      <div className="sc-grid">
        {SECTIONS.map((s) => (
          <section key={s.title} className="sc-section">
            <h3>{s.title}</h3>
            {s.rows.map(([keys, what]) => (
              <div key={keys} className="sc-row">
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
