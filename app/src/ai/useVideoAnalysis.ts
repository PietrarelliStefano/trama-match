import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { notify } from "../lib/notify";
import { positionMessage } from "../lib/nightQueue";
import { navigate } from "../lib/router";
import { api, ApiError } from "../api/client";
import type { AiStatus, AnalysisData, AnalysisInfo } from "../api/types";
import { prepareAnalysis } from "./ai";

export interface VideoAnalysis {
  ai: AiStatus | null;
  info: AnalysisInfo | null;
  data: AnalysisData | null;
  error: string;
  /** The state of the analysis is known and, when it is done, its document has arrived (or failed to). */
  loaded: boolean;
  start: () => Promise<void>;
  setTeamMap: (map: AnalysisInfo["team_map"]) => Promise<void>;
  /** Joins the broken tracks of an analysis made before the relinking existed (a few seconds, in the engine). */
  relink: () => Promise<void>;
  relinking: boolean;
}

const POLL_MS = 1500;
/** About a minute and a half of asking: a whole match takes a few seconds. */
const RELINK_TRIES = 60;

/**
 * AI models, analysis state (polled while it runs) and, when done, the analysis
 * document, cleaned and with the second half of a whole-match video turned round (see prepareAnalysis).
 */
export function useVideoAnalysis(projectId: string, videoId: string, secondHalf?: number | null): VideoAnalysis {
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [info, setInfo] = useState<AnalysisInfo | null>(null);
  const [raw, setData] = useState<AnalysisData | null>(null);
  // dropBadPositions is idempotent, so running it again when only secondHalf changes is harmless.
  const data = useMemo(() => (raw ? prepareAnalysis(raw, secondHalf) : null), [raw, secondHalf]);
  const [error, setError] = useState("");
  const loadedFor = useRef("");
  const [pollKey, setPollKey] = useState(0);
  const [polledFor, setPolledFor] = useState("");

  useEffect(() => {
    api.aiStatus().then(setAi).catch(() => setAi(null));
  }, []);

  useEffect(() => {
    setInfo(null);
    setData(null);
    setError("");
    loadedFor.current = "";
  }, [projectId, videoId]);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await api.getAnalysis(projectId, videoId);
        if (!alive) return;
        setInfo(next);
        setPolledFor(`${projectId}/${videoId}`);
        if (next && (next.status === "pending" || next.status === "running")) {
          timer = window.setTimeout(poll, POLL_MS);
        }
      } catch (e) {
        if (!alive) return;
        setError(e instanceof ApiError ? e.message : String(e));
        setPolledFor(`${projectId}/${videoId}`);
      }
    };
    void poll();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [projectId, videoId, pollKey]);

  // Download the document once per finished analysis.
  useEffect(() => {
    if (!info || info.status !== "done" || !info.has_data) return;
    const key = `${videoId}:${info.finished_at}`;
    if (loadedFor.current === key) return;
    loadedFor.current = key;
    // Not cancelled when `info` changes again (e.g. team map): only a newer key discards it.
    api
      .analysisData(projectId, videoId)
      .then((d) => {
        if (loadedFor.current !== key) return;
        setData(d);
      })
      .catch((e) => loadedFor.current === key && setError(e instanceof ApiError ? e.message : String(e)));
  }, [projectId, videoId, info]);

  const start = useCallback(async () => {
    setError("");
    try {
      const info = await api.startAnalysis(projectId, videoId);
      setInfo(info);
      setPollKey((k) => k + 1);
      // It goes at the end of the night queue (F7): say so when it does not start now.
      if ((info.queue_position ?? 0) > 1) notify(positionMessage(info.queue_position), { action: { label: "Apri le gare", run: () => navigate({ screen: "projects" }) } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }, [projectId, videoId]);

  // Relinking runs in the engine and changes `finished_at` when done: asked again until the summary says so.
  const [relinking, setRelinking] = useState(false);
  const relink = useCallback(async () => {
    setError("");
    setRelinking(true);
    try {
      await api.relinkAnalysis(projectId, videoId);
      for (let i = 0; i < RELINK_TRIES; i++) {
        await new Promise((r) => window.setTimeout(r, POLL_MS));
        const next = await api.getAnalysis(projectId, videoId);
        if (next?.stats.relinked) {
          setInfo(next);
          return;
        }
      }
      setError("Il ricollegamento delle tracce non ha risposto: riprova più tardi.");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setRelinking(false);
    }
  }, [projectId, videoId]);

  const setTeamMap = useCallback(
    async (map: AnalysisInfo["team_map"]) => {
      setInfo((i) => (i ? { ...i, team_map: map } : i));
      try {
        setInfo(await api.setTeamMap(projectId, videoId, map));
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      }
    },
    [projectId, videoId],
  );

  const loaded = polledFor === `${projectId}/${videoId}` && (!!error || !info || info.status !== "done" || !info.has_data || !!raw);
  return { ai, info, data, error, loaded, start, setTeamMap, relink, relinking };
}
