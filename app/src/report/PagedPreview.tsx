import { Pencil } from "lucide-react";
import { Icon } from "../components/Icon";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { ReportMark, ReportPreviewInfo } from "../api/types";
import { blocks as buildBlocks, type ComposeInput } from "./compose";
import { pick, sectionStarts, type Target } from "./pageMap";
import { ReportPreview } from "./ReportPreview";
import type { EditorSection } from "./sections";

/** After the last change the PDF is built again; a newer change cancels the wait and the request. */
export const REFRESH_MS = 1000;

/** Title and footer of the PDF: the same for the preview and the export, so the pages are the same. */
export const pdfTexts = (team: string) => ({ title: `Team Report ${team}`, footer: `Trama Match · Team Report ${team}` });

interface Props {
  reportId: string;
  /** What the report is made from; the blocks are composed here, after the wait, never while typing. */
  input: ComposeInput;
  /** The part open in the form, and a number that changes when the preview has to go there. */
  section: EditorSection;
  follow: number;
  /** A click on a page: the part of the report, and the field when the click was on a comment or a table. */
  onPick: (target: Target) => void;
}

/**
 * The report in real A4 pages: the PDF itself, built by the engine after every change and shown page by page
 * as pictures, so page breaks, fonts and empty space are those of the exported file. Falls back to the
 * continuous preview when the engine cannot draw pages.
 */
export const PagedPreview = memo(function PagedPreview({ reportId, input, section, follow, onPick }: Props) {
  const [info, setInfo] = useState<ReportPreviewInfo | null>(null);
  const [pending, setPending] = useState(true);
  const [loading, setLoading] = useState(0);
  const [error, setError] = useState("");
  const [fallback, setFallback] = useState(false);
  const [current, setCurrent] = useState(1);
  const [width, setWidth] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const hasInfo = useRef(false);
  // A7: the place in view (page and height on it), kept when the column changes width (the panel beside it opens,
  // closes, is dragged): the same scroll offset on taller pages would show another place.
  const anchor = useRef<{ page: number; frac: number } | null>(null);

  useEffect(() => {
    if (fallback) return;
    const control = new AbortController();
    setPending(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api.reportPreview(reportId, { blocks: buildBlocks(input, { placeholders: true }), ...pdfTexts(input.doc.team) }, control.signal);
        if (control.signal.aborted) return;
        hasInfo.current = true;
        setInfo(res);
        setError("");
        setPending(false);
      } catch (e) {
        if (control.signal.aborted) return;
        // An engine without the page pictures (or an older one): the continuous preview.
        if (e instanceof ApiError && [501, 404, 405].includes(e.status)) setFallback(true);
        else setError(e instanceof ApiError ? e.message : "Il motore di Trama Match non risponde: anteprima non aggiornata.");
        setPending(false);
      }
    }, hasInfo.current ? REFRESH_MS : 0);
    return () => {
      clearTimeout(timer);
      control.abort();
    };
  }, [reportId, input, fallback]);

  // Pictures as wide as the column needs on this screen, in steps (dragging the divider does not reload at every pixel).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setWidth(Math.min(1800, Math.max(600, Math.ceil((Math.min(el.clientWidth, 900) * (window.devicePixelRatio || 1)) / 300) * 300)));
    measure();
    let lastWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== lastWidth && anchor.current) {
        const page = el.querySelector<HTMLElement>(`[data-page="${anchor.current.page}"]`);
        if (page) el.scrollTop = page.offsetTop + anchor.current.frac * page.offsetHeight;
      }
      lastWidth = el.clientWidth;
      measure();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);

  const marks = info?.marks ?? EMPTY;
  const starts = useMemo(() => sectionStarts(marks), [marks]);

  // The form moved to another part: the preview shows where it starts.
  const wanted = useRef<EditorSection | null>(null);
  const goTo = useCallback((s: EditorSection) => {
    const el = scroller.current;
    const at = starts[s];
    if (!el || !at) return false;
    const page = el.querySelector<HTMLElement>(`[data-page="${at.page}"]`);
    if (!page) return false;
    el.scrollTo({ top: Math.max(0, page.offsetTop + (at.y > 0.2 ? at.y * page.offsetHeight - 16 : -8)) });
    return true;
  }, [starts]);
  useEffect(() => {
    if (follow) wanted.current = section;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow]);
  useEffect(() => {
    if (wanted.current && goTo(wanted.current)) wanted.current = null;
  }, [follow, goTo]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const line = el.scrollTop + el.clientHeight * 0.4;
    let page = 1;
    for (const p of el.querySelectorAll<HTMLElement>("[data-page]")) if (p.offsetTop <= line) page = Number(p.dataset.page);
    setCurrent(page);
    const top = el.querySelector<HTMLElement>(`[data-page="${page}"]`);
    if (top && top.offsetHeight) anchor.current = { page, frac: (el.scrollTop - top.offsetTop) / top.offsetHeight };
  }, []);

  const busy = useCallback((on: boolean) => setLoading((n) => Math.max(0, n + (on ? 1 : -1))), []);
  const choose = useCallback((page: number, x: number, y: number) => {
    const target = pick(marks, page, x, y);
    if (target) onPick(target);
  }, [marks, onPick]);

  const fallbackBlocks = useMemo(() => (fallback ? buildBlocks(input, { placeholders: true }) : null), [fallback, input]);
  if (fallbackBlocks) {
    return (
      <div className="report-pages-col">
        <div className="report-pages-bar"><span className="muted">Anteprima continua: le pagine vere si vedono nel PDF esportato.</span></div>
        <ReportPreview blocks={fallbackBlocks} fileUrl={(name) => api.reportFileUrl(reportId, name)} />
      </div>
    );
  }

  const updating = pending || loading > 0;
  return (
    <div className="report-pages-col">
      <div className="report-pages-bar" aria-live="polite">
        <span className="muted">{info ? `Pagina ${Math.min(current, info.pages)} di ${info.pages}` : "Preparo le pagine…"}</span>
        <span className={`report-pages-state${updating && info ? " on" : ""}`}>aggiorno…</span>
        {error && <span className="report-error">{error}</span>}
      </div>
      <div className="report-pages" ref={scroller} onScroll={onScroll}>
        {info && width > 0 && Array.from({ length: info.pages }, (_, i) => (
          <Page key={i} n={i + 1} url={api.reportPreviewPageUrl(reportId, i + 1, info.version, width)} marks={marks} root={scroller} onBusy={busy} onChoose={choose} />
        ))}
      </div>
    </div>
  );
});

