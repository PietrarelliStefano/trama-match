import { createContext, useContext } from "react";
import type { ReportBlock } from "../api/types";

/** Where a picture of the report's folder (a key moment, `report_file`) is served; none = not shown. */
const FileUrl = createContext<((name: string) => string) | null>(null);

type Header = Extract<ReportBlock, { type: "header" }>;
type Cover = Extract<ReportBlock, { type: "cover" }>;

/** Splits the blocks into pages as the PDF does (cover alone, then a page per «pagebreak»). */
export function pages(blocks: ReportBlock[]): { header: Header | null; cover: Cover | null; pages: ReportBlock[][] } {
  const header = (blocks.find((b) => b.type === "header") as Header | undefined) ?? null;
  const cover = (blocks.find((b) => b.type === "cover") as Cover | undefined) ?? null;
  const out: ReportBlock[][] = [[]];
  for (const b of blocks) {
    if (b.type === "header" || b.type === "cover") continue;
    if (b.type === "pagebreak") {
      if (out[out.length - 1].length) out.push([]);
      continue;
    }
    out[out.length - 1].push(b);
  }
  return { header, cover, pages: out.filter((p) => p.length) };
}

function Picture({ b }: { b: Extract<ReportBlock, { type: "image" }> }) {
  const url = useContext(FileUrl);
  const src = b.report_file ? url?.(b.report_file) : b.src;
  return src ? <img src={src} alt={b.caption ?? ""} style={limit(b.max_height)} /> : null;
}

