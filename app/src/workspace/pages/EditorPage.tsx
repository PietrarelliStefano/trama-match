import { isConfirmed } from "../../analysis/tagging";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import type { Player, Project, TagEvent, Video } from "../../api/types";
import { buildCodebook, type CodebookSettings } from "../../analysis/codebook";
import { newId } from "../../analysis/tagging";
import { Bin, binEntries, type BinEntry } from "../../editor/Bin";
import { EditorInspector, rememberedCredits } from "../../editor/EditorInspector";
import { bannerFonts, lineupAssets, titleAssets, GRAPHIC_LABELS, pointsAt, rebase, sceneOf, settledAt, trackHandles } from "../../editor/graphics";
import { studioLook } from "../../editor/theme";
import { lineupFromRoster, movePlayer } from "../../editor/lineupCard";
import { shouldLoad, useGroundViews } from "../../editor/useGroundViews";
import {
  addGraphic, addGraphics, addItems, applyTheme, bannerInfos, newTitleCard, setBanner, clipFromEvent, clipFromVideo, connectMarkers, findGraphic, insertFreeze, isStale, layout, mergeTrack, moveGraphic, moveItem, newCard, newLineupCard, setLineup,
  patchGraphic, removeGraphic, removeItem, removeWithGroup, setDuration, setGroupFill, splitAt, totalLength, trackClock, trimItem, updateGraphic, updateGraphics, updateItem, normalizeDoc, videoTime, type Graphic, type Item,
} from "../../editor/model";
import { SequenceTimeline } from "../../editor/SequenceTimeline";
import { useSequences, type EditOptions } from "../../editor/useSequences";
import { Viewer, type Tool, type ViewerHandle } from "../../editor/Viewer";
import type { BoxSample } from "../../editor/playerMask";
import { ConfirmDialog } from "../../components/Dialog";
import { FileBrowser } from "../../components/FileBrowser";
import { formatTime } from "../../lib/format";
import { isTyping } from "../../lib/keys";
import "../../editor/Editor.css";

const TOOLS: Tool[] = ["arrow", "curve", "line", "disc", "rect", "circle", "zone", "link", "spotlight", "lens", "freehand", "text", "timer"];
const toolLabel = (t: Tool) => (t === "link" ? "Zona collegata" : GRAPHIC_LABELS[t]);

/** Arrow keys on a slider or a list move that control, not the playhead. */
function ownsArrows(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "SELECT" || (el.tagName === "INPUT" && (el as HTMLInputElement).type === "range"));
}

/** One undo step for repeated changes of the same properties of the same thing. */
const coalesce = (what: string, patch: object): EditOptions => ({ coalesce: `${what}:${Object.keys(patch).sort().join(",")}` });

