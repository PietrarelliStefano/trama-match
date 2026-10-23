import { isConfirmed } from "../../analysis/tagging";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import type { Project, TagEvent } from "../../api/types";
import { buildCodebook, type CodebookSettings } from "../../analysis/codebook";
import { newId } from "../../analysis/tagging";
import { Bin, binEntries, type BinEntry } from "../../editor/Bin";
import { EditorInspector } from "../../editor/EditorInspector";
import { GRAPHIC_LABELS } from "../../editor/graphics";
import {
  addGraphic, addItems, clipFromEvent, findGraphic, insertFreeze, isStale, layout, moveItem, removeGraphic,
  removeItem, splitAt, totalLength, trimItem, updateGraphic, updateItem, type GraphicType,
} from "../../editor/model";
import { SequenceTimeline } from "../../editor/SequenceTimeline";
import { useSequences } from "../../editor/useSequences";
import { Viewer, type ViewerHandle } from "../../editor/Viewer";
import { ConfirmDialog } from "../../components/Dialog";
import { formatTime } from "../../lib/format";
import "../../editor/Editor.css";

const TOOLS: GraphicType[] = ["arrow", "curve", "line", "circle", "spotlight", "rect", "zone", "freehand", "text", "timer"];

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

export function EditorPage({ project, goTo }: { project: Project; goTo: (page: "analisi" | "export") => void }) {
  const seq = useSequences(project.id);
  const viewer = useRef<ViewerHandle>(null);
  const [events, setEvents] = useState<TagEvent[]>([]);
  const [settings, setSettings] = useState<CodebookSettings>({});
  const [tool, setTool] = useState<GraphicType | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedGraphicId, setSelectedGraphicId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const team = project.analysis_team || "home";

  useEffect(() => {
    api.listEvents(project.id).then((list) => setEvents(list.filter(isConfirmed))).catch(() => undefined);
    api.getCodebook().then((s) => setSettings(s as CodebookSettings)).catch(() => undefined);
  }, [project.id]);

  const book = useMemo(() => buildCodebook(settings), [settings]);
  const readyVideos = project.videos.filter((v) => v.ready);
  const entries = useMemo(() => binEntries(events, readyVideos, team, book), [events, readyVideos, team, book]);
  const eventsById = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const sources = useMemo(() => new Map(readyVideos.map((v) => [v.id, api.streamUrl(project.id, v)])), [readyVideos, project.id]);
  const durations = useMemo(() => new Map(project.videos.map((v) => [v.id, v.duration])), [project.videos]);

  const placed = useMemo(() => layout(seq.doc), [seq.doc]);
  const total = totalLength(placed);
  const colors = useMemo(() => {
    const byEvent = new Map(entries.map((e) => [e.ev.id, e.color]));
    return new Map(seq.doc.items.map((it) => [it.id, it.kind === "clip" && it.event_id ? (byEvent.get(it.event_id) ?? "#6b7480") : "#8b95a1"]));
  }, [entries, seq.doc.items]);
  const stale = useMemo(() => new Set(seq.doc.items.filter((it) => isStale(it, eventsById)).map((it) => it.id)), [seq.doc.items, eventsById]);

  const selectedItem = seq.doc.items.find((it) => it.id === selectedItemId) ?? null;
  const found = selectedGraphicId ? findGraphic(seq.doc, selectedGraphicId) : null;

  const getTime = useCallback(() => viewer.current?.time() ?? 0, []);

  const add = (list: BinEntry[]) => {
    const clips = list.map((e) => clipFromEvent(e.ev, e.label));
    seq.edit((doc) => addItems(doc, clips));
  };

  const split = useCallback(() => {
    const t = getTime();
    seq.edit((doc) => splitAt(doc, t).doc);
  }, [seq, getTime]);

  const freeze = useCallback(() => {
    const t = getTime();
    let id: string | null = null;
    seq.edit((doc) => {
      const res = insertFreeze(doc, t, 3);
      id = res.freeze;
      return res.doc;
    });
    if (id) {
      setSelectedItemId(id);
      setSelectedGraphicId(null);
    }
  }, [seq, getTime]);

  const deleteSelected = useCallback(() => {
    if (selectedGraphicId) {
      seq.edit((doc) => removeGraphic(doc, selectedGraphicId));
      setSelectedGraphicId(null);
    } else if (selectedItemId) {
      seq.edit((doc) => removeItem(doc, selectedItemId));
      setSelectedItemId(null);
    }
  }, [seq, selectedGraphicId, selectedItemId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || document.querySelector(".scrim")) return;
      const v = viewer.current;
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyZ") {
        e.preventDefault();
        if (e.shiftKey) seq.redo();
        else seq.undo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || !v) return;
      const step = (d: number) => {
        e.preventDefault();
        v.pause();
        v.seek(v.time() + d);
      };
      switch (e.code) {
        case "Space": e.preventDefault(); v.toggle(); break;
        case "ArrowLeft": step(e.shiftKey ? -5 : -1); break;
        case "ArrowRight": step(e.shiftKey ? 5 : 1); break;
        case "Comma": step(-1 / 25); break;
        case "Period": step(1 / 25); break;
        case "KeyS": e.preventDefault(); split(); break;
        case "KeyF": e.preventDefault(); freeze(); break;
        case "Delete":
        case "Backspace": e.preventDefault(); deleteSelected(); break;
        case "Escape":
          if (tool) setTool(null);
          else {
            setSelectedGraphicId(null);
            setSelectedItemId(null);
          }
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seq, split, freeze, deleteSelected, tool]);

  if (!seq.list) {
    return (
      <div className="ws-center">
        {seq.error ? <div className="notice error">{seq.error}</div> : <div className="spinner" />}
      </div>
    );
  }

  const current = seq.list.find((s) => s.id === seq.currentId);
  const itemIndex = selectedItem ? seq.doc.items.indexOf(selectedItem) : -1;

  return (
    <div className="editor">
      <aside className="editor-bin panel">
        {entries.length === 0 && events.length === 0 ? (
          <div className="bin-empty-page">
            <p className="muted">Le clip del montaggio nascono dai tag. Non ci sono ancora tag in questa gara.</p>
            <button className="btn primary sm" onClick={() => goTo("analisi")}>Vai ad Analisi</button>
          </div>
        ) : (
          <Bin entries={entries} videos={readyVideos} onAdd={add} />
        )}
      </aside>

      <section className="editor-center">
        <div className="editor-toolbar">
          <div className="editor-transport">
            <button className="btn sm" onClick={() => viewer.current?.toggle()} title="Play/pausa (spazio)" disabled={!total}>▶ ❚❚</button>
            <LiveTime getTime={getTime} total={total} />
          </div>
          <div className="editor-tools" role="toolbar" aria-label="Grafiche">
            {TOOLS.map((t) => (
              <button key={t} className={`tool-btn${tool === t ? " on" : ""}`} onClick={() => setTool(tool === t ? null : t)} title={GRAPHIC_LABELS[t]} disabled={!total}>
                <ToolIcon type={t} />
              </button>
            ))}
          </div>
          <div className="editor-edit">
            <button className="btn sm" onClick={split} disabled={!total} title="Taglia la clip alla testina (S)">Taglia</button>
            <button className="btn sm" onClick={freeze} disabled={!total} title="Fermo immagine di 3 s alla testina (F)">Fermo immagine</button>
          </div>
        </div>
        <div className="editor-viewer">
          <Viewer
            ref={viewer}
            placed={placed}
            total={total}
            sources={sources}
            tool={tool}
            selectedGraphicId={selectedGraphicId}
            onToolDone={() => setTool(null)}
            onSelectGraphic={(id) => {
              setSelectedGraphicId(id);
              if (id) setSelectedItemId(null);
            }}
            onCreateGraphic={(itemId, g) => seq.edit((doc) => addGraphic(doc, itemId, g))}
            onUpdateGraphic={(id, patch) => seq.edit((doc) => updateGraphic(doc, id, patch))}
          />
        </div>
      </section>

      <aside className="editor-inspector panel">
        <EditorInspector
          item={selectedItem}
          graphic={found?.graphic ?? null}
          graphicItem={found?.item ?? null}
          isFirst={itemIndex === 0}
          sourceEvent={selectedItem?.kind === "clip" && selectedItem.event_id ? (eventsById.get(selectedItem.event_id) ?? null) : null}
          stale={!!selectedItem && stale.has(selectedItem.id)}
          localTime={() => {
            if (!found) return null;
            const p = placed.find((x) => x.item.id === found.item.id);
            return p ? getTime() - p.start : null;
          }}
          onItem={(patch) => selectedItem && seq.edit((doc) => updateItem(doc, selectedItem.id, patch))}
          onTrimTo={(edge, delta) => selectedItem && seq.edit((doc) => trimItem(doc, selectedItem.id, edge, delta, durations.get(selectedItem.video_id) ?? 0))}
          onGraphic={(patch) => selectedGraphicId && seq.edit((doc) => updateGraphic(doc, selectedGraphicId, patch))}
          onDuplicateGraphic={() => {
            if (!found) return;
            const copy = { ...found.graphic, id: newId(), points: found.graphic.points.map((p) => ({ x: p.x + 0.02, y: p.y + 0.02 })) };
            seq.edit((doc) => addGraphic(doc, found.item.id, copy));
            setSelectedGraphicId(copy.id);
          }}
          onDeleteItem={deleteSelected}
          onDeleteGraphic={deleteSelected}
        />
      </aside>

      <section className="editor-timeline panel">
        <div className="editor-seqbar">
          <select id="seq-select" className="select seq-select" value={seq.currentId ?? ""} onChange={(e) => seq.select(e.target.value)} aria-label="Sequenza">
            {seq.list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          {renaming !== null ? (
            <form className="seq-rename" onSubmit={(e) => { e.preventDefault(); if (renaming.trim()) void seq.rename(renaming.trim()); setRenaming(null); }}>
              <input id="seq-name" className="input" value={renaming} onChange={(e) => setRenaming(e.target.value)} autoFocus onBlur={() => setRenaming(null)} />
            </form>
          ) : (
            <button className="btn ghost sm" onClick={() => setRenaming(current?.name ?? "")}>Rinomina</button>
          )}
          <button className="btn ghost sm" onClick={() => void seq.create(`Montaggio ${seq.list!.length + 1}`)}>Nuova sequenza</button>
          <button className="btn ghost sm danger" onClick={() => setConfirmDelete(true)}>Elimina</button>
          <span className="seq-spacer" />
          <span className="muted seq-save">{seq.error ? <button className="btn ghost sm danger" onClick={() => void seq.retry()}>Non salvato · Riprova</button> : seq.saving ? "Salvataggio…" : "Salvato"}</span>
          <button className="btn ghost sm" onClick={seq.undo} disabled={!seq.canUndo} title="Annulla (⌘Z)">↶</button>
          <button className="btn ghost sm" onClick={seq.redo} disabled={!seq.canRedo} title="Ripeti (⇧⌘Z)">↷</button>
          <button className="btn sm primary" onClick={() => goTo("export")} disabled={!total}>Esporta…</button>
        </div>
        <SequenceTimeline
          placed={placed}
          total={total}
          colors={colors}
          stale={stale}
          getTime={getTime}
          selectedItemId={selectedItemId}
          selectedGraphicId={selectedGraphicId}
          onSeek={(t) => {
            viewer.current?.pause();
            viewer.current?.seek(t);
          }}
          onSelectItem={(id) => {
            setSelectedItemId(id);
            setSelectedGraphicId(null);
          }}
          onSelectGraphic={(id) => {
            setSelectedGraphicId(id);
            setSelectedItemId(null);
          }}
          onMove={(from, to) => seq.edit((doc) => moveItem(doc, from, to))}
          onTrim={(id, edge, delta) => {
            const it = seq.doc.items.find((x) => x.id === id);
            if (it) seq.edit((doc) => trimItem(doc, id, edge, delta, durations.get(it.video_id) ?? 0));
          }}
        />
      </section>

      {confirmDelete && (
        <ConfirmDialog
          title="Elimina sequenza"
          message={<>Eliminare la sequenza <b>{current?.name}</b>? I tag e i video non vengono toccati.</>}
          confirmLabel="Elimina sequenza"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            setSelectedItemId(null);
            setSelectedGraphicId(null);
            void seq.remove();
          }}
        />
      )}
    </div>
  );
}