const EMPTY: ReportMark[] = [];

interface PageProps {
  n: number;
  url: string;
  marks: ReportMark[];
  root: React.RefObject<HTMLDivElement>;
  onBusy: (on: boolean) => void;
  onChoose: (page: number, x: number, y: number) => void;
}

/** One A4 page: its picture (the last one stays until the new one is loaded) and the places that lead to a field. */
const Page = memo(function Page({ n, url, marks, root, onBusy, onChoose }: PageProps) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(n <= 2);
  const [shown, setShown] = useState<{ url: string; src: string } | null>(null);
  const [hover, setHover] = useState<ReturnType<typeof pick>>(null);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root: root.current, rootMargin: "900px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  // Pages far from view keep their old picture and load the new one when they come near.
  const shownUrl = shown?.url;
  useEffect(() => {
    if (!near || shownUrl === url) return;
    const control = new AbortController();
    onBusy(true);
    let done = false;
    const finish = () => {
      if (!done) onBusy(false);
      done = true;
    };
    fetch(url, { signal: control.signal })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((blob) => {
        if (control.signal.aborted) return;
        const src = URL.createObjectURL(blob);
        setShown((old) => {
          if (old) setTimeout(() => URL.revokeObjectURL(old.src), 2000);
          return { url, src };
        });
      })
      .catch(() => undefined)
      .finally(finish);
    return () => {
      control.abort();
      finish();
    };
  }, [near, url, shownUrl, onBusy]);
  const last = useRef<string | null>(null);
  last.current = shown?.src ?? null;
  useEffect(() => () => { if (last.current) URL.revokeObjectURL(last.current); }, []);

  const place = (e: React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const a = hover?.area;
  return (
    <div
      className="report-page" data-page={n} ref={box}
      title={hover ? `Clic: ${hover.label}` : undefined}
      onMouseMove={(e) => {
        const p = place(e);
        const t = pick(marks, n, p.x, p.y);
        setHover((old) => (old?.area?.ref === t?.area?.ref && old?.area?.y === t?.area?.y && old?.section === t?.section ? old : t));
      }}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => { const p = place(e); onChoose(n, p.x, p.y); }}
    >
      {shown ? <img src={shown.src} alt={`Pagina ${n} del report`} draggable={false} /> : <div className="report-page-wait">Pagina {n}</div>}
      {a && (
        <div className="report-page-area" style={{ left: `${a.x * 100}%`, top: `${a.y * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%` }}>
          <span><Icon icon={Pencil} size={14} /> {hover!.label}</span>
        </div>
      )}
    </div>
  );
});