export function EditorPage({ project, goTo }: { project: Project; goTo: (page: "analisi" | "export") => void }) {
  const seq = useSequences(project.id);
  const viewer = useRef<ViewerHandle>(null);
  const [events, setEvents] = useState<TagEvent[]>([]);
  const [settings, setSettings] = useState<CodebookSettings>({});
  const [tool, setTool] = useState<Tool | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedGraphicId, setSelectedGraphicId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [trackBusy, setTrackBusy] = useState(false);
  const [trackStatus, setTrackStatus] = useState("");
  const [linked, setLinked] = useState<string[] | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const docRef = useRef(seq.doc);
  docRef.current = seq.doc;
  const boxCache = useRef(new Map<string, { samples: BoxSample[]; available: boolean } | "loading" | { failedAt: number }>());
  const [boxesLoaded, setBoxesLoaded] = useState(0);
  const [external, setExternal] = useState<Video[]>(project.clips ?? []);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState("");
  const [analysisStatus, setAnalysisStatus] = useState("");
  const ground = useGroundViews(project.id);
  const team = project.analysis_team || "home";
  const [players, setPlayers] = useState<Player[]>([]);

  useEffect(() => {
    api.listPlayers(project.id).then(setPlayers).catch(() => undefined);
    api.listEvents(project.id).then((list) => setEvents(list.filter(isConfirmed))).catch(() => undefined);
    api.getCodebook().then((s) => setSettings(s as CodebookSettings)).catch(() => undefined);
  }, [project.id]);

  const book = useMemo(() => buildCodebook(settings), [settings]);
  const readyVideos = useMemo(() => project.videos.filter((v) => v.ready), [project.videos]);
  const playableVideos = useMemo(() => [...readyVideos, ...external.filter((v) => v.ready)], [readyVideos, external]);

  // External clips can arrive after this page's project was read, and some need a playable copy first.
  const refreshExternal = useCallback(() => api.getProject(project.id).then((p) => setExternal(p.clips ?? [])).catch(() => undefined), [project.id]);
  useEffect(() => {
    void refreshExternal();
  }, [refreshExternal]);
  const preparing = external.some((v) => !v.ready && !v.missing && v.proxy_status !== "error");
  useEffect(() => {
    if (!preparing) return;
    const id = window.setInterval(() => void refreshExternal(), 2000);
    return () => window.clearInterval(id);
  }, [preparing, refreshExternal]);
  const entries = useMemo(() => binEntries(events, readyVideos, team, book), [events, readyVideos, team, book]);
  const eventsById = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const sources = useMemo(() => new Map(playableVideos.map((v) => [v.id, api.streamUrl(project.id, v)])), [playableVideos, project.id]);
  const durations = useMemo(() => new Map([...project.videos, ...external].map((v) => [v.id, v.duration])), [project.videos, external]);

  // Where people are, for the stretches that have graphics under the players.
  const boxKey = (it: Item) => {
    const [a, b] = it.kind === "clip" ? [it.src_in, it.src_out] : it.kind === "freeze" ? [it.at, it.at] : [0, 0];
    return `${it.video_id}:${a}:${b}`;
  };
  useEffect(() => {
    for (const it of seq.doc.items) {
      if (it.kind === "card" || !it.graphics.some((g) => g.under)) continue;
      const key = boxKey(it);
      if (!shouldLoad(boxCache.current.get(key), Date.now())) continue;
      boxCache.current.set(key, "loading");
      const [a, b] = it.kind === "clip" ? [it.src_in, it.src_out] : [it.at, it.at];
      api.playerBoxes(project.id, it.video_id, a, b)
        .then((r) => boxCache.current.set(key, r))
        // Kept as failed for a while: asking again at once would go on for ever (video removed, analysis broken).
        .catch(() => boxCache.current.set(key, { failedAt: Date.now() }))
        .finally(() => setBoxesLoaded((n) => n + 1));
    }
  }, [seq.doc.items, project.id, boxesLoaded]);
  useEffect(() => {
    for (const it of seq.doc.items) if (it.graphics.some((g) => g.ground !== undefined || g.under)) void ground.load(it);
  }, [seq.doc.items, ground]);
  const viewOfItem = (itemId: string) => ground.viewOf(docRef.current.items.find((x) => x.id === itemId));
  const boxesOf = (itemId: string) => {
    const it = docRef.current.items.find((x) => x.id === itemId);
    const entry = it ? boxCache.current.get(boxKey(it)) : undefined;
    return entry && entry !== "loading" && "available" in entry && entry.available ? entry.samples : null;
  };

  const frontMaskUrl = (itemId: string, t: number) => {
    const it = docRef.current.items.find((x) => x.id === itemId);
    return it && it.kind !== "card" ? api.frontMaskUrl(project.id, it.video_id, t) : null;
  };

  const placed = useMemo(() => layout(seq.doc), [seq.doc]);
  const total = totalLength(placed);
  const colors = useMemo(() => {
    const byEvent = new Map(entries.map((e) => [e.ev.id, e.color]));
    return new Map(seq.doc.items.map((it) => [it.id, it.kind === "clip" && it.event_id ? (byEvent.get(it.event_id) ?? "var(--muted)") : "var(--muted)"]));
  }, [entries, seq.doc.items]);
  const stale = useMemo(() => new Set(seq.doc.items.filter((it) => isStale(it, eventsById)).map((it) => it.id)), [seq.doc.items, eventsById]);

  const selectedItem = seq.doc.items.find((it) => it.id === selectedItemId) ?? null;
  const found = selectedGraphicId ? findGraphic(seq.doc, selectedGraphicId) : null;

  const getTime = useCallback(() => viewer.current?.time() ?? 0, []);

  const look = useMemo(() => studioLook(seq.doc.theme, project), [seq.doc.theme, project]);
  const banners = useMemo(() => bannerInfos(seq.doc, look), [seq.doc, look]);
  useEffect(() => {
    // The preview draws in the fallback font until these arrive.
    for (const info of banners.values()) void bannerFonts(info);
  }, [banners]);
  useEffect(() => {
    // The same for title cards; the crest shows up as soon as it is decoded.
    for (const it of seq.doc.items) {
      if (it.kind === "card" && it.lineup) void lineupAssets(it.lineup, look);
      else if (it.kind === "card" && it.title) void titleAssets(it.title, look);
    }
  }, [seq.doc.items, look]);
  const bannerOf = useCallback((itemId: string) => banners.get(itemId) ?? null, [banners]);
  const toggleBanner = () => {
    const team = look.side === "home" ? project.home_name : project.away_name;
    seq.edit((doc) => setBanner(doc, !doc.banner?.on, team, (id) => eventsById.get(id)?.note ?? ""));
  };

  const add = (list: BinEntry[]) => {
    const clips = list.map((e) => clipFromEvent(e.ev, e.label));
    seq.edit((doc) => addItems(doc, clips));
  };

  const addTitle = useCallback(() => {
    const side = look.side;
    const card = newTitleCard({
      team: (side === "home" ? project.home_name : project.away_name) ?? "",
      competition: project.competition, matchDate: project.match_date, credits: rememberedCredits(),
    });
    const at = placed.find((p) => getTime() >= p.start && getTime() < p.end)?.index ?? seq.doc.items.length;
    seq.edit((doc) => addItems(doc, [card], at));
    setSelectedGraphicId(null);
    setSelectedItemId(card.id);
  }, [seq, placed, getTime, project, look.side]);

  /** The line-up of the sequence's team as the roster has it now (an empty eleven without a roster). */
  const lineupOf = useCallback((roster: Player[], keep?: { label: string; coach: string; showBench: boolean }) => {
    const side = look.side;
    return lineupFromRoster({
      side, team: (side === "home" ? project.home_name : project.away_name) ?? "", players: roster,
      formation: (side === "home" ? project.home_formation : project.away_formation) ?? "", sources: project.formation_sources, ...keep,
    });
  }, [look.side, project]);
  const hasRoster = useMemo(() => players.some((p) => p.team === look.side && p.starter), [players, look.side]);

  const addLineup = useCallback(() => {
    const card = newLineupCard(lineupOf(players));
    const at = placed.find((p) => getTime() >= p.start && getTime() < p.end)?.index ?? seq.doc.items.length;
    seq.edit((doc) => addItems(doc, [card], at));
    setSelectedGraphicId(null);
    setSelectedItemId(card.id);
  }, [seq, placed, getTime, players, lineupOf]);

  /** «Rileggi dalla rosa»: the roster may have been changed in Gara since this page was opened. */
  const resetLineup = useCallback(async (itemId: string) => {
    const roster = await api.listPlayers(project.id).catch(() => players);
    setPlayers(roster);
    seq.edit((doc) => {
      const it = doc.items.find((x) => x.id === itemId);
      if (!it || it.kind !== "card" || !it.lineup) return doc;
      return setLineup(doc, itemId, lineupOf(roster, { label: it.lineup.label, coach: it.lineup.coach, showBench: it.lineup.showBench }));
    });
  }, [project.id, players, seq, lineupOf]);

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

  const addCard = useCallback(() => {
    const card = newCard();
    const at = placed.find((p) => getTime() >= p.start && getTime() < p.end)?.index ?? seq.doc.items.length;
    seq.edit((doc) => addItems(doc, [card], at));
    setSelectedGraphicId(null);
    setSelectedItemId(card.id);
  }, [seq, placed, getTime]);

  /** Follow players automatically, in the background: editing can go on meanwhile. */
  const autoTrack = useCallback(async (ids: string[], fromStart: boolean) => {
    const doc = docRef.current;
    const first = ids.map((id) => findGraphic(doc, id)).find(Boolean);
    if (!first || first.item.kind !== "clip") return;
    const item = first.item;
    const place = layout(doc).find((p) => p.item.id === item.id);
    if (!place) return;
    const graphics = ids.map((id) => item.graphics.find((g) => g.id === id)).filter((g): g is NonNullable<typeof g> => !!g);
    const local = Math.max(0, getTime() - place.start);
    // From the frame it was drawn on, where its points are on the players: it fades in before that.
    const begin = fromStart ? Math.min(...graphics.map(settledAt)) : Math.max(local, Math.min(...graphics.map((g) => g.start)));
    const end = Math.max(...graphics.map((g) => g.start + g.duration));
    if (end - begin < 0.1) {
      setTrackStatus("Spostati prima nel punto della clip da cui iniziare a tracciare.");
      return;
    }
    const scene = sceneOf(item.graphics, trackClock(item, begin));
    const owners: { id: string; index: number }[] = [];
    const points = graphics.flatMap((g) => trackHandles(g, scene).map((h) => {
      owners.push({ id: g.id, index: h.index });
      return { idx: owners.length - 1, x: h.point.x, y: h.point.y };
    }));
    setTrackBusy(true);
    setLinked(null);
    setTrackStatus("");
    try {
      const res = await api.trackPoints(project.id, item.video_id, { points, start: trackClock(item, begin), end: trackClock(item, end) });
      seq.edit((current) => owners.reduce((d, owner, idx) => {
        const found = findGraphic(d, owner.id);
        const track = res.tracks[String(idx)];
        return found && track ? updateGraphic(d, owner.id, { tracks: mergeTrack(found.graphic, owner.index, track).tracks }) : d;
      }, current));
      const notes = [
        res.source === "ai" ? "Posizioni prese dalla pre-analisi AI." : "Posizioni seguite sul video.",
        res.lost.length ? `${res.lost.length} giocatori persi a metà: rifinisci a mano dove serve.` : "",
        res.clamped ? "Limitato ai primi 30 secondi." : "",
      ];
      setTrackStatus(notes.filter(Boolean).join(" "));
    } catch (e) {
      setTrackStatus((e as Error).message);
    } finally {
      setTrackBusy(false);
    }
  }, [seq, project.id, getTime]);

  /** Pre-analysis of the video a graphic is on, so players can stay in front of it. */
  const analyse = useCallback(async (videoId: string) => {
    setAnalysisStatus("Avvio…");
    try {
      await api.startAnalysis(project.id, videoId);
      for (;;) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        const info = await api.getAnalysis(project.id, videoId);
        if (info?.status === "error") throw new Error(info.error || "Pre-analisi non riuscita");
        if (info?.status === "done") break;
        setAnalysisStatus(`Pre-analisi… ${Math.round((info?.progress ?? 0) * 100)}%`);
      }
      for (const key of [...boxCache.current.keys()]) if (key.startsWith(`${videoId}:`)) boxCache.current.delete(key);
      ground.forget(videoId);
      setBoxesLoaded((n) => n + 1);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setAnalysisStatus("");
    }
  }, [project.id, ground]);

  const importExternal = async (path: string) => {
    setPicking(false);
    setNotice("");
    try {
      const video = await api.addExternalClip(project.id, path);
      await refreshExternal();
      if (video.ready) seq.edit((doc) => addItems(doc, [clipFromVideo(video)]));
    } catch (e) {
      setNotice((e as Error).message);
    }
  };

  const usedExternal = useMemo(() => {
    const used = new Set<string>();
    for (const it of seq.doc.items) used.add(it.video_id);
    for (const s of seq.list ?? []) for (const it of normalizeDoc(s.doc).items) used.add(it.video_id);
    return used;
  }, [seq.doc.items, seq.list]);

  const deleteSelected = useCallback(() => {
    if (selectedGraphicId) {
      seq.edit((doc) => removeWithGroup(doc, selectedGraphicId));
      setSelectedGraphicId(null);
      setTrackingId(null);
    } else if (selectedItemId) {
      seq.edit((doc) => removeItem(doc, selectedItemId));
      setSelectedItemId(null);
    }
  }, [seq, selectedGraphicId, selectedItemId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || document.querySelector(".scrim")) return;
      if (e.code.startsWith("Arrow") && ownsArrows(e.target)) return;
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
        case "KeyP": e.preventDefault(); setPresenting((on) => !on); break;
        case "Delete":
        case "Backspace": e.preventDefault(); deleteSelected(); break;
        case "Escape":
          if (presenting) setPresenting(false);
          else if (trackingId) setTrackingId(null);
          else if (tool) setTool(null);
          else {
            setSelectedGraphicId(null);
            setSelectedItemId(null);
          }
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seq, split, freeze, deleteSelected, tool, presenting, trackingId]);

  useEffect(() => {
    if (trackingId && !findGraphic(seq.doc, trackingId)) setTrackingId(null);
  }, [seq.doc, trackingId]);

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
        <Bin
          entries={entries}
          videos={readyVideos}
          onAdd={add}
          external={external}
          usedExternal={usedExternal}
          onAddExternal={(video) => seq.edit((doc) => addItems(doc, [clipFromVideo(video)]))}
          onImportExternal={() => setPicking(true)}
          onRemoveExternal={(video) => {
            void api.deleteVideo(project.id, video.id).then(refreshExternal).catch((e: Error) => setNotice(e.message));
          }}
        />
      </aside>

      <section className="editor-center">
        {notice && <div className="notice error editor-notice" onClick={() => setNotice("")}>{notice}</div>}
        <div className="editor-toolbar">
          <div className="editor-transport">
            <button className="btn sm editor-play" onClick={() => viewer.current?.toggle()} title="Riproduci/pausa (spazio)" aria-label={playing ? "Pausa (spazio)" : "Riproduci (spazio)"} disabled={!total}>
              {playing ? "❚❚" : "▶"}
            </button>
            <LiveTime getTime={getTime} total={total} />
          </div>
          <div className="editor-tools" role="toolbar" aria-label="Grafiche">
            {TOOLS.map((t) => (
              <button key={t} className={`tool-btn${tool === t ? " on" : ""}`} aria-pressed={tool === t} aria-label={toolLabel(t)} onClick={() => {
                setTrackingId(null);
                setTool(tool === t ? null : t);
                // Ready for what is about to be drawn on this clip.
                const here = placed.find((p) => getTime() >= p.start && getTime() < p.end);
                if (here) void ground.load(here.item);
              }} title={toolLabel(t)} disabled={!total}>
                <ToolIcon type={t} />
              </button>
            ))}
          </div>
          {!total && <span className="muted editor-hint">Aggiungi una clip per disegnare</span>}
          <div className="editor-edit">
            <button className="btn sm" onClick={split} disabled={!total} title="Taglia la clip alla testina (S)">Taglia</button>
            <button className="btn sm" onClick={freeze} disabled={!total} title="Fermo immagine di 3 s alla testina (F)">Fermo immagine</button>
            <button className="btn sm" onClick={addCard} title="Cartello con un titolo prima della clip alla testina">Cartello</button>
            <button id="editor-title" className="btn sm" onClick={addTitle} title="Cartello d'apertura: squadra, fase, stemma e autori, prima della clip alla testina">Titolo</button>
            <button id="editor-lineup" className="btn sm" onClick={addLineup}
              title={hasRoster
                ? "Cartello con la formazione: gli undici sul campo, panchina e allenatore, prima della clip alla testina. Si può modificare tutto."
                : "Cartello con la formazione. Questa squadra non ha ancora una rosa (importa le rose nella pagina Gara): si apre un undici vuoto da scrivere a mano."}>Formazione</button>
            <button id="editor-banner" className={`btn sm${seq.doc.banner?.on ? " on" : ""}`} aria-pressed={!!seq.doc.banner?.on} onClick={toggleBanner} title="Fascia in basso su ogni clip: numero, titolo, descrizione e squadra">Banner</button>
            <button className="btn sm" onClick={() => setPresenting(true)} disabled={!total} title="A tutta finestra, senza maniglie (P)">Presenta</button>
          </div>
        </div>
        <div className={`editor-viewer${presenting ? " presenting" : ""}`}>
          {linked && !presenting && (
            <div className="editor-banner">
              <span>Far seguire i giocatori a questi pallini? Può richiedere un po' di tempo; nel frattempo puoi continuare a lavorare.</span>
              <button id="link-track" className="btn sm primary" onClick={() => void autoTrack(linked, true)}>Traccia i giocatori</button>
              <button className="btn sm" onClick={() => setLinked(null)}>Lascia fissi</button>
            </div>
          )}
          {trackBusy && !linked && !presenting && <div className="editor-banner"><span>Tracciamento in corso…</span></div>}
          {presenting && <button className="btn sm viewer-exit" onClick={() => setPresenting(false)}>Esci (Esc)</button>}
          <Viewer
            ref={viewer}
            bannerOf={bannerOf}
            look={look}
            placed={placed}
            total={total}
            sources={sources}
            boxesOf={boxesOf}
            frontMaskUrl={frontMaskUrl}
            viewOf={viewOfItem}
            tool={tool}
            selectedGraphicId={selectedGraphicId}
            trackingId={trackingId}
            presenting={presenting}
            onToolDone={() => setTool(null)}
            onSelectGraphic={(id) => {
              setSelectedGraphicId(id);
              if (id) setSelectedItemId(null);
              setTrackStatus("");
            }}
            onCreateGraphics={(itemId, list) => seq.edit((doc) => addGraphics(doc, itemId, list))}
            onUpdateGraphic={(id, patch) => seq.edit((doc) => updateGraphic(doc, id, patch))}
            onMoveGraphic={(id, dx, dy, base) => seq.edit((doc) => moveGraphic(doc, id, dx, dy, base))}
            onDeleteGraphic={(id) => {
              seq.edit((doc) => removeGraphic(doc, id));
              setSelectedGraphicId(null);
            }}
            onPlayingChange={setPlaying}
            onPickItem={(itemId) => {
              setSelectedItemId(itemId);
              setSelectedGraphicId(null);
            }}
            onLineupMove={(itemId, playerId, x, y) => seq.edit((doc) => {
              const it = doc.items.find((i) => i.id === itemId);
              return it?.kind === "card" && it.lineup ? setLineup(doc, itemId, movePlayer(it.lineup, playerId, x, y)) : doc;
            })}
            onLinked={(itemId, markers) => {
              if (seq.doc.items.find((it) => it.id === itemId)?.kind === "clip") setLinked(markers);
            }}
          />
        </div>
      </section>

      <aside className="editor-inspector panel">
        <EditorInspector
          empty={!seq.doc.items.length}
          banner={seq.doc.banner}
          bannerInfo={selectedItem ? banners.get(selectedItem.id) ?? null : null}
          look={look}
          theme={seq.doc.theme}
          teams={{ home: project.home_name, away: project.away_name }}
          onTheme={(patch) => seq.edit((doc) => applyTheme(doc, patch, (side) => (side === "home" ? project.home_name : project.away_name), look.side), coalesce("theme", patch))}
          hasRoster={hasRoster}
          onLineup={(lineup, what) => selectedItem && seq.edit((doc) => setLineup(doc, selectedItem.id, lineup), what ? { coalesce: `lineup:${selectedItem.id}:${what}` } : undefined)}
          onLineupReset={() => selectedItem && void resetLineup(selectedItem.id)}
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
          onItem={(patch) => selectedItem && seq.edit((doc) => updateItem(doc, selectedItem.id, patch), coalesce(`item:${selectedItem.id}`, patch))}
          onDuration={(seconds) => selectedItem && seq.edit((doc) => setDuration(doc, selectedItem.id, seconds))}
          onSelectGraphic={setSelectedGraphicId}
          onOther={(id, patch) => seq.edit((doc) => updateGraphic(doc, id, patch), coalesce(`g:${id}`, patch))}
          onOthers={(changes) => seq.edit((doc) => updateGraphics(doc, changes), coalesce(`gs:${changes.map(([id]) => id).join(",")}`, changes[0]?.[1] ?? {}))}
          onDeleteOne={(id) => seq.edit((doc) => removeGraphic(doc, id))}
          onConnect={(a, b) => seq.edit((doc) => connectMarkers(doc, a, b))}
          onGroupFill={(group, on) => seq.edit((doc) => setGroupFill(doc, group, on))}
          playersKnown={(() => {
            const entry = found ? boxCache.current.get(boxKey(found.item)) : undefined;
            return !entry || entry === "loading" || !("available" in entry) || entry.available;
          })()}
          analysisStatus={analysisStatus}
          groundKnown={(() => {
            if (!found) return true;
            const view = ground.viewOf(found.item);
            const at = found.graphic.ground;
            return !!view && at !== undefined && !!view(at);
          })()}
          onGround={(on) => {
            if (!found) return;
            const place = placed.find((p) => p.item.id === found.item.id);
            if (!place) return;
            void ground.load(found.item);
            const local = Math.max(0, getTime() - place.start);
            const scene = sceneOf(found.item.graphics, trackClock(found.item, local), ground.viewOf(found.item), videoTime(found.item, local));
            // Keeps it where it is on screen now, in both directions.
            const change = (g: Graphic): Partial<Graphic> =>
              on ? { ground: scene.time, points: rebase(g, scene).points } : { ground: undefined, points: pointsAt({ ...g, tracks: undefined, anchors: undefined }, scene) };
            seq.edit((doc) => found.item.graphics.filter((g) => (found.graphic.group ? g.group === found.graphic.group : g.id === found.graphic.id))
              .reduce((d, g) => updateGraphic(d, g.id, change(g)), doc));
          }}
          onAnalyse={() => found && void analyse(found.item.video_id)}
          trackingId={trackingId}
          trackStatus={trackStatus}
          trackBusy={trackBusy}
          onTrackMode={(id) => {
            setTool(null);
            setTrackingId(id);
          }}
          onAutoTrack={(ids, fromStart) => void autoTrack(ids, fromStart)}
          onTrimTo={(edge, delta) => selectedItem && seq.edit((doc) => trimItem(doc, selectedItem.id, edge, delta, durations.get(selectedItem.video_id) ?? 0))}
          onGraphic={(patch) => selectedGraphicId && seq.edit((doc) => patchGraphic(doc, selectedGraphicId, patch), coalesce(`g:${selectedGraphicId}`, patch))}
          onDuplicateGraphic={() => {
            if (!found) return;
            // Next to where it is on screen now: it follows no player and no marker, so its points are those of this frame.
            const place = placed.find((p) => p.item.id === found.item.id);
            const local = place ? Math.max(0, Math.min(place.end - place.start, getTime() - place.start)) : 0;
            const scene = sceneOf(found.item.graphics, trackClock(found.item, local), ground.viewOf(found.item), videoTime(found.item, local));
            const shown = pointsAt(found.graphic, scene);
            const copy: Graphic = {
              ...found.graphic, id: newId(), group: undefined, anchors: undefined, tracks: undefined,
              ground: found.graphic.ground !== undefined ? scene.time : undefined,
              points: (found.graphic.type === "lens" ? shown : shown.slice(0, found.graphic.points.length)).map((p) => ({ x: p.x + 0.02, y: p.y + 0.02 })),
            };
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
            <button className="btn ghost bordered sm" onClick={() => setRenaming(current?.name ?? "")}>Rinomina</button>
          )}
          <button className="btn ghost bordered sm" onClick={() => void seq.create(`Montaggio ${seq.list!.length + 1}`)}>Nuova sequenza</button>
          <span className="seq-spacer" />
          <span className="muted seq-save">{seq.error ? <button className="btn ghost sm danger" onClick={() => void seq.retry()}>Non salvato · Riprova</button> : seq.saving ? "Salvataggio…" : "Salvato"}</span>
          <button className="btn ghost bordered sm" onClick={seq.undo} disabled={!seq.canUndo} title="Annulla (⌘Z)" aria-label="Annulla (⌘Z)">↶</button>
          <button className="btn ghost bordered sm" onClick={seq.redo} disabled={!seq.canRedo} title="Ripeti (⇧⌘Z)" aria-label="Ripeti (⇧⌘Z)">↷</button>
          <button className="btn sm primary" onClick={async () => {
            // Export reads the sequence from the engine: the last change must be there first.
            await seq.flush();
            goTo("export");
          }} disabled={!total}>Esporta…</button>
          <span className="seq-divider" aria-hidden />
          <button className="btn ghost bordered sm danger" onClick={() => setConfirmDelete(true)}>Elimina sequenza</button>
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
          onGraphicTime={(id, start, duration) => seq.edit((doc) => patchGraphic(doc, id, { start, duration }))}
          onTrim={(id, edge, delta) => {
            const it = seq.doc.items.find((x) => x.id === id);
            if (it) seq.edit((doc) => trimItem(doc, id, edge, delta, durations.get(it.video_id) ?? 0));
          }}
        />
      </section>

      {picking && <FileBrowser title="Clip esterna" onPick={(path) => void importExternal(path)} onClose={() => setPicking(false)} />}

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
function ToolIcon({ type }: { type: Tool }) {
  const p = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (type) {
    case "arrow": return <svg {...p}><path d="M5 19 19 5" /><path d="M11 5h8v8" /></svg>;
    case "curve": return <svg {...p}><path d="M4 18C6 8 14 6 19 8" /><path d="m15 5 4 3-3 4" /></svg>;
    case "line": return <svg {...p}><path d="M4 20 20 4" /></svg>;
    case "disc": return <svg {...p}><circle cx="12" cy="12" r="7.5" /></svg>;
    case "circle": return <svg {...p}><ellipse cx="12" cy="13" rx="8.5" ry="5" fill="currentColor" fillOpacity=".25" /></svg>;
    case "lens": return <svg {...p}><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5M8 10.5h5M10.5 8v5" /></svg>;
    case "link": return <svg {...p}><ellipse cx="6" cy="16" rx="3.5" ry="2" /><ellipse cx="18" cy="8" rx="3.5" ry="2" /><path d="M9 14.5 15 9.5" /></svg>;
    case "spotlight": return <svg {...p}><ellipse cx="12" cy="17" rx="7" ry="3" /><path d="M9 4h6l2 10H7z" opacity=".55" /></svg>;
    case "rect": return <svg {...p}><rect x="4" y="6" width="16" height="12" rx="1" /></svg>;
    case "zone": return <svg {...p}><path d="M4 17 8 6l9 2 3 10z" fill="currentColor" fillOpacity=".25" /></svg>;
    case "freehand": return <svg {...p}><path d="M4 15c3-5 5 3 8-2s4-6 8-1" /></svg>;
    case "text": return <svg {...p}><path d="M5 6h14M12 6v13" /></svg>;
    case "timer": return <svg {...p}><circle cx="12" cy="13" r="7" /><path d="M12 13V9M10 3h4" /></svg>;
  }
}