function Block({ b }: { b: ReportBlock }) {
  switch (b.type) {
    case "title":
      return (
        <header className="paper-title">
          {b.logo && <img className="paper-logo" src={b.logo} alt="" />}
          <div><h1>{b.text}</h1>{b.subtitle && <p>{b.subtitle}</p>}</div>
        </header>
      );
    case "section":
      return <h2 className="paper-section">{b.text}</h2>;
    case "band":
      return <div className="paper-band" style={{ background: b.color, width: `${(b.width ?? 0.62) * 100}%` }}>{b.text}</div>;
    case "subheading":
      return <h3 className="paper-sub">{b.text}</h3>;
    case "clipbar":
      return (
        <div className="paper-clipbar">
          <div><b>{b.title}</b>{b.text && <span>{b.text}</span>}</div>
          {b.meta && <em>{b.meta}</em>}
          <strong className="num">{b.number}</strong>
        </div>
      );
    case "heading":
      return <h2>{b.text}</h2>;
    case "paragraph":
      return <p className="paper-p">{b.text}</p>;
    case "comment":
      return <p className="paper-p paper-comment">{b.text}</p>;
    case "note":
      return <p className="paper-note">{b.text}</p>;
    case "fields":
      return (
        <div className="paper-fields">
          {b.items.map((f, k) => <p key={k}><u>{f.label}</u>: {f.text}</p>)}
        </div>
      );
    case "bullets":
      return <ul>{b.items.map((t, k) => <li key={k}>{t}</li>)}</ul>;
    case "table":
      return (
        <table className={`paper-table paper-${b.style ?? "plain"}${b.numbered ? " numbered" : ""}`} style={b.size ? { fontSize: `${b.size * 1.25}px` } : undefined}>
          {b.widths && <colgroup>{b.widths.map((w, k) => <col key={k} style={{ width: `${w * 100}%` }} />)}</colgroup>}
          {b.columns.length > 0 && <thead><tr>{b.columns.map((c, k) => <th key={k}>{c}</th>)}</tr></thead>}
          <tbody>
            {b.rows.map((r, k) => (
              <tr key={k}>
                {r.map((c, j) => (
                  <td key={j} style={{ textAlign: b.align?.[j] ?? undefined, background: b.shade?.[k]?.[j] ?? undefined, fontWeight: b.bold?.includes(j) ? 600 : undefined }}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "image":
      return (
        <figure style={{ width: `${(b.width ?? 1) * 100}%`, marginInline: "auto" }}>
          <Picture b={b} />
          {b.caption && <figcaption>{b.caption}</figcaption>}
        </figure>
      );
    case "images":
      return (
        <div className="paper-images" style={{ width: `${(b.width ?? 1) * 100}%`, marginInline: "auto" }}>
          {b.items.map((im, k) => <figure key={k}><img src={im.src} alt={im.caption ?? ""} style={limit(b.max_height)} />{im.caption && <figcaption>{im.caption}</figcaption>}</figure>)}
        </div>
      );
    case "columns":
      return (
        <div className={`paper-columns${b.border ? " bordered" : ""}`} style={{ gridTemplateColumns: (b.widths ?? b.items.map(() => 1)).map((w) => `minmax(0, ${w}fr)`).join(" "), alignItems: b.valign === "middle" ? "center" : "start" }}>
          {b.items.map((col, k) => (
            <div key={k} style={{ background: b.backgrounds?.[k] ?? undefined }}>{col.map((x, j) => <Block key={j} b={x} />)}</div>
          ))}
        </div>
      );
    case "box":
      return <div className="paper-box">{b.items.map((x, j) => <Block key={j} b={x} />)}</div>;
    case "spacer":
      return <div style={{ height: `${b.height}mm` }} />;
    // R1 «Risultati e numeri»: plain in this fallback (the real pages come from the engine).
    case "form":
      return <p className="paper-p">{b.items.map((f) => `${f.result} ${f.score} ${f.opponent}`).join(" · ")}</p>;
    case "kpis":
      return <p className="paper-p"><b>{b.items.map((k) => `${k.value} ${k.label}`).join(" · ")}</b></p>;
    case "compare":
      return <div className="paper-fields">{b.rows.map((r) => <p key={r.label}>{r.label}: {r.team} – {r.opponents}</p>)}</div>;
    case "bars":
      return <div className="paper-fields">{b.series.map((s) => <p key={s.label}>{s.label}: {s.values.join(" · ")}</p>)}</div>;
    default:
      return null;
  }
}

/** As the PDF: a picture never taller than its limit (mm of an A4 page 820 px wide), kept in proportion. */
const limit = (mm?: number) => (mm ? { maxHeight: `${Math.round(mm * (820 / 210))}px`, objectFit: "contain" as const } : undefined);

/** White or dark ink, whichever reads on the colour (as report_pdf._dark). */
function inkOn(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "var(--paper-ink)";
  const n = parseInt(m[1], 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return lum < 0.55 ? "var(--paper-bg)" : "var(--paper-ink)";
}

function PageHeader({ h }: { h: Header }) {
  // Two solid bands in the teams' colours, as in the PDF; one when there is no next match.
  const home = h.home_color || "#f2d9a6";
  const away = h.away ? h.away_color || "#a9d3b8" : home;
  return (
    <div className="paper-header" style={{ background: `linear-gradient(100deg, ${home} 0 50%, ${away} 50% 100%)` }}>
      <div className="paper-header-team" style={{ color: inkOn(home) }}>{h.home_logo && <img src={h.home_logo} alt="" />}<b>{h.home}</b></div>
      <div className="paper-header-mid">{h.lines.map((l, k) => <span key={k}>{l}</span>)}</div>
      <div className="paper-header-team right" style={{ color: inkOn(away) }}><b>{h.away}</b>{h.away_logo && <img src={h.away_logo} alt="" />}</div>
    </div>
  );
}

function CoverPage({ c }: { c: Cover }) {
  return (
    <section className="paper-page paper-cover" style={{ ["--team" as string]: c.color }}>
      <div className="paper-cover-top">
        {c.competition ? <span className="paper-cover-comp">{c.competition}</span> : <span />}
        <div><b className="paper-cover-title">{c.title}</b><span>{c.matchday}</span></div>
        <span className="paper-cover-season">{c.season}</span>
      </div>
      {c.logo && <img className="paper-cover-logo" src={c.logo} alt="" />}
      <div className="paper-cover-team">{c.team}</div>
      {c.coach && <p className="paper-cover-coach">Allenatore: {c.coach}</p>}
      {c.when && <p className="paper-cover-when">{c.when}</p>}
      {c.stadium && <p className="paper-cover-stadium">{c.stadium}</p>}
      <div className="paper-cover-tabs">{c.sections.map((s) => <span key={s.label} style={{ background: c.color }}>{s.label}</span>)}</div>
    </section>
  );
}

/** The report as it will look in the PDF (same blocks), page by page. */
export function ReportPreview({ blocks, fileUrl }: { blocks: ReportBlock[]; fileUrl?: (name: string) => string }) {
  const p = pages(blocks);
  return (
    <FileUrl.Provider value={fileUrl ?? null}>
    <div className="paper">
      {p.cover && <CoverPage c={p.cover} />}
      {p.pages.map((page, i) => (
        <section key={i} className="paper-page">
          {p.header && <PageHeader h={p.header} />}
          <div className="paper-body">{page.map((b, k) => <Block key={k} b={b} />)}</div>
        </section>
      ))}
    </div>
    </FileUrl.Provider>
  );
}
