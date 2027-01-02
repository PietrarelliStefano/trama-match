import { ChevronDown, CircleHelp, FilePlus2, ImageDown, Info, Pause, PenLine, Play, Redo2, Undo2, X } from "lucide-react";
import { Icon } from "../../components/Icon";
import { isConfirmed } from "../../analysis/tagging";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../../api/client";
import { numbersCard } from "../../editor/numbersCard";
import { dayAfter } from "../../report/inputs";
import type { Player, Project, TagEvent, Video } from "../../api/types";
import { buildCodebook, type CodebookSettings } from "../../analysis/codebook";
import { newId } from "../../analysis/tagging";
import { Bin, binEntries, type BinEntry } from "../../editor/Bin";
import { EditorHelp, EditorInspector, rememberedCredits } from "../../editor/EditorInspector";
import { alphaAt, bannerFonts, GRAPHIC_LABELS, lineupAssets, numbersAssets, titleAssets, pointsAt, rebase, sceneOf, settledAt, trackHandles } from "../../editor/graphics";
import { GraphicBar } from "../../editor/GraphicBar";
import { arrowAction, canNudge, offersFollow } from "../../editor/inspectorModel";
import { studioLook } from "../../editor/theme";
import { cropFromTrack, FORMATS, isVertical, type Crop, type VideoFormat } from "../../editor/crop";
import { lineupFromRoster, movePlayer } from "../../editor/lineupCard";
import { shouldLoad, useGroundViews } from "../../editor/useGroundViews";
import {
  addGraphic, addGraphics, addItems, applyTheme, bannerInfos, cardIndex, playheadFor, newTitleCard, setBanner, clipFromEvent, clipFromVideo, connectMarkers, findGraphic, insertFreeze, isStale, layout, mergeTrack, moveGraphic, moveItem, newCard, newLineupCard, newNumbersCard, setLineup,
  keyframeCount, itemLength, setFormat, patchGraphic, removeGraphic, removeItem, removeWithGroup, setDuration, setGroupFill, splitAt, totalLength, trackClock, trimItem, updateGraphic, updateGraphics, updateItem, normalizeDoc, videoTime, type Graphic, type Item,
} from "../../editor/model";
import { SequenceTimeline } from "../../editor/SequenceTimeline";
import { useSequences, type EditOptions } from "../../editor/useSequences";
import { Viewer, type ViewerHandle } from "../../editor/Viewer";
import { TOOLS, TOOL_KEYS, TOOL_NAMES, toolOfCode, toolTitle, type Tool } from "../../editor/shortcuts";
import { ToolIcon } from "../../editor/ToolIcon";
import { barLabel } from "../../editor/SequenceTimeline";
import { notify } from "../../lib/notify";
import { useCommands } from "../../lib/useCommands";
import type { BoxSample } from "../../editor/playerMask";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { FileBrowser } from "../../components/FileBrowser";
import { ExportDialog } from "../../editor/ExportDialog";
import { startExport } from "../../editor/exportRunner";
import { ToReportDialog } from "../../editor/ToReportDialog";
import { ClipReportNote, useClipReports } from "../../editor/ClipReportNote";
import { freezeHere, stillHint, stillName, type FreezeHere, type PlacedItem } from "../../editor/still";
import { useExportRequest } from "../../lib/exportRequest";
import { formatTime } from "../../lib/format";
import { isSelect, isTyping } from "../../lib/keys";
import "../../editor/Editor.css";
import { Select } from "../../components/Select";
import { canDraw, drawingWhere, escapeStep } from "../../editor/drawMode";

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

/** Arrow keys on a slider or a list move that control, not the playhead. */
function ownsArrows(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (isSelect(el) || (el.tagName === "INPUT" && (el as HTMLInputElement).type === "range"));
}

/** One undo step for repeated changes of the same properties of the same thing. */
const coalesce = (what: string, patch: object, label?: string): EditOptions => ({ coalesce: `${what}:${Object.keys(patch).sort().join(",")}`, label });

