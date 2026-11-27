import { ArrowLeftRight, Redo2, Undo2 } from "lucide-react";
import { Icon } from "../../components/Icon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAnalisiView } from "./analisiView";
import { api } from "../../api/client";
import type { ModelPrinciple } from "../../analysis/clipPrinciples";
import { PART_LABELS, type MatchEvent, type Player, type Project, type TagEvent, type TeamSide } from "../../api/types";
import { buildCodebook, type CodebookSettings, type EventCode, type MomentCode } from "../../analysis/codebook";
import { CodebookEditor } from "../../analysis/CodebookEditor";
import { CodeWindow } from "../../analysis/CodeWindow";
import { matchMinute, placeMatchEvents, teamMatchEvents, possessionNumbers, situationAt, startTime, type PlacedMatchEvent } from "../../analysis/derive";
import type { TimelineMark } from "../../analysis/Timeline";
import { LastTags } from "../../analysis/LastTags";
import { lastTags, localStore, readMode, writeMode, type AnalisiMode } from "../../analysis/reviewList";
import { ExportDialog } from "../../analysis/ExportDialog";
import { groupsFor, Inspector } from "../../analysis/Inspector";
import { other, readEvent } from "../../analysis/perspective";
import { PlayerPicker } from "../../analysis/PlayerPicker";
import { useAnalysisStore } from "../../analysis/store";
import { FLAGS } from "../../analysis/codebook";
import { isConfirmed, keyForCode, openMoment, pressEvent, pressMoment, resize, toggleLabel, type TagContext } from "../../analysis/tagging";
import { Timeline } from "../../analysis/Timeline";
import { VideoPlayer, type PlayerHandle } from "../../components/VideoPlayer";
import { AiPanel, AiSettings, teamColors } from "../../ai/AiPanel";
import { AiViews, MetricsPanel } from "../../ai/MetricsPanel";
import { DetectionOverlay } from "../../ai/DetectionOverlay";
import { HeatmapDialog } from "../../ai/HeatmapDialog";
import { useVideoAnalysis } from "../../ai/useVideoAnalysis";
import { attackDirection, clusterColor } from "../../ai/ai";
import { cssToken } from "../../ai/pitchCanvas";
import { boardFromAction, teamColors as boardTeamColors } from "../../ai/toBoard";
import { TopDownView, topDownSnapshot } from "../../ai/TopDownView";
import { useAnalysisWorker, type ProposerInput } from "../../ai/useProposer";
import { codeOf, type CodeRanking } from "../../ai/patterns";
import { benchmark, benchmarkEspn } from "../../ai/quality";
import { ReviewQueue, type RankScope } from "../../ai/ReviewQueue";
import { applySuggestion, applySuggestions, genericOf, genericWords, refinePhases, type Suggestion } from "../../ai/refinePhases";
import { RankingDialog } from "../../ai/RankingDialog";
import { choiceFromFile, choiceToFile, DEFAULT_CHOICE, type RankingChoice } from "../../ai/rankingSettings";
import { othersMessage } from "../../ai/teamMatches";
import { learnFromChoices, useOtherMatches } from "../../ai/useOtherMatches";
import { PhaseRulesDialog } from "../../ai/PhaseRulesDialog";
import type { PhaseRules } from "../../ai/rules";
import { effectiveRules, emptySettings, readRulesSettings, type RulesSettings } from "../../ai/ruleProfiles";
import { acceptOps, rejectOps, replaceProposalsOps } from "../../ai/review";
import { formatTime } from "../../lib/format";
import { isTyping } from "../../lib/keys";
import { notify } from "../../lib/notify";
import { useCommands } from "../../lib/useCommands";
import { useSeekRequests } from "../../lib/seekRequest";
import { MatchLineups } from "../../analysis/Lineup";
import { RecordingBadge, type RecordingHandle } from "../../analysis/RecordingBadge";
import "../../analysis/Analysis.css";
import "./AnalisiPage.css";

/** Keys of the selected proposal in «Rivedere» (ReviewQueue): they do not tag while a proposal is selected. */
const QUEUE_KEYS = new Set(["KeyA", "KeyE", "KeyX", "ArrowLeft", "ArrowRight", "Enter"]);

interface Props {
  project: Project;
  onChange: (project: Project) => void;
  goToGara: () => void;
}

export function AnalisiPage({ project, onChange, goToGara }: Props) {
  const ready = project.videos.filter((v) => v.ready);
  const [videoId, setVideoId] = useState<string | null>(ready[0]?.id ?? null);
  const video = ready.find((v) => v.id === videoId) ?? ready[0] ?? null;
  const team = project.analysis_team || null;

  if (!video) {
    return (
      <div className="placeholder">
        <h2>Nessun video pronto</h2>
        <p className="muted">Collega il video della partita nella pagina Gara per iniziare l'analisi.</p>
        <button className="btn primary" onClick={goToGara}>Vai a Gara</button>
      </div>
    );
  }

  if (!team) {
    return <TeamChooser project={project} onChange={onChange} />;
  }

  return (
    <Tagger
      key={project.id}
      project={project}
      team={team}
      video={video}
      ready={ready}
      onVideo={setVideoId}
      onChange={onChange}
    />
  );
}

