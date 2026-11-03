import type { ReportBlock } from "../api/types";

/** The report as it will look in the PDF (same blocks). */
export function ReportPreview({ blocks }: { blocks: ReportBlock[] }) {
  return (
    <div className="paper">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "title":
            return (
              <header key={i} className="paper-title">
                {b.logo && <img className="paper-logo" src={b.logo} alt="" />}
                <div>
                  <h1>{b.text}</h1>
                  {b.subtitle && <p>{b.subtitle}</p>}
                </div>
              </header>
            );
          case "heading":
            return <h2 key={i}>{b.text}</h2>;
          case "paragraph":
            return <p key={i} className="paper-p">{b.text}</p>;
          case "note":
            return <p key={i} className="paper-note">{b.text}</p>;
          case "bullets":
            return <ul key={i}>{b.items.map((t, k) => <li key={k}>{t}</li>)}</ul>;
          case "table":
            return (
              <table key={i} className="paper-table">
                <thead><tr>{b.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>{b.rows.map((r, k) => <tr key={k}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
              </table>
            );
          case "image":
            return (
              <figure key={i} style={{ width: `${(b.width ?? 1) * 100}%` }}>
                <img src={b.src} alt={b.caption ?? ""} />
                {b.caption && <figcaption>{b.caption}</figcaption>}
              </figure>
            );
          case "images":
            return (
              <div key={i} className="paper-images">
                {b.items.map((im, k) => (
                  <figure key={k}><img src={im.src} alt={im.caption ?? ""} />{im.caption && <figcaption>{im.caption}</figcaption>}</figure>
                ))}
              </div>
            );
          case "pagebreak":
            return <hr key={i} className="paper-break" />;
          default:
            return null;
        }
      })}
    </div>
  );
}