export function EditorPage({ project }: { project: Project }) {
  const seq = useSequences(project.id);
  const viewer = useRef<ViewerHandle>(null);
  const [events, setEvents] = useState<TagEvent[]>([]);
  const [settings, setSettings] = useState<CodebookSettings>({});
  const [tool, setTool] = useState<Tool | null>(null);
  // The tool stays on after each drawing (⇧-click, double click or ⇧ + its key), until Esc.
  const [toolLocked, setToolLocked] = useState(false);
  const [helping, setHelping] = useState(false);
  const [cardMenu, setCardMenu] = useState(false);
  // The item just inserted: the playhead goes onto it once the viewer knows the new montage.
  const [landOn, setLandOn] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedGraphicId, setSelectedGraphicId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The export window (A1: once the Export page); `tags` when it starts from «Clip dai tag».
  const [exporting, setExporting] = useState<null | { source?: "tags" }>(null);
  const [toReport, setToReport] = useState<FreezeHere | null>(null);
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [trackBusy, setTrackBusy] = useState(false);
  const [trackStatus, setTrackStatus] = useState("");
  const [linked, setLinked] = useState<string[] | null>(null);
  // A circle or a spotlight just drawn on a clip: «follow the player?» is asked once, as for linked markers.
  const [followOffer, setFollowOffer] = useState<string | null>(null);
  // Where the last click was: on the picture the arrow keys move the selected graphic, on the timeline the playhead.
  const [arrowsOn, setArrowsOn] = useState<"viewer" | "timeline">("timeline");
  const [presenting, setPresenting] = useState(false);
  // «Disegna» (A5): the video large, the tools and the quick bar; the full inspector over it with «Dettagli».
  const [drawing, setDrawing] = useState(false);
  const [details, setDetails] = useState(false);
  // Vertical and square formats (F6): «Come uscirà», and the player being chosen for the window to follow.
  const [asOutput, setAsOutput] = useState(false);
  const [pickingCrop, setPickingCrop] = useState(false);
  const [cropBusy, setCropBusy] = useState(false);
  const [cropStatus, setCropStatus] = useState("");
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
  // R2: the reports this montage is explained in («Spiegazione nel report», «Prepara le immagini per il report»).
  const currentSeq = seq.list?.find((s) => s.id === seq.currentId) ?? null;
  const clipReports = useClipReports(project, seq.currentId ?? "");
  const total = totalLength(placed);
  /** «Esporta…», ⇧⌘E, the menu: the window reads the montage from the engine, so the last change goes first. */
  const openExport = async (source?: "tags") => {
    if (!total && !entries.length) return void notify("Né clip nel montaggio né tag confermati da esportare.");
    await seq.flush();
    // An empty montage leaves only «Clip dai tag».
    setExporting({ source: source ?? (total ? undefined : "tags") });
  };
  const colors = useMemo(() => {
    const byEvent = new Map(entries.map((e) => [e.ev.id, e.color]));
    return new Map(seq.doc.items.map((it) => [it.id, it.kind === "clip" && it.event_id ? (byEvent.get(it.event_id) ?? "var(--muted)") : "var(--muted)"]));
  }, [entries, seq.doc.items]);
  const stale = useMemo(() => new Set(seq.doc.items.filter((it) => isStale(it, eventsById)).map((it) => it.id)), [seq.doc.items, eventsById]);

  const selectedItem = seq.doc.items.find((it) => it.id === selectedItemId) ?? null;
  // Choosing the player to follow belongs to the clip it was started on.
  useEffect(() => {
    setPickingCrop(false);
    setCropStatus("");
  }, [selectedItemId]);
  const found = selectedGraphicId ? findGraphic(seq.doc, selectedGraphicId) : null;

  const getTime = useCallback(() => viewer.current?.time() ?? 0, []);

  useEffect(() => {
    if (!landOn) return;
    const t = playheadFor(placed, landOn);
    if (t === null) return;
    viewer.current?.pause();
    viewer.current?.seek(t);
    setLandOn(null);
  }, [landOn, placed]);

  /** Chooses a drawing tool (or leaves it, chosen again); `lock` keeps it on for several drawings. */
  const pickTool = useCallback((t: Tool, lock: boolean) => {
    setTrackingId(null);
    const leave = !lock && tool === t;
    setTool(leave ? null : t);
    setToolLocked(lock);
    // Ready for what is about to be drawn on this clip.
    const here = placed.find((p) => getTime() >= p.start && getTime() < p.end);
    if (here && !leave) void ground.load(here.item);
  }, [tool, placed, getTime, ground]);
  const leaveTool = useCallback(() => {
    setTool(null);
    setToolLocked(false);
  }, []);
  const drawingRef = useRef(drawing);
  drawingRef.current = drawing;
  const detailsRef = useRef(details);
  detailsRef.current = details;
  const enterDraw = useCallback(() => {
    if (!canDraw({ items: docRef.current.items.length, presenting })) return;
    viewer.current?.pause();
    setDrawing(true);
  }, [presenting]);
  const leaveDraw = useCallback(() => {
    setDrawing(false);
    setDetails(false);
  }, []);
  // An empty montage (⌘Z took the last element away) has nothing to draw on.
  useEffect(() => {
    if (drawing && !seq.doc.items.length) leaveDraw();
  }, [drawing, seq.doc.items.length, leaveDraw]);

  const look = useMemo(() => studioLook(seq.doc.theme, project), [seq.doc.theme, project]);
  const banners = useMemo(() => bannerInfos(seq.doc, look), [seq.doc, look]);
  useEffect(() => {
    // The preview draws in the fallback font until these arrive.
    for (const info of banners.values()) void bannerFonts(info);
  }, [banners]);
  useEffect(() => {
    // The same for title cards; the crest shows up as soon as it is decoded.
    for (const it of seq.doc.items) {
      if (it.kind === "card" && it.numbers) void numbersAssets(it.numbers, look);
      else if (it.kind === "card" && it.lineup) void lineupAssets(it.lineup, look);
      else if (it.kind === "card" && it.title) void titleAssets(it.title, look);
    }
  }, [seq.doc.items, look]);
  const bannerOf = useCallback((itemId: string) => banners.get(itemId) ?? null, [banners]);
  const toggleBanner = () => {
    const team = look.side === "home" ? project.home_name : project.away_name;
    seq.edit((doc) => setBanner(doc, !doc.banner?.on, team, (id) => eventsById.get(id)?.note ?? ""), { label: "Banner" });
  };

  const add = (list: BinEntry[]) => {
    const clips = list.map((e) => clipFromEvent(e.ev, e.label));
    seq.edit((doc) => addItems(doc, clips), { label: clips.length === 1 ? "Aggiungi clip" : `Aggiungi ${clips.length} clip` });
    if (clips.length > 1) notify(`${clips.length} clip aggiunte in fondo al montaggio`, { subtle: true, action: { label: "Annulla", run: seq.undo } });
  };

  /** A new card goes into the montage and under the playhead, selected: the viewer shows it while it is written. */
  const insertCard = useCallback((card: Item, kind: "title" | "card" | "lineup" | "numbers", label: string) => {
    const at = cardIndex(docRef.current, kind, getTime(), selectedItemId);
    seq.edit((doc) => addItems(doc, [card], at), { label });
    setCardMenu(false);
    setSelectedGraphicId(null);
    setSelectedItemId(card.id);
    setLandOn(card.id);
  }, [seq, getTime, selectedItemId]);

  const addTitle = useCallback(() => {
    const side = look.side;
    const card = newTitleCard({
      team: (side === "home" ? project.home_name : project.away_name) ?? "",
      competition: project.competition, matchDate: project.match_date, credits: rememberedCredits(),
    });
    insertCard(card, "title", "Titolo");
  }, [insertCard, project, look.side]);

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
    insertCard(card, "lineup", "Formazione");
  }, [insertCard, players, lineupOf]);

  /** «Numeri»: the team's last matches up to this one, from ESPN, counted as the report counts them. */
  const [numbersBusy, setNumbersBusy] = useState(false);
  const addNumbers = useCallback(async () => {
    const side = look.side;
    const team = (side === "home" ? project.home_name : project.away_name) ?? "";
    if (!project.espn_league || !team) return;
    setNumbersBusy(true);
    try {
      const form = await api.teamForm(project.espn_league, team, project.match_date ? dayAfter(project.match_date) : undefined);
      if (!form.matches.length) {
        notify(`Nessuna partita giocata di ${form.team} in ${form.league_name}: cartello non aggiunto`);
        return;
      }
      insertCard(newNumbersCard(numbersCard(form.matches, { side, team: form.team || team, competition: form.league_name })), "numbers", "Numeri");
    } catch (e) {
      notify(`Numeri non caricati: ${errorText(e)}`);
    } finally {
      setNumbersBusy(false);
    }
  }, [insertCard, look.side, project]);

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
    seq.edit((doc) => splitAt(doc, t).doc, { label: "Taglia" });
  }, [seq, getTime]);

  const freeze = useCallback(() => {
    const t = getTime();
    let id: string | null = null;
    seq.edit((doc) => {
      const res = insertFreeze(doc, t, 3);
      id = res.freeze;
      return res.doc;
    }, { label: "Fermo immagine" });
    if (id) {
      setSelectedItemId(id);
      setSelectedGraphicId(null);
      // Inside the freeze: what is drawn next is drawn on it, not on the clip before.
      setLandOn(id);
      // A5: a freeze frame is made to be drawn on.
      viewer.current?.pause();
      setDrawing(true);
    }
  }, [seq, getTime]);

  const addCard = useCallback(() => {
    insertCard(newCard(), "card", "Cartello");
  }, [insertCard]);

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

  /** The window of a vertical montage follows the player clicked in the picture, from that moment of the clip. */
  const followPlayer = useCallback(async (itemId: string, pt: { x: number; y: number }) => {
    setPickingCrop(false);
    const place = layout(docRef.current).find((p) => p.item.id === itemId);
    const item = place?.item;
    if (!place || item?.kind !== "clip") return;
    const local = Math.min(itemLength(item) - 0.1, Math.max(0, getTime() - place.start));
    setCropBusy(true);
    setCropStatus("");
    try {
      const res = await api.trackPoints(project.id, item.video_id, { points: [{ idx: 0, x: pt.x, y: pt.y }], start: trackClock(item, local), end: item.src_out });
      const track = res.tracks["0"] ?? [];
      if (!track.length) throw new Error("Giocatore non trovato in quel punto: clicca sui suoi piedi.");
      seq.edit((doc) => updateItem(doc, itemId, { crop: cropFromTrack(track, [], "player", pt.x) }), { label: "Segui il giocatore" });
      setCropStatus([
        res.source === "ai" ? "Seguito con la pre-analisi AI." : "Seguito sul video.",
        res.lost.length ? "Perso a metà: da lì la finestra resta ferma." : "",
        res.clamped ? "Limitato ai primi 30 secondi." : "",
      ].filter(Boolean).join(" "));
    } catch (e) {
      setCropStatus((e as Error).message);
    } finally {
      setCropBusy(false);
    }
  }, [seq, project.id, getTime]);

  /** The window of a vertical montage follows the ball of the pre-analysis. */
  const followBall = useCallback(async (itemId: string) => {
    const item = docRef.current.items.find((it) => it.id === itemId);
    if (item?.kind !== "clip") return;
    setCropBusy(true);
    setCropStatus("");
    try {
      const res = await api.ballPath(project.id, item.video_id, item.src_in, item.src_out);
      if (!res.available) throw new Error("Per seguire il pallone serve la pre-analisi AI di questo video.");
      if (!res.keys.length) throw new Error("La pre-analisi non vede il pallone in questa clip.");
      seq.edit((doc) => updateItem(doc, itemId, { crop: cropFromTrack(res.keys, res.cuts, "ball", item.crop?.x ?? 0.5) }), { label: "Segui il pallone" });
    } catch (e) {
      setCropStatus((e as Error).message);
    } finally {
      setCropBusy(false);
    }
  }, [seq, project.id]);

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
      if (video.ready) seq.edit((doc) => addItems(doc, [clipFromVideo(video)]), { label: "Aggiungi clip esterna" });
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
    const undo = { label: "Annulla", run: seq.undo };
    if (selectedGraphicId) {
      const gone = findGraphic(docRef.current, selectedGraphicId);
      seq.edit((doc) => removeWithGroup(doc, selectedGraphicId), { label: "Elimina grafica" });
      setSelectedGraphicId(null);
      setTrackingId(null);
      if (gone) notify(`Eliminata: ${barLabel(gone.graphic)}`, { subtle: true, action: undo });
    } else if (selectedItemId) {
      const gone = docRef.current.items.find((it) => it.id === selectedItemId);
      seq.edit((doc) => removeItem(doc, selectedItemId), { label: "Togli dal montaggio" });
      setSelectedItemId(null);
      if (gone) notify(`Tolto dal montaggio: ${gone.label || "elemento"}`, { subtle: true, action: undo });
    }
  }, [seq, selectedGraphicId, selectedItemId]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.(".editor-viewer")) setArrowsOn("viewer");
      else if (el?.closest?.(".editor-timeline, .editor-bin")) setArrowsOn("timeline");
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, []);

  /** The selected graphic where it can be pushed with the arrows: on screen under the playhead, and not tied to markers. */
  const nudgeable = useCallback(() => {
    if (!selectedGraphicId || arrowsOn !== "viewer" || tool || trackingId || presenting) return null;
    const found = findGraphic(docRef.current, selectedGraphicId);
    const place = found && layout(docRef.current).find((p) => p.item.id === found.item.id);
    if (!found || !place || !canNudge(found.graphic)) return null;
    const local = getTime() - place.start;
    if (local < 0 || local > place.end - place.start || alphaAt(found.graphic, local) <= 0) return null;
    return { found, local };
  }, [selectedGraphicId, arrowsOn, tool, trackingId, presenting, getTime]);

  const nudge = useCallback((dx: number, dy: number) => {
    const target = nudgeable();
    if (!target) return false;
    const { found, local } = target;
    const scene = sceneOf(found.item.graphics, trackClock(found.item, local), ground.viewOf(found.item), videoTime(found.item, local));
    // Like a drag: from where it is on screen now. Presses in a row are one step of undo.
    seq.edit((doc) => moveGraphic(doc, found.graphic.id, dx, dy, (o) => rebase(o, scene)), { coalesce: `nudge:${found.graphic.id}`, label: "Sposta grafica" });
    return true;
  }, [nudgeable, seq, ground]);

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
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === "KeyI" && drawingRef.current) {
        e.preventDefault();
        setDetails((on) => !on);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || !v) return;
      if (e.code === "KeyD" && !e.shiftKey && !e.repeat) {
        e.preventDefault();
        enterDraw();
        return;
      }
      const letter = toolOfCode(e.code);
      if (letter && !e.repeat) {
        if (!docRef.current.items.length || presenting) return;
        e.preventDefault();
        pickTool(letter, e.shiftKey);
        return;
      }
      const step = (d: number) => {
        e.preventDefault();
        v.pause();
        v.seek(v.time() + d);
      };
      if (e.code.startsWith("Arrow")) {
        // On the picture with a graphic selected the arrows move it; otherwise ← → move the playhead (editor/inspectorModel.ts).
        const action = arrowAction(e.code, e.shiftKey, !!nudgeable());
        if (action?.kind === "nudge") {
          e.preventDefault();
          v.pause();
          nudge(action.dx, action.dy);
        } else if (action?.kind === "seek") step(action.seconds);
        return;
      }
      switch (e.code) {
        case "Space": e.preventDefault(); v.toggle(); break;
        case "Comma": step(-1 / 25); break;
        case "Period": step(1 / 25); break;
        case "KeyS": e.preventDefault(); split(); break;
        case "KeyF": e.preventDefault(); freeze(); break;
        case "KeyP": e.preventDefault(); setPresenting((on) => !on); break;
        case "Delete":
        case "Backspace": e.preventDefault(); deleteSelected(); break;
        case "Escape":
          switch (escapeStep({ drawing: drawingRef.current, details: detailsRef.current, tool: !!tool, presenting, cardMenu, tracking: !!trackingId })) {
            case "present": setPresenting(false); break;
            case "cardMenu": setCardMenu(false); break;
            case "tracking": setTrackingId(null); break;
            case "details": setDetails(false); break;
            case "tool": leaveTool(); break;
            // Out of Disegna: the playhead stays where it is, and so does the selection (the inspector shows it).
            case "leave": leaveDraw(); break;
            case "deselect":
              setSelectedGraphicId(null);
              setSelectedItemId(null);
              break;
          }
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seq, split, freeze, deleteSelected, tool, presenting, trackingId, pickTool, leaveTool, cardMenu, nudge, nudgeable, enterDraw, leaveDraw]);

  // The same from the menu bar and the command palette (Montaggio).
  /** F10a: the freeze under the playhead (or selected) as a PNG, exactly as the frame of the video. */
  const saveStill = async () => {
    const here = freezeHere(placed, getTime(), selectedItemId);
    if (!here) return void notify(stillHint(null));
    await seq.flush();
    const sequence = seq.list?.find((s) => s.id === seq.currentId);
    try {
      const { folder } = await api.exportFolder(project.id);
      await startExport({
        project, items: [here.item], sequence: sequence && { ...sequence, doc: docRef.current }, name: stillName(sequence?.name ?? "", here.number),
        mode: "still", stillAt: here.local, folder, format: normalizeDoc(docRef.current).format, queued: false,
        output: { width: 1920, height: 1080, fps: 25, codec: "h264", quality: "alta", audio: false },
      });
    } catch (e) {
      notify(`Immagine non salvata (${(e as Error).message})`, { tone: "error", ms: 12000 });
    }
  };
  /** F10b: the freeze as a key moment of a report. */
  const openToReport = () => {
    const here = freezeHere(placed, getTime(), selectedItemId);
    if (!here) return void notify(stillHint(null));
    void seq.flush().then(() => setToReport(here));
  };
  useCommands({
    "editor:new": () => void seq.create(`Montaggio ${(seq.list?.length ?? 0) + 1}`),
    "editor:export": () => void openExport(),
    "editor:still": () => void saveStill(),
    "editor:to-report": openToReport,
  }, !!seq.list);
  // The old Export address, the «next step» and the menu ask for the window from outside (lib/exportRequest.ts).
  useExportRequest((request) => void openExport(request.source), !!seq.list);

  useEffect(() => {
    if (!cardMenu) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest?.(".editor-menu")) setCardMenu(false);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [cardMenu]);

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
  /** Where the playhead is in the item of the selected graphic. */
  const localOf = () => {
    if (!found) return null;
    const p = placed.find((x) => x.item.id === found.item.id);
    return p ? getTime() - p.start : null;
  };
  // The prompt stays while the graphic just drawn is selected, is still, and the pre-analysis knows the players there.
  const offer = followOffer && followOffer === selectedGraphicId ? findGraphic(seq.doc, followOffer) : null;
  const offered = offer && keyframeCount(offer.graphic) === 0 && boxesOf(offer.item.id) ? offer : null;
  const itemIndex = selectedItem ? seq.doc.items.indexOf(selectedItem) : -1;

  return (
    <div className={`editor${drawing ? " drawing" : ""}${drawing && details ? " details" : ""}`}>
      <aside className="editor-bin panel">
        <Bin
          entries={entries}
          videos={readyVideos}
          onAdd={add}
          external={external}
          usedExternal={usedExternal}
          onAddExternal={(video) => seq.edit((doc) => addItems(doc, [clipFromVideo(video)]), { label: "Aggiungi clip esterna" })}
          onImportExternal={() => setPicking(true)}
          onRemoveExternal={(video) => {
            void api.deleteVideo(project.id, video.id).then(refreshExternal).catch((e: Error) => setNotice(e.message));
          }}
        />
      </aside>

      <section className="editor-center">
        {notice && <div className="notice error editor-notice" onClick={() => setNotice("")}>{notice}</div>}
        {helping && (
          <Dialog title="Come si usa il montaggio" onClose={() => setHelping(false)}>
            <EditorHelp />
          </Dialog>
        )}
        <div className="editor-toolbar">
          {drawing && (
            <>
              <button id="draw-exit" className="btn sm" onClick={leaveDraw} title="Torna al montaggio con bin, inspector e timeline; la testina resta dov'è (Esc)">
                <Icon icon={X} /> Esci (Esc)
              </button>
              <DrawWhere placed={placed} getTime={getTime} />
            </>
          )}
          <div className="editor-transport">
            <button className="btn sm editor-play" onClick={() => viewer.current?.toggle()} title="Riproduci/pausa (spazio)" aria-label={playing ? "Pausa (spazio)" : "Riproduci (spazio)"} disabled={!total}>
              {playing ? <Icon icon={Pause} /> : <Icon icon={Play} />}
            </button>
            <LiveTime getTime={getTime} total={total} />
          </div>
          <div className="editor-tools" role="toolbar" aria-label="Grafiche">
            {TOOLS.map((t) => {
              const locked = tool === t && toolLocked;
              return (
                <button key={t} id={`tool-${t}`} className={`tool-btn${tool === t ? " on" : ""}${locked ? " locked" : ""}`} aria-pressed={tool === t}
                  aria-label={`${TOOL_NAMES[t].full} (${TOOL_KEYS[t]})${locked ? ", bloccato" : ""}`} aria-keyshortcuts={TOOL_KEYS[t]}
                  // The second click of a double click, or ⇧: the tool stays on.
                  onClick={(e) => pickTool(t, e.shiftKey || e.detail >= 2)}
                  title={locked ? `${TOOL_NAMES[t].full}: resta attivo, Esc per lasciarlo` : toolTitle(t)} disabled={!total}>
                  <ToolIcon type={t} />
                  {locked && <span className="tool-lock" aria-hidden><LockIcon /></span>}
                </button>
              );
            })}
          </div>
          {!total && <span className="muted editor-hint">Aggiungi una clip per disegnare</span>}
          {drawing ? (
            <div className="editor-edit">
              <button className="btn ghost bordered sm icon" onClick={seq.undo} disabled={!seq.canUndo} title={`Annulla${seq.undoLabel ? `: ${seq.undoLabel}` : ""} (⌘Z)`} aria-label={`Annulla${seq.undoLabel ? `: ${seq.undoLabel}` : ""} (⌘Z)`}><Icon icon={Undo2} /></button>
              <button className="btn ghost bordered sm icon" onClick={seq.redo} disabled={!seq.canRedo} title={`Ripeti${seq.redoLabel ? `: ${seq.redoLabel}` : ""} (⇧⌘Z)`} aria-label={`Ripeti${seq.redoLabel ? `: ${seq.redoLabel}` : ""} (⇧⌘Z)`}><Icon icon={Redo2} /></button>
              <button className="btn sm" onClick={freeze} title="Un altro fermo immagine di 3 s alla testina (F)">Fermo immagine</button>
              <StillButtons placed={placed} getTime={getTime} selectedId={selectedItemId} onStill={() => void saveStill()} onReport={openToReport} />
              <button id="draw-details" className={`btn sm${details ? " on" : ""}`} aria-pressed={details} onClick={() => setDetails((on) => !on)} title="Tutte le impostazioni della grafica selezionata, o dell'elemento (⌘I)">
                <Icon icon={Info} /> Dettagli
              </button>
            </div>
          ) : (
          <div className="editor-edit">
            <button id="editor-draw" className="btn sm" onClick={enterDraw} disabled={!total} title="Il video grande con gli strumenti e la barra rapida; Esc per tornare (D)"><Icon icon={PenLine} /> Disegna</button>
            <button className="btn sm" onClick={split} disabled={!total} title="Taglia la clip alla testina (S)">Taglia</button>
            <button className="btn sm" onClick={freeze} disabled={!total} title="Fermo immagine di 3 s alla testina: si apre Disegna (F)">Fermo immagine</button>
            <StillButtons placed={placed} getTime={getTime} selectedId={selectedItemId} onStill={() => void saveStill()} onReport={openToReport} />
            <div className="editor-menu">
              <button id="editor-cards" className={`btn sm${cardMenu ? " on" : ""}`} aria-haspopup="menu" aria-expanded={cardMenu} onClick={() => setCardMenu((on) => !on)}
                title="Titolo d'apertura, cartello vuoto o formazione">Cartello <Icon icon={ChevronDown} /></button>
              {cardMenu && (
                <div className="editor-menu-list" role="menu">
                  <button id="editor-title" role="menuitem" autoFocus onClick={addTitle}>
                    <b>Titolo</b>
                    <span className="muted">Squadra, fase, stemma e autori: in testa al montaggio, o prima della clip selezionata</span>
                  </button>
                  <button id="editor-card" role="menuitem" onClick={addCard}>
                    <b>Cartello vuoto</b>
                    <span className="muted">Una scritta su fondo scuro, prima della clip alla testina</span>
                  </button>
                  <button id="editor-lineup" role="menuitem" onClick={addLineup}>
                    <b>Formazione</b>
                    <span className="muted">{hasRoster
                      ? "Gli undici sul campo, panchina e allenatore, prima della clip alla testina"
                      : "Questa squadra non ha ancora una rosa (si importa in Prepara): undici vuoto da scrivere a mano"}</span>
                  </button>
                  <button id="editor-numbers" role="menuitem" onClick={() => void addNumbers()} disabled={!project.espn_league || numbersBusy}>
                    <b>Numeri</b>
                    <span className="muted">{project.espn_league
                      ? (numbersBusy ? "Carico le partite da ESPN…" : "Ultimi risultati e medie contro gli avversari, da ESPN, come nel report")
                      : "Serve la partita riconosciuta su ESPN (Prepara › Partita e rose)"}</span>
                  </button>
                </div>
              )}
            </div>
            <Select
              id="editor-format"
              className="select sm"
              value={seq.doc.format ?? "16:9"}
              title="Forma del video esportato: orizzontale, verticale per reel e storie, quadrato"
              aria-label="Formato"
              onChange={(value) => seq.edit((doc) => setFormat(doc, value as VideoFormat), { label: "Formato" })}
            >
              {FORMATS.map((f) => <option key={f.id} value={f.id}>{`${f.label} · ${f.hint}`}</option>)}
            </Select>
            {isVertical(seq.doc.format) && (
              <button id="editor-as-output" className={`btn sm${asOutput ? " on" : ""}`} aria-pressed={asOutput} onClick={() => setAsOutput((v) => !v)} title="Mostra solo la parte che esce nel video">
                Come uscirà
              </button>
            )}
            <button id="editor-banner" className={`btn sm${seq.doc.banner?.on ? " on" : ""}`} aria-pressed={!!seq.doc.banner?.on} onClick={toggleBanner} title="Fascia in basso su ogni clip: numero, titolo, descrizione e squadra">Banner</button>
            <button className="btn sm" onClick={() => setPresenting(true)} disabled={!total} title="A tutta finestra, senza maniglie (P)">Presenta</button>
            <button className="btn ghost sm icon" onClick={() => setHelping(true)} title="Come si usa il montaggio" aria-label="Come si usa il montaggio">
              <Icon icon={CircleHelp} />
            </button>
          </div>
          )}
        </div>
        <div className={`editor-viewer${presenting ? " presenting" : ""}`}>
          {linked && !presenting && (
            <div className="editor-banner">
              <span>Far seguire i giocatori a questi pallini? Può richiedere un po' di tempo; nel frattempo puoi continuare a lavorare.</span>
              <button id="link-track" className="btn sm" onClick={() => void autoTrack(linked, true)}>Traccia i giocatori</button>
              <button className="btn sm" onClick={() => setLinked(null)}>Lascia fissi</button>
            </div>
          )}
          {offered && !linked && !trackBusy && !presenting && (
            <div className="editor-banner" id="follow-offer">
              <span>Far seguire il giocatore a questo {GRAPHIC_LABELS[offered.graphic.type].toLowerCase()}? Usa la pre-analisi AI; nel frattempo puoi continuare a lavorare.</span>
              <button id="follow-track" className="btn sm" onClick={() => { setFollowOffer(null); void autoTrack([offered.graphic.id], true); }}>Segui il giocatore</button>
              <button className="btn sm" onClick={() => setFollowOffer(null)}>Lascia fermo</button>
            </div>
          )}
          {trackBusy && !linked && !presenting && <div className="editor-banner"><span>Tracciamento in corso…</span></div>}
          {presenting && <button className="btn sm viewer-exit" onClick={() => setPresenting(false)}>Esci (Esc)</button>}
          <Viewer
            ref={viewer}
            bannerOf={bannerOf}
            look={look}
            format={seq.doc.format}
            asOutput={asOutput}
            onPickPoint={pickingCrop && selectedItem ? (pt) => void followPlayer(selectedItem.id, pt) : undefined}
            placed={placed}
            total={total}
            sources={sources}
            boxesOf={boxesOf}
            frontMaskUrl={frontMaskUrl}
            viewOf={viewOfItem}
            tool={tool}
            toolLocked={toolLocked}
            selectedGraphicId={selectedGraphicId}
            trackingId={trackingId}
            presenting={presenting}
            onToolDone={() => {
              if (!toolLocked) setTool(null);
            }}
            onSelectGraphic={(id) => {
              setSelectedGraphicId(id);
              if (id) setSelectedItemId(null);
              setTrackStatus("");
            }}
            onCreateGraphics={(itemId, list) => {
              seq.edit((doc) => addGraphics(doc, itemId, list), { label: `Disegna ${toolLabelOf(list)}` });
              const onClip = seq.doc.items.find((it) => it.id === itemId)?.kind === "clip";
              setFollowOffer(onClip && list.length === 1 && offersFollow(list[0]) ? list[0].id : null);
            }}
            graphicBar={found && !playing ? (
              <GraphicBar
                graphic={found.graphic}
                item={found.item}
                length={itemLength(found.item)}
                localTime={localOf}
                arrows={arrowsOn === "viewer" && canNudge(found.graphic)}
                trackBusy={trackBusy}
                onGraphic={(patch) => seq.edit((doc) => patchGraphic(doc, found.graphic.id, patch), coalesce(`g:${found.graphic.id}`, patch, "Modifica grafica"))}
                onFollow={() => { setFollowOffer(null); void autoTrack([found.graphic.id], true); }}
                onDelete={deleteSelected}
                onDetails={drawing ? () => setDetails(true) : undefined}
              />
            ) : null}
            onUpdateGraphic={(id, patch) => seq.edit((doc) => updateGraphic(doc, id, patch), { label: "Modifica grafica" })}
            onMoveGraphic={(id, dx, dy, base) => seq.edit((doc) => moveGraphic(doc, id, dx, dy, base), { label: "Sposta grafica" })}
            onDeleteGraphic={(id) => {
              seq.edit((doc) => removeGraphic(doc, id), { label: "Elimina grafica" });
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

      <aside className="editor-inspector panel" aria-label={drawing ? "Dettagli" : undefined}>
        {drawing && (
          <div className="editor-details-head">
            <span className="editor-details-title">Dettagli</span>
            <button className="btn ghost sm icon" onClick={() => setDetails(false)} title="Chiudi (⌘I o Esc)" aria-label="Chiudi i dettagli"><Icon icon={X} /></button>
          </div>
        )}
        <EditorInspector
          reportNote={currentSeq && selectedItem ? <ClipReportNote project={project} seq={currentSeq} doc={seq.doc} itemId={selectedItem.id} reports={clipReports} /> : null}
          empty={!seq.doc.items.length}
          banner={seq.doc.banner}
          bannerInfo={selectedItem ? banners.get(selectedItem.id) ?? null : null}
          look={look}
          theme={seq.doc.theme}
          teams={{ home: project.home_name, away: project.away_name }}
          onTheme={(patch) => seq.edit((doc) => applyTheme(doc, patch, (side) => (side === "home" ? project.home_name : project.away_name), look.side), coalesce("theme", patch, "Logo e colori"))}
          hasRoster={hasRoster}
          onLineup={(lineup, what) => selectedItem && seq.edit((doc) => setLineup(doc, selectedItem.id, lineup), { label: "Modifica formazione", ...(what ? { coalesce: `lineup:${selectedItem.id}:${what}` } : {}) })}
          onLineupReset={() => selectedItem && void resetLineup(selectedItem.id)}
          item={selectedItem}
          graphic={found?.graphic ?? null}
          graphicItem={found?.item ?? null}
          isFirst={itemIndex === 0}
          sourceEvent={selectedItem?.kind === "clip" && selectedItem.event_id ? (eventsById.get(selectedItem.event_id) ?? null) : null}
          stale={!!selectedItem && stale.has(selectedItem.id)}
          localTime={localOf}
          format={seq.doc.format}
          crop={{
            busy: cropBusy,
            status: cropStatus,
            picking: pickingCrop,
            onCrop: (crop: Crop) => selectedItem && seq.edit((doc) => updateItem(doc, selectedItem.id, { crop }), coalesce(`crop:${selectedItem.id}`, { crop }, "Inquadratura")),
            onPickPlayer: () => {
              if (!selectedItem) return;
              const place = placed.find((p) => p.item.id === selectedItem.id);
              const t = getTime();
              if (place && (t < place.start || t >= place.end - 0.1)) viewer.current?.seek(place.start);
              setCropStatus("");
              setPickingCrop((v) => !v);
            },
            onFollowBall: () => selectedItem && void followBall(selectedItem.id),
          }}
          onItem={(patch) => selectedItem && seq.edit((doc) => updateItem(doc, selectedItem.id, patch), coalesce(`item:${selectedItem.id}`, patch, selectedItem.kind === "card" ? "Modifica cartello" : selectedItem.kind === "freeze" ? "Modifica fermo immagine" : "Modifica clip"))}
          onDuration={(seconds) => selectedItem && seq.edit((doc) => setDuration(doc, selectedItem.id, seconds), { label: "Durata" })}
          onSelectGraphic={setSelectedGraphicId}
          onOther={(id, patch) => seq.edit((doc) => updateGraphic(doc, id, patch), coalesce(`g:${id}`, patch, "Modifica grafica"))}
          onOthers={(changes) => seq.edit((doc) => updateGraphics(doc, changes), coalesce(`gs:${changes.map(([id]) => id).join(",")}`, changes[0]?.[1] ?? {}, "Modifica grafiche"))}
          onDeleteOne={(id) => seq.edit((doc) => removeGraphic(doc, id), { label: "Elimina collegamento" })}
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
            leaveTool();
            setTrackingId(id);
          }}
          onAutoTrack={(ids, fromStart) => void autoTrack(ids, fromStart)}
          onTrimTo={(edge, delta) => selectedItem && seq.edit((doc) => trimItem(doc, selectedItem.id, edge, delta, durations.get(selectedItem.video_id) ?? 0))}
          onGraphic={(patch) => selectedGraphicId && seq.edit((doc) => patchGraphic(doc, selectedGraphicId, patch), coalesce(`g:${selectedGraphicId}`, patch, "Modifica grafica"))}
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
            seq.edit((doc) => addGraphic(doc, found.item.id, copy), { label: "Duplica grafica" });
            setSelectedGraphicId(copy.id);
          }}
          onDeleteItem={deleteSelected}
          onDeleteGraphic={deleteSelected}
        />
      </aside>

      <section className="editor-timeline panel">
        <div className="editor-seqbar">
          <Select id="seq-select" className="select seq-select" value={seq.currentId ?? ""} onChange={(value) => seq.select(value)} aria-label="Montaggio">
            {seq.list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          {renaming !== null ? (
            <form className="seq-rename" onSubmit={(e) => { e.preventDefault(); if (renaming.trim()) void seq.rename(renaming.trim()); setRenaming(null); }}>
              <input id="seq-name" className="input" value={renaming} onChange={(e) => setRenaming(e.target.value)} autoFocus onBlur={() => setRenaming(null)} />
            </form>
          ) : (
            <button className="btn ghost bordered sm" onClick={() => setRenaming(current?.name ?? "")}>Rinomina</button>
          )}
          <button className="btn ghost bordered sm" onClick={() => void seq.create(`Montaggio ${seq.list!.length + 1}`)}>Nuovo montaggio</button>
          <span className="seq-spacer" />
          <span className="muted seq-save">{seq.error ? <button className="btn ghost sm danger" onClick={() => void seq.retry()}>Non salvato · Riprova</button> : seq.saving ? "Salvataggio…" : "Salvato"}</span>
          <button className="btn ghost bordered sm" onClick={seq.undo} disabled={!seq.canUndo} title={`Annulla${seq.undoLabel ? `: ${seq.undoLabel}` : ""} (⌘Z)`} aria-label={`Annulla${seq.undoLabel ? `: ${seq.undoLabel}` : ""} (⌘Z)`}><Icon icon={Undo2} /></button>
          <button className="btn ghost bordered sm" onClick={seq.redo} disabled={!seq.canRedo} title={`Ripeti${seq.redoLabel ? `: ${seq.redoLabel}` : ""} (⇧⌘Z)`} aria-label={`Ripeti${seq.redoLabel ? `: ${seq.redoLabel}` : ""} (⇧⌘Z)`}><Icon icon={Redo2} /></button>
          <button
            className="btn sm primary"
            onClick={() => void openExport()}
            disabled={!total && !entries.length}
            title={!total && !entries.length ? "Né clip nel montaggio né tag confermati da esportare" : total ? "Esporta il montaggio o le sue clip (⇧⌘E)" : "Il montaggio è vuoto: si possono esportare le clip dai tag (⇧⌘E)"}
          >
            Esporta…
          </button>
          <span className="seq-divider" aria-hidden />
          <button className="btn ghost bordered sm danger" onClick={() => setConfirmDelete(true)}>Elimina montaggio</button>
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
          onMove={(from, to) => seq.edit((doc) => moveItem(doc, from, to), { label: "Sposta nel montaggio" })}
          onGraphicTime={(id, start, duration) => seq.edit((doc) => patchGraphic(doc, id, { start, duration }), { label: "Tempi della grafica" })}
          onTrim={(id, edge, delta) => {
            const it = seq.doc.items.find((x) => x.id === id);
            if (it) seq.edit((doc) => trimItem(doc, id, edge, delta, durations.get(it.video_id) ?? 0), { label: "Accorcia o allunga" });
          }}
        />
      </section>

      {picking && <FileBrowser title="Clip esterna" onPick={(path) => void importExternal(path)} onClose={() => setPicking(false)} />}

      {exporting && <ExportDialog project={project} source={exporting.source} onClose={() => setExporting(null)} />}
      {toReport && <ToReportDialog project={project} here={toReport} events={events} book={book} onClose={() => setToReport(null)} />}

      {confirmDelete && (
        <ConfirmDialog
          title="Elimina montaggio"
          message={<>Eliminare il montaggio <b>{current?.name}</b>? I tag e i video non vengono toccati.</>}
          confirmLabel="Elimina montaggio"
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

/** «Fermo immagine 2 · 00:02»: where the next drawing goes, kept in step with the playhead (A5). */
/** «Immagine» and «Al report…»: on only with the playhead on a freeze frame (or one selected), followed frame by frame. */
function StillButtons({ placed, getTime, selectedId, onStill, onReport }: {
  placed: PlacedItem[]; getTime: () => number; selectedId: string | null; onStill: () => void; onReport: () => void;
}) {
  const [on, setOn] = useState(() => !!freezeHere(placed, getTime(), selectedId));
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setOn(!!freezeHere(placed, getTime(), selectedId));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [placed, getTime, selectedId]);
  const hint = on ? "" : ` · ${stillHint(null)}`;
  return (
    <>
      <button id="editor-still" className="btn sm icon" onClick={onStill} disabled={!on} aria-label="Salva il fermo come immagine"
        title={`Salva il fermo come immagine PNG, come nel video${hint}`}><Icon icon={ImageDown} /></button>
      <button id="editor-to-report" className="btn sm icon" onClick={onReport} disabled={!on} aria-label="Aggiungi il fermo al report…"
        title={`Aggiungi il fermo al report, con la vista dall'alto nello stesso istante${hint}`}><Icon icon={FilePlus2} /></button>
    </>
  );
}

function DrawWhere({ placed, getTime }: { placed: { item: Item; start: number; end: number }[]; getTime: () => number }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      const t = getTime();
      const i = placed.findIndex((p) => t >= p.start && t < p.end);
      const at = i >= 0 ? placed[i] : placed[placed.length - 1];
      const index = i >= 0 ? i : placed.length - 1;
      const text = drawingWhere(at?.item ?? null, index, at ? Math.min(t, at.end) - at.start : null);
      if (text !== last && el.current) el.current.textContent = last = text;
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [placed, getTime]);
  return <span ref={el} className="draw-where muted" aria-live="off" />;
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

/** What a drawing made, for the tooltip of undo. */
function toolLabelOf(list: Graphic[]): string {
  const last = list[list.length - 1];
  return (last.group ? TOOL_NAMES.link.full : TOOL_NAMES[last.type].full).toLowerCase();
}

function LockIcon() {
  return (
    <svg width="9" height="9" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
      <path d="M3.5 5V3.5a2.5 2.5 0 0 1 5 0V5H9a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1.2 0h2.6V3.5a1.3 1.3 0 0 0-2.6 0z" />
    </svg>
  );
}