function TeamChooser({ project, onChange }: { project: Project; onChange: (p: Project) => void }) {
  const choose = async (team: TeamSide) => onChange(await api.updateProject(project.id, { analysis_team: team }));
  return (
    <div className="placeholder">
      <h2>Quale squadra analizzi?</h2>
      <p className="muted">
        La pulsantiera e i nomi dei tag seguono la squadra scelta. Ogni tag vale anche per l'altra: puoi cambiare squadra in
        qualsiasi momento senza rifare il lavoro.
      </p>
      <div className="team-choice">
        {(["home", "away"] as const).map((t) => (
          <button key={t} className="team-choice-btn" onClick={() => void choose(t)}>
            <i className="team-dot" style={{ background: t === "home" ? project.home_color : project.away_color }} />
            {t === "home" ? project.home_name : project.away_name}
            <span className="muted">{t === "home" ? "Casa" : "Ospite"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

interface TaggerProps {
  project: Project;
  team: TeamSide;
  video: Project["videos"][number];
  ready: Project["videos"];
  onVideo: (id: string) => void;
  onChange: (p: Project) => void;
}

function Tagger({ project, team, video, ready, onVideo, onChange }: TaggerProps) {
  const player = useRef<PlayerHandle>(null);
  const badge = useRef<RecordingHandle>(null);
  const { store, state } = useAnalysisStore(project.id);
  const [settings, setSettings] = useState<CodebookSettings>({});
  const [players, setPlayers] = useState<Player[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState(0);
  // Two modes for the right column, the last one chosen remembered on this computer: «Taggare» (pulsantiera, last
  // tags, formations) and «Rivedere» (one list of tags and proposals). «Impostazioni AI» opens over either.
  const [mode, setModeState] = useState<AnalisiMode>(() => readMode(localStore()));
  const setMode = useCallback((m: AnalisiMode) => {
    setModeState(m);
    writeMode(localStore(), m);
  }, []);
  const [aiOpen, setAiOpen] = useState(false);
  const chooseMode = useCallback((m: AnalisiMode) => {
    setMode(m);
    setAiOpen(false);
  }, [setMode]);
  // The «next step» of the match can ask for a view (e.g. «Rivedere» when there are proposals waiting).
  useAnalisiView((view) => (view === "ai" ? setAiOpen(true) : chooseMode(view)));
  // Tags made in this session, oldest first: the «Ultimi tag» of «Taggare».
  const recent = useRef<string[]>([]);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"" | "players" | "export" | "editor" | "heatmap" | "rules" | "ranking">("");
  // The weights of the order of importance (and «Usa le mie scelte»), one file per installation like the rules.
  const [rankChoice, setRankChoice] = useState<RankingChoice>(DEFAULT_CHOICE);
  const [rankScope, setRankScope] = useState<RankScope>("match");
  // The rules of the proposals: profiles of the installation (Dati/fasi.json) + this match's choice (project.rules_*).
  // Everything that proposes on this match uses `rules` (effectiveRules), never a profile alone.
  const [ruleSettings, setRuleSettings] = useState<RulesSettings>(emptySettings);
  const rules = useMemo(() => effectiveRules(ruleSettings, project).rules, [ruleSettings, project.rules_profile, project.rules_overrides]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showDetections, setShowDetections] = useState(false);
  const [view, setView] = useState<"video" | "top" | "side">("video");
  const [teamRight, setTeamRight] = useState(false);
  const analysis = useVideoAnalysis(project.id, video.id, video.second_half);
  const [playlist, setPlaylist] = useState<{ items: TagEvent[]; index: number } | null>(null);
  const [duration, setDuration] = useState(video.duration);

  const book = useMemo(() => buildCodebook(settings), [settings]);
  const opponent = other(team);
  const teamNames = { home: project.home_name, away: project.away_name };

  // Game model of the Trama suite, cached by the engine (Gara › Trama): principles on the clip. Offline it is the cache.
  const [model, setModel] = useState<ModelPrinciple[] | null>(null);
  const [tramaLinked, setTramaLinked] = useState(false);
  useEffect(() => {
    let live = true;
    api.tramaModel().then((m) => live && setModel(m.principles ?? null), () => live && setModel(null));
    api.tramaStatus().then((s) => live && setTramaLinked(!!s.linked), () => live && setTramaLinked(false));
    return () => {
      live = false;
    };
  }, []);

  // Goals, cards and substitutions (and shots, for the quality figures) of the ESPN match linked in Gara.
  const [matchEvents, setMatchEvents] = useState<PlacedMatchEvent[]>([]);
  const [rawMatchEvents, setRawMatchEvents] = useState<MatchEvent[]>([]);
  useEffect(() => {
    // Without an ESPN match, FotMob still gives the substitutions.
    const fotmob = !!project.fotmob_event && project.fotmob_event !== "none";
    if (!project.espn_event && !fotmob) return;
    (project.espn_event ? api.matchEvents(project.id) : api.fotmobEvents(project.id))
      .then((r) => {
        setRawMatchEvents(r.events);
        setMatchEvents(placeMatchEvents(r.events, project.videos));
      })
      .catch(() => {
        setRawMatchEvents([]);
        setMatchEvents([]);
      });
  }, [project.id, project.espn_event, project.fotmob_event, project.videos]);
  const marks = useMemo((): TimelineMark[] => {
    const sign: Record<string, [string, string, string]> = {
      gol: ["⚽", "var(--fg)", "Gol"], giallo: ["▮", "var(--card-yellow)", "Ammonizione"], rosso: ["▮", "var(--card-red)", "Espulsione"], cambio: ["⇄", "var(--muted)", "Cambio"],
    };
    return teamMatchEvents(matchEvents, team)
      .filter((e) => e.videoId === video.id)
      .map((e) => {
        const [icon, color, what] = sign[e.kind];
        const who = e.side ? teamNames[e.side] : "";
        return { id: e.id, t: e.t, icon, color, title: `${e.minute} ${what}${who ? ` · ${who}` : ""}${e.players.length ? `: ${e.players.join(", ")}` : ""}` };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchEvents, team, video.id, project.home_name, project.away_name]);
  const colors = useMemo(() => teamColors(project), [project]);

  // Formations and places on the pitch: asked once per match, then they stay in the project.
  const fillLineups = async () => {
    let current = project;
    const apply = (r: { project: Project; players: Player[] }) => {
      current = { ...current, ...r.project };
      setPlayers(r.players);
      onChange(current);
    };
    if (current.espn_event && !current.home_formation && !current.away_formation) {
      // One source failing must not stop the other.
      await api.espnFormations(current.id).then(apply).catch(() => undefined);
    }
    if (!current.fotmob_event && current.match_date) {
      await api.fotmobLineup(current.id).then(apply).catch(() => undefined);
    }
  };
  useEffect(() => {
    api.getCodebook().then((s) => setSettings(s as CodebookSettings)).catch(() => undefined);
    api.getRuleProfiles().then((r) => setRuleSettings(readRulesSettings(r))).catch(() => undefined);
    api.getRankingSettings().then((r) => setRankChoice(choiceFromFile(r))).catch(() => undefined);
    api
      .listPlayers(project.id)
      .then((list) => {
        setPlayers(list);
        return fillLineups();
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  useEffect(() => {
    setDuration(video.duration);
    setSelectedId(null);
    setPlaylist(null);
  }, [video.id, video.duration]);

  // Tags are the confirmed items; AI proposals live in their own queue until accepted.
  const confirmed = useMemo(() => state.events.filter(isConfirmed), [state.events]);
  const videoEvents = useMemo(() => confirmed.filter((e) => e.video_id === video.id), [confirmed, video.id]);
  const proposals = useMemo(
    () => state.events.filter((e) => e.video_id === video.id && e.status === "proposed").sort((a, b) => a.start - b.start),
    [state.events, video.id],
  );
  const open = useMemo(() => openMoment(videoEvents), [videoEvents]);

  // Each video opens where tagging left off, or at kickoff (set in Gara), once its tags and metadata are loaded.
  const [metaFor, setMetaFor] = useState<string | null>(null);
  const positioned = useRef<string | null>(null);
  useEffect(() => {
    if (!state.loaded || metaFor !== video.id || positioned.current === video.id) return;
    positioned.current = video.id;
    const t = startTime(video, videoEvents);
    if (t > 0) player.current?.seek(t);
  }, [state.loaded, metaFor, video, videoEvents]);
  // «Vai al minuto» of the command palette (after the video has been placed, so that it wins).
  useSeekRequests(project.id, video.id, (t) => player.current?.seek(t), onVideo, state.loaded && metaFor === video.id);
  const selected = videoEvents.find((e) => e.id === selectedId) ?? null;
  const possession = useMemo(() => possessionNumbers(videoEvents), [videoEvents]);

  const getTime = useCallback(() => player.current?.currentTime() ?? 0, []);
  const isPlaying = useCallback(() => !(player.current?.isPaused() ?? true), []);
  const ctx = useCallback(
    (): TagContext => ({ videoId: video.id, events: store.events.filter((e) => e.video_id === video.id && isConfirmed(e)), t: getTime(), duration, team }),
    [video.id, store, getTime, duration, team],
  );

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    setActiveGroup(0);
  }, []);

  const remember = useCallback((upsert: TagEvent[]) => {
    const known = new Set(store.events.map((e) => e.id));
    const made = upsert.filter((e) => !known.has(e.id)).map((e) => e.id);
    if (made.length) recent.current = [...recent.current.filter((id) => !made.includes(id)), ...made].slice(-20);
  }, [store]);

  // Tagging never opens the inspector: details are added later, by selecting
  // the tag from the list or the timeline.
  const tagMoment = useCallback(
    (code: MomentCode, shift: boolean) => {
      const res = pressMoment(ctx(), code, shift);
      remember(res.ops.upsert);
      store.apply(res.ops);
      // A one-touch code leaves nothing open to look at: say on the picture that the key was taken.
      const made = code.oneTouch ? res.ops.upsert.find((e) => e.id === res.select) : null;
      if (made) badge.current?.flash(readEvent(made, team, book).name);
    },
    [ctx, store, team, book, remember],
  );

  const tagEvent = useCallback(
    (code: EventCode, shift: boolean) => {
      const res = pressEvent(ctx(), code, shift);
      remember(res.ops.upsert);
      store.apply(res.ops);
      badge.current?.flash(code.kind === "marker" || !shift ? code.name : code.nameOpp);
    },
    [ctx, store, remember],
  );

  const update = useCallback(
    (fn: (ev: TagEvent) => TagEvent) => {
      const ev = store.events.find((e) => e.id === selectedId);
      if (ev) store.apply({ upsert: [fn(ev)], delete: [] });
    },
    [store, selectedId],
  );

  // «Da partita a lavagna»: the action's tracks become a board among the user's boards in Trama Board.
  const openBoard = async (ev: TagEvent) => {
    const data = analysis.data;
    const map = analysis.info?.team_map;
    if (!data || !map) return;
    const reading = readEvent(ev, team, book);
    const minute = matchMinute(video, ev.start);
    const title = `${reading.name}${minute ? ` · ${minute}` : ""}`.slice(0, 200);
    const inks = { light: cssToken("--fg", "#e5e8ec"), dark: cssToken("--accent-ink", "#1d1503") };
    const cluster = (side: TeamSide): 0 | 1 => (map["0"] === side ? 0 : map["1"] === side ? 1 : side === "home" ? 0 : 1);
    const board = boardFromAction({
      data,
      map,
      team,
      start: ev.start,
      end: Math.max(ev.end, ev.start + 3),
      title,
      names: { A: teamNames[team] || "Squadra", B: teamNames[opponent] || "Avversaria" },
      colors: { A: boardTeamColors(clusterColor(data, cluster(team)), inks), B: boardTeamColors(clusterColor(data, cluster(opponent)), inks) },
      tags: (ev.principles ?? []).map((id) => model?.find((p) => p.id === id)?.name).filter((x): x is string => !!x),
      id: crypto.randomUUID(),
      now: new Date().toISOString(),
    });
    if (!board) {
      notify("La pre-analisi vede troppo poco di questa azione per farne una lavagna.", { tone: "warn" });
      return;
    }
    try {
      await api.tramaBoard(title, board);
      notify("Lavagna creata in Trama Board: si apre nel browser.");
    } catch (e) {
      notify((e as Error).message, { tone: "warn" });
    }
  };

  const removeTag = useCallback((id: string) => {
    store.apply({ upsert: [], delete: [id] });
    if (id === selectedId) select(null);
    notify("Tag eliminato", { action: { label: "Annulla", run: () => store.undo() } });
  }, [store, selectedId, select]);
  const remove = useCallback(() => {
    if (selectedId) removeTag(selectedId);
  }, [selectedId, removeTag]);

  const play = useCallback((items: TagEvent[]) => {
    const list = [...items].filter((e) => e.end > e.start).sort((a, b) => a.start - b.start);
    if (!list.length) return;
    setPlaylist({ items: list, index: 0 });
    player.current?.seek(list[0].start);
    player.current?.play();
  }, []);

  // Clip playback: jump to the next clip at the end of each one.
  useEffect(() => {
    if (!playlist) return;
    let raf = 0;
    const tick = () => {
      const t = getTime();
      const clip = playlist.items[playlist.index];
      if (t >= clip.end) {
        const next = playlist.index + 1;
        if (next < playlist.items.length) {
          setPlaylist({ ...playlist, index: next });
          player.current?.seek(playlist.items[next].start);
          return;
        }
        player.current?.pause();
        setPlaylist(null);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playlist, getTime]);

  const selectedReading = useMemo(() => (selected ? readEvent(selected, team, book) : null), [selected, team, book]);
  const groups = useMemo(
    () => (selected && selectedReading ? groupsFor(selected, selectedReading, book) : []),
    [selected, selectedReading, book],
  );

  const proposalSelected = !!proposalId && state.events.some((e) => e.id === proposalId && e.status === "proposed");
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // Keyboard: letters = moments, digits = events, ⌥ + digit = descriptors.
  // Captured on the window so that the pulsantiera keys reach nothing else
  // (browser extensions such as speed controllers also listen to S, D…).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || document.querySelector(".scrim")) return;
      if (e.key === "?") return; // the shortcuts window (App)
      const meta = e.metaKey || e.ctrlKey;
      // ⇧⌘R: «Taggare» ↔ «Rivedere» (in the Mac app the menu item answers first).
      if (meta && e.shiftKey && !e.altKey && e.code === "KeyR") {
        e.preventDefault();
        e.stopPropagation();
        chooseMode(modeRef.current === "tag" ? "review" : "tag");
        return;
      }
      // In «Rivedere» these keys belong to the selected proposal (the list captures them too).
      if (mode === "review" && !aiOpen && proposalSelected && QUEUE_KEYS.has(e.code)) return;
      if (meta && e.code === "KeyZ") {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (meta) return;
      const digit = /^Digit(\d)$/.exec(e.code)?.[1];
      if (e.altKey) {
        if (!selected || !digit) return;
        e.preventDefault();
        if (digit === "9" || digit === "0") {
          const flag = FLAGS[digit === "9" ? 0 : 1];
          update((ev) => toggleLabel(ev, "flag", flag.id, false));
          return;
        }
        const group = groups[activeGroup];
        const value = group?.values[Number(digit) - 1];
        if (group && value) update((ev) => toggleLabel(ev, group.id, value.id, group.exclusive));
        return;
      }
      if (e.code === "Tab" && selected && groups.length) {
        e.preventDefault();
        setActiveGroup((g) => (g + (e.shiftKey ? groups.length - 1 : 1)) % groups.length);
        return;
      }
      if (e.code === "Escape") {
        if (playlist) setPlaylist(null);
        else select(null);
        return;
      }
      if (selected) {
        if (e.code === "Delete" || e.code === "Backspace") {
          e.preventDefault();
          remove();
          return;
        }
        if (e.code === "Enter") {
          e.preventDefault();
          play([selected]);
          return;
        }
        if (e.code === "BracketLeft" || e.code === "BracketRight") {
          e.preventDefault();
          store.apply(resize(ctx(), selected, e.code === "BracketLeft" ? "start" : "end", getTime()));
          return;
        }
        if (e.code === "Slash") {
          e.preventDefault();
          setDialog("players");
          return;
        }
      }
      if (e.repeat) return;
      const key = digit ?? /^Key([A-Z])$/.exec(e.code)?.[1];
      if (!key) return;
      const hit = keyForCode(book, key, e.shiftKey);
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      if (hit.code.kind === "moment") tagMoment(hit.code, hit.shift);
      else tagEvent(hit.code, hit.shift);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [store, book, selected, groups, activeGroup, playlist, update, remove, play, ctx, getTime, select, tagMoment, tagEvent, mode, aiOpen, proposalSelected, chooseMode]);

  const clip = playlist ? playlist.items[playlist.index] : null;

  // AI proposals: made from the pre-analysis (away from the page), reviewed in the queue (each action = one undo step).
  // One object per analysis and names: the rules preview and the proposer keep their worker while it stays the same.
  const teamMap = analysis.info?.team_map;
  const proposalInput = useMemo((): ProposerInput | null => (
    analysis.data && teamMap ? { data: analysis.data, map: teamMap, names: { home: project.home_name, away: project.away_name } } : null
  ), [analysis.data, teamMap, project.home_name, project.away_name]);
  const { propose: proposeAway, rank: rankAway, match: readMatch, metrics: readMetrics } = useAnalysisWorker(proposalInput);
  // Imported proposals (Sportscode) ranked per code from the most to the least important (patterns.ts, in the worker):
  // every imported tag of a code that still has proposals counts, accepted ones too, so the order does not change
  // while the analyst works through the queue. The ranking goes on the tags (ai_score / ai_reason) when accepted.
  const rankInput = useMemo(() => {
    const imported = state.events.filter((e) => e.video_id === video.id && e.origin === "import" && e.status !== "rejected");
    const open = new Set(imported.filter((e) => e.status === "proposed").map((e) => codeOf(e, team)?.key).filter(Boolean));
    const tags = imported.filter((e) => open.has(codeOf(e, team)?.key));
    if (!tags.length) return null;
    const context = state.events.filter((e) => e.video_id === video.id && e.kind === "event" && e.status !== "rejected");
    const key = `${video.id}|${team}|${tags.map((e) => `${e.id}:${e.start}:${e.end}`).sort().join(",")}|${context.map((e) => e.id).sort().join(",")}`;
    return { key, tags, context };
  }, [state.events, video.id, team]);
  // «Ultime gare della squadra»: the other matches only inform patterns and effectiveness; read in the worker, one at a time.
  const rankFile = useMemo(() => choiceToFile(rankChoice), [rankChoice]);
  const others = useOtherMatches(rankScope === "team" && !!rankInput, project, team, rankFile, readMatch, proposalInput, ruleSettings);
  const othersLoading = others.state.status === "loading";
  const rankKey = rankInput ? `${rankInput.key}|${JSON.stringify(rankFile)}|${rankScope}|${others.key}|${JSON.stringify(rules)}` : null;
  const [rankings, setRankings] = useState<{ key: string; list: CodeRanking[] } | null>(null);
  const [rankingNow, setRankingNow] = useState(false);
  const rankRef = useRef(rankInput);
  rankRef.current = rankInput;
  useEffect(() => {
    const req = rankRef.current;
    // While the other matches are being read the order on screen stays: it is redone once, when they are all there.
    // Without a pre-analysis the order comes from the tags' own outcomes (and says so); while one is still being
    // read, wait for it.
    const noAnalysis = analysis.loaded && !analysis.info?.has_data;
    if (!req || !rankKey || (!proposalInput && !noAnalysis) || othersLoading) return;
    let live = true;
    setRankingNow(true);
    rankAway({ videoId: video.id, matchId: project.id, team, tags: req.tags, context: req.context, settings: rankFile, others: others.clips, rules })
      .then((list) => live && setRankings({ key: rankKey, list }))
      .catch(() => live && setRankings(null))
      .finally(() => live && setRankingNow(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rankKey, proposalInput, rankAway, othersLoading, analysis.loaded, analysis.info?.has_data]);
  const currentRankings = rankings && rankings.key === rankKey ? rankings.list : rankings?.list ?? null;
  const [proposing, setProposing] = useState(false);
  const proposeRun = useRef(0);
  const makeProposals = async (withRules: PhaseRules = rules) => {
    if (!proposalInput) return;
    const run = ++proposeRun.current;
    const forVideo = video.id;
    setProposing(true);
    try {
      const fresh = await proposeAway(forVideo, store.events, withRules);
      // A newer request, or another video meanwhile: this result is stale.
      if (run !== proposeRun.current || forVideo !== videoRef.current) return;
      store.apply(replaceProposalsOps(store.events, forVideo, fresh));
      setProposalId(fresh[0]?.id ?? null);
    } catch {
      if (run === proposeRun.current) notify("Non sono riuscito a fare le proposte.");
    } finally {
      if (run === proposeRun.current) setProposing(false);
    }
  };
  const videoRef = useRef(video.id);
  videoRef.current = video.id;
  // With outside data on this video: the AI's events, made without looking at the imported ones, against them.
  const benchmarkImported = async () => {
    const imported = state.events.filter((e) => e.video_id === video.id && e.origin === "import" && e.status === "confirmed");
    const espnHere = matchEvents.filter((e) => e.videoId === video.id);
    if ((!imported.length && !espnHere.length) || !proposalInput) return null;
    const mine = (await proposeAway(video.id, [], rules)).filter((e) => e.kind === "event");
    const rows = benchmark(mine, imported, ["tiro", "cross", "ingresso_area"], book);
    const espnRow = benchmarkEspn(mine, espnHere, video.id);
    return espnRow ? [...rows, espnRow] : rows;
  };
  // Generic phases (imported «Transizione+/-», «Sviluppo»): the sub-phase the tracking suggests, with this match's rules.
  const suggestions = useMemo(() => {
    const out = new Map<string, Suggestion>();
    if (!proposalInput) return out;
    const tags = state.events.filter((e) => e.video_id === video.id && e.status !== "rejected" && genericOf(e));
    for (const s of refinePhases({ data: proposalInput.data, map: proposalInput.map, rules }, tags)) out.set(s.id, s);
    return out;
  }, [proposalInput, state.events, video.id, rules]);
  const suggested = useMemo(() => [...suggestions.values()].filter((s) => s.phase).length, [suggestions]);
  const applySubphases = () => {
    const tags = store.events.filter((e) => e.video_id === video.id && e.status !== "rejected" && genericOf(e));
    const upsert = applySuggestions(tags, suggestions);
    if (!upsert.length) return;
    store.apply({ upsert, delete: [] });
    notify(`Sottofase applicata a ${genericWords(upsert.map((e) => suggestions.get(e.id)?.generic))}`, { action: { label: "Annulla", run: () => store.undo() }, tone: "ok" });
  };
  const acceptProposals = (found: TagEvent[], editAfter = false, plain = false) => {
    if (!found.length) return;
    // Accepting a generic phase gives it the suggested sub-phase («Tieni generica» does not).
    const items = plain ? found : found.map((p) => applySuggestion(p, suggestions.get(p.id)));
    store.apply(acceptOps(store.events.filter((e) => e.video_id === video.id), items));
    reviewed(items.length, "accettata", "accettate");
    if (editAfter && items[0]) {
      setProposalId(null);
      select(items[0].id);
    }
  };
  const rejectProposals = (items: TagEvent[]) => {
    if (!items.length) return;
    store.apply(rejectOps(items));
    reviewed(items.length, "scartata", "scartate");
  };
  // One proposal: a small confirmation. Many at once: how many, with the way back.
  const reviewed = (n: number, one: string, many: string) => {
    const undo = { label: "Annulla", run: () => store.undo() };
    if (n === 1) notify(`Proposta ${one}`, { subtle: true });
    else notify(`${n} proposte ${many}`, { action: undo, tone: "ok" });
  };
  const showProposal = (p: TagEvent | null) => {
    setProposalId(p?.id ?? null);
    if (p) {
      select(null);
      player.current?.seek(p.start);
    }
  };
  const topData = analysis.data && analysis.info ? { data: analysis.data, teamMap: analysis.info.team_map } : null;
  // Optionally turn the pitch so that the analysed team always attacks to the right.
  const mirror = !!topData && teamRight && attackDirection(topData.data, topData.teamMap, team) === "left";
  // Following the picture, the second half of a whole-match video is drawn the other way round.
  const flipFrom = teamRight ? null : video.second_half;
  const snapshot = () => {
    if (!topData) return;
    const t = getTime();
    const minute = matchMinute(video, t);
    const url = topDownSnapshot({ ...topData, project, mirror, flipFrom, t, label: minute ? `${minute} · ${formatTime(t)}` : formatTime(t) });
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.home_name}-${project.away_name}_${formatTime(t).replace(/:/g, "-")}.png`.replace(/\s+/g, "_");
    a.click();
  };
  const switchTeam = async () => onChange(await api.updateProject(project.id, { analysis_team: opponent }));
  // The menu bar (Analisi).
  useCommands({
    "analisi:propose": () => {
      if (analysis.data && analysis.info) {
        chooseMode("review");
        void makeProposals();
      } else {
        setAiOpen(true);
        notify("Serve prima la pre-analisi AI: avviala in «Impostazioni AI».");
      }
    },
    "analisi:mode": () => chooseMode(mode === "tag" ? "review" : "tag"),
    "analisi:ai": () => setAiOpen(true),
    "analisi:rules": () => setDialog("rules"),
    "analisi:team": () => void switchTeam(),
    "analisi:codebook": () => setDialog("editor"),
    "analisi:export": () => (confirmed.length ? setDialog("export") : notify("Non ci sono ancora tag da esportare.")),
  }, state.loaded && analysis.loaded); // a command from another page waits for the tags and the pre-analysis

  // «Rivedere» lists every item of the video; «Taggare» the last five tags under the pulsantiera.
  const reviewEvents = useMemo(() => state.events.filter((e) => e.video_id === video.id), [state.events, video.id]);
  const recentTags = lastTags(videoEvents, recent.current);
  // Formations belong to «Taggare»: in «Rivedere» and in the AI settings the list gets the whole column.
  const showLineups = !(selected && selectedReading) && mode === "tag" && !aiOpen;

  return (
    <div className="analisi">
      <div className="analisi-left">
        <div className="analisi-bar">
          {ready.length > 1 && (
            <div className="part-tabs" role="tablist" aria-label="Parte di gara">
              {ready.map((v) => (
                <button key={v.id} role="tab" aria-selected={v.id === video.id} className={`part-tab${v.id === video.id ? " active" : ""}`} onClick={() => onVideo(v.id)}>
                  {PART_LABELS[v.part]}
                </button>
              ))}
            </div>
          )}
          <button className="team-switch" onClick={switchTeam} title="Cambia squadra analizzata: i tag restano, cambiano i nomi">
            <span className="muted">Analisi per</span>
            <i className="team-dot" style={{ background: team === "home" ? project.home_color : project.away_color }} />
            <b>{teamNames[team]}</b>
            <span className="muted"><Icon icon={ArrowLeftRight} size={14} /></span>
          </button>
          <LiveClock getTime={getTime} video={video} />
          {topData && (
            <div className="view-mode" role="tablist" aria-label="Vista">
              {([["video", "Video"], ["top", "Dall'alto"], ["side", "Affiancati"]] as const).map(([v, label]) => (
                <button key={v} role="tab" aria-selected={view === v} className={view === v ? "active" : ""} onClick={() => setView(v)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {topData && view !== "video" && (
            <button className="btn ghost sm" onClick={snapshot} title="Salva la vista dall'alto di questo istante come immagine PNG">
              Fermo immagine
            </button>
          )}
          <div className="analisi-actions">
            <SaveState saving={state.saving} error={state.error} onRetry={() => store.retry()} />
            <button className="btn ghost sm" onClick={() => store.undo()} disabled={!state.canUndo} title="Annulla (⌘Z)" aria-label="Annulla"><Icon icon={Undo2} /></button>
            <button className="btn ghost sm" onClick={() => store.redo()} disabled={!state.canRedo} title="Ripeti (⇧⌘Z)" aria-label="Ripeti"><Icon icon={Redo2} /></button>
            <button className="btn sm" onClick={() => setDialog("editor")}>Personalizza</button>
            <button className="btn sm" onClick={() => setDialog("export")} disabled={!confirmed.length}>Esporta</button>
          </div>
        </div>
        <div className={`analisi-player${topData && view === "side" ? " side" : ""}`}>
          <VideoPlayer
            ref={player}
            src={api.streamUrl(project.id, video)}
            fps={video.fps}
            onDurationChange={(d) => {
              if (d > 0) setDuration(d);
              setMetaFor(video.id);
            }}
            overlay={
              <>
                {topData && view === "top" && <TopDownView {...topData} colors={colors} mirror={mirror} flipFrom={flipFrom} getTime={getTime} />}
                {showDetections && view !== "top" && analysis.data && analysis.info && (
                  <DetectionOverlay
                    data={analysis.data}
                    teamMap={analysis.info.team_map}
                    colors={colors}
                    aspect={video.width && video.height ? video.width / video.height : 16 / 9}
                    getTime={getTime}
                  />
                )}
                <RecordingBadge
                  ref={badge}
                  open={open ? { name: readEvent(open, team, book).name, color: readEvent(open, team, book).color, start: open.start } : null}
                  getTime={getTime}
                />
                {clip && (
                  <div className="clip-banner" onClick={(e) => e.stopPropagation()}>
                    <span>
                      Clip {playlist!.index + 1}/{playlist!.items.length} · {readEvent(clip, team, book).name}
                    </span>
                    <button className="btn ghost sm" onClick={() => setPlaylist(null)}>Esci (Esc)</button>
                  </div>
                )}
              </>
            }
          />
          {topData && view === "side" && (
            <div className="analisi-pitch">
              <TopDownView {...topData} colors={colors} mirror={mirror} flipFrom={flipFrom} getTime={getTime} />
            </div>
          )}
        </div>
        <div className="analisi-timeline">
          <Timeline
            events={videoEvents}
            team={team}
            book={book}
            duration={duration}
            openId={open?.id ?? null}
            selectedId={selectedId ?? proposalId}
            marks={marks}
            getTime={getTime}
            isPlaying={isPlaying}
            onSelect={(ev) => select(ev?.id ?? null)}
            onSeek={(t) => player.current?.seek(t)}
            onResize={(ev, edge, t) => store.apply(resize(ctx(), ev, edge, t))}
            onPlay={play}
            proposals={proposals}
            onProposal={(p) => {
              chooseMode("review");
              showProposal(p);
            }}
          />
        </div>
      </div>

      <div className={`analisi-side${selected && selectedReading ? " inspecting" : ""}${showLineups ? "" : " no-lineups"}`}>
      <aside className="analisi-right">
        <div className="mode-bar">
          <div className="view-mode mode-switch" role="tablist" aria-label="Modalità della colonna">
            <button role="tab" aria-selected={mode === "tag" && !aiOpen} className={mode === "tag" && !aiOpen ? "active" : ""} onClick={() => chooseMode("tag")} title="Pulsantiera, ultimi tag e formazioni (⇧⌘R per passare all'altra)">
              Taggare
            </button>
            <button role="tab" aria-selected={mode === "review" && !aiOpen} className={mode === "review" && !aiOpen ? "active" : ""} onClick={() => chooseMode("review")} title="Un solo elenco di tag e proposte, con filtri e ordine (⇧⌘R per passare all'altra)">
              Rivedere {proposals.length > 0 && <span className="muted tabular">{proposals.length}</span>}
            </button>
          </div>
          <button className={`btn ghost bordered sm mode-ai${aiOpen ? " on" : ""}`} aria-pressed={aiOpen} onClick={() => setAiOpen((o) => !o)} title="Pre-analisi, metriche di squadra, proposte dell'AI, regole, pesi, qualità, heat map">
            Impostazioni AI{(analysis.info?.status === "pending" || analysis.info?.status === "running") && <span className="muted tabular"> {Math.round(analysis.info.progress * 100)}%</span>}
          </button>
        </div>
        <div className="side-body">
          {!state.loaded ? (
            <div className="ws-center"><div className="spinner" /></div>
          ) : aiOpen ? (
            <AiSettings
              onClose={() => setAiOpen(false)}
              canPropose={!!analysis.data}
              proposing={proposing}
              hasProposals={proposals.some((p) => p.origin !== "import")}
              onPropose={() => {
                chooseMode("review");
                void makeProposals();
              }}
              onRules={() => setDialog("rules")}
              onWeights={() => setDialog("ranking")}
              events={state.events}
              team={team}
              book={book}
              benchmark={benchmarkImported}
            >
              <AiViews
                metrics={proposalInput && (
                  <MetricsPanel source={proposalInput} load={readMetrics} rules={rules} video={video} team={team} names={teamNames} colors={colors} events={matchEvents} getTime={getTime} onSeek={(t) => player.current?.seek(t)} />
                )}
              >
                <AiPanel
                  project={project}
                  analysis={analysis}
                  overlay={showDetections}
                  onOverlay={setShowDetections}
                  teamRight={teamRight}
                  onTeamRight={setTeamRight}
                  teamName={teamNames[team]}
                  onHeatmap={() => setDialog("heatmap")}
                  getTime={getTime}
                  secondHalf={video.second_half}
                />
              </AiViews>
            </AiSettings>
          ) : mode === "review" ? (
            <ReviewQueue
              events={reviewEvents}
              team={team}
              book={book}
              canPropose={!!analysis.data}
              proposing={proposing}
              selectedId={selectedId ?? proposalId}
              onSelect={(ev) => {
                if (!ev) showProposal(null);
                else if (ev.status === "proposed") showProposal(ev);
                else {
                  setProposalId(null);
                  select(ev.id);
                  player.current?.seek(ev.start);
                }
              }}
              onPropose={() => void makeProposals()}
              onSettings={() => setAiOpen(true)}
              onAccept={acceptProposals}
              onReject={rejectProposals}
              onPlay={play}
              rankings={currentRankings}
              ranking={rankingNow}
              scope={rankScope}
              onScope={setRankScope}
              scopeNote={othersMessage(others.state, team === "home" ? project.home_name : project.away_name)}
              scopeLoading={othersLoading}
              video={video}
              suggestions={suggestions}
              suggested={suggested}
              onSuggestions={applySubphases}
              onAcceptPlain={(items) => acceptProposals(items, false, true)}
            />
          ) : (
            <div className="tag-mode">
              <CodeWindow
                book={book}
                open={open}
                team={team}
                teamName={teamNames[team]}
                opponentName={teamNames[opponent]}
                onMoment={tagMoment}
                onEvent={tagEvent}
              />
              <LastTags
                tags={recentTags}
                openId={open?.id ?? null}
                video={video}
                team={team}
                book={book}
                selectedId={selectedId}
                onSelect={(ev) => {
                  setProposalId(null);
                  select(ev.id);
                  player.current?.seek(ev.start);
                }}
                onPlay={(ev) => play([ev])}
                onDelete={(ev) => removeTag(ev.id)}
                onAll={() => chooseMode("review")}
                total={videoEvents.length}
              />
            </div>
          )}
        </div>
        {selected && selectedReading && (
          <div className="side-inspector">
            <Inspector
              ev={selected}
              reading={selectedReading}
              book={book}
              team={team}
              video={video}
              events={videoEvents}
              players={players}
              possession={possession.get(selected.id)}
              situation={situationAt(confirmed, project.videos, video.id, selected.at ?? selected.start)}
              activeGroup={activeGroup}
              onActiveGroup={setActiveGroup}
              onLabel={(g, v, exclusive) => update((ev) => toggleLabel(ev, g, v, exclusive))}
              onZone={(zone) =>
                update((ev) => {
                  const labels = { ...ev.labels };
                  if (zone) labels.zona = zone;
                  else delete labels.zona;
                  return { ...ev, labels };
                })
              }
              onPickPlayers={() => setDialog("players")}
              onRemovePlayer={(id) => update((ev) => ({ ...ev, players: ev.players.filter((p) => p !== id) }))}
              onNote={(id, note) => {
                // The tag the note was typed in, which may no longer be the selected one.
                const ev = store.events.find((e) => e.id === id);
                if (ev && ev.note !== note) store.apply({ upsert: [{ ...ev, note }], delete: [] });
              }}
              onPlay={() => play([selected])}
              onDelete={remove}
              model={model}
              onClipChange={update}
              onBoard={tramaLinked && analysis.data && analysis.info?.team_map ? () => void openBoard(selected) : null}
              onClose={() => select(null)}
            />
          </div>
        )}
      </aside>
      {showLineups && (
        <MatchLineups
          players={players}
          project={project}
          team={team}
          video={video}
          events={rawMatchEvents}
          onFormation={async (side, formation) => onChange(await api.updateProject(project.id, { [`${side}_formation`]: formation }))}
          // Without a pre-analysis: home attacks right in the first half, as in the imported data.
          direction={topData ? attackDirection(topData.data, topData.teamMap, team) : (video.part === "2T") !== (team === "away") ? "left" : "right"}
          secondHalf={flipFrom ?? null}
          teamRight={teamRight}
          getTime={getTime}
        />
      )}
      </div>

      {dialog === "players" && selected && (
        <PlayerPicker
          players={players}
          firstTeam={selected.owner}
          teamNames={teamNames}
          selected={selected.players}
          onToggle={(id) =>
            update((ev) => ({ ...ev, players: ev.players.includes(id) ? ev.players.filter((p) => p !== id) : [...ev.players, id] }))
          }
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "export" && (
        <ExportDialog
          project={project}
          events={confirmed}
          team={team}
          book={book}
          players={players}
          currentVideoId={video.id}
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "heatmap" && analysis.data && analysis.info && (
        <HeatmapDialog
          project={project}
          data={analysis.data}
          info={analysis.info}
          team={team}
          events={confirmed}
          videoId={video.id}
          book={book}
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "rules" && (
        <PhaseRulesDialog
          settings={ruleSettings}
          match={project}
          analysis={proposalInput}
          onSave={async (next, remake) => {
            // Profiles for the installation (each only what differs from the defaults), the choice for this match.
            const settings = JSON.stringify(next.settings) !== JSON.stringify(ruleSettings)
              ? readRulesSettings(await api.saveRuleProfiles(next.settings))
              : ruleSettings;
            setRuleSettings(settings);
            const saved = await api.updateProject(project.id, { rules_profile: next.profile, rules_overrides: next.overrides as Record<string, number | boolean> });
            onChange(saved);
            if (remake) void makeProposals(effectiveRules(settings, saved).rules);
          }}
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "ranking" && (
        <RankingDialog
          choice={rankChoice}
          onSave={async (next) => {
            // Only what differs from the defaults (plus the learned model): no changes is the empty file.
            await api.saveRankingSettings(choiceToFile(next));
            setRankChoice(next);
          }}
          onLearn={(settings, onProgress) => learnFromChoices(readMatch, choiceToFile({ ...rankChoice, settings, useLearned: false }), onProgress, ruleSettings)}
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "editor" && (
        <CodebookEditor
          settings={settings}
          onSave={async (next) => setSettings((await api.saveCodebook(next)) as CodebookSettings)}
          onClose={() => setDialog("")}
        />
      )}
    </div>
  );
}

/** Minute of play and video time, updated while playing without re-rendering the page. */
function LiveClock({ getTime, video }: { getTime: () => number; video: Project["videos"][number] }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      const t = getTime();
      const minute = matchMinute(video, t);
      const text = `${minute ? `${minute} · ` : ""}${formatTime(t)}`;
      if (text !== last && el.current) {
        el.current.textContent = text;
        last = text;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [getTime, video]);
  return (
    <span className="live-clock mono" title={video.kickoff_offset == null ? "Imposta il calcio d'inizio nella pagina Gara per vedere il minuto di gioco" : "Minuto di gioco"}>
      <span ref={el} />
    </span>
  );
}

function SaveState({ saving, error, onRetry }: { saving: boolean; error: string; onRetry: () => void }) {
  if (error)
    return (
      <button className="btn ghost sm save-error" onClick={onRetry} title={error}>
        Non salvato · Riprova
      </button>
    );
  return <span className="muted save-ok">{saving ? "Salvataggio…" : "Salvato"}</span>;
}