function LiveTime({ getTime, total }: { getTime: () => number; total: number }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      const text = formatTime(getTime(), 25);
      if (text !== last && el.current) el.current.textContent = last = text;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [getTime]);
  return (
    <span className="mono editor-time">
      <span ref={el} />
      <span className="muted"> / {formatTime(total)}</span>
    </span>
  );
}

/** Small pictograms for the drawing tools. */
function ToolIcon({ type }: { type: GraphicType }) {
  const p = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (type) {
    case "arrow": return <svg {...p}><path d="M5 19 19 5" /><path d="M11 5h8v8" /></svg>;
    case "curve": return <svg {...p}><path d="M4 18C6 8 14 6 19 8" /><path d="m15 5 4 3-3 4" /></svg>;
    case "line": return <svg {...p}><path d="M4 20 20 4" /></svg>;
    case "circle": return <svg {...p}><ellipse cx="12" cy="13" rx="8" ry="4.5" /></svg>;
    case "spotlight": return <svg {...p}><ellipse cx="12" cy="17" rx="7" ry="3" /><path d="M9 4h6l2 10H7z" opacity=".55" /></svg>;
    case "rect": return <svg {...p}><rect x="4" y="6" width="16" height="12" rx="1" /></svg>;
    case "zone": return <svg {...p}><path d="M4 17 8 6l9 2 3 10z" fill="currentColor" fillOpacity=".25" /></svg>;
    case "freehand": return <svg {...p}><path d="M4 15c3-5 5 3 8-2s4-6 8-1" /></svg>;
    case "text": return <svg {...p}><path d="M5 6h14M12 6v13" /></svg>;
    case "timer": return <svg {...p}><circle cx="12" cy="13" r="7" /><path d="M12 13V9M10 3h4" /></svg>;
  }
}
