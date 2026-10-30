import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { AiStatus, AnalysisData, AnalysisInfo } from "../api/types";
import { alignHalves, dropBadPositions } from "./ai";

export interface VideoAnalysis {
  ai: AiStatus | null;
  info: AnalysisInfo | null;
  data: AnalysisData | null;
  error: string;
  start: () => Promise<void>;
  setTeamMap: (map: AnalysisInfo["team_map"]) => Promise<void>;
}

const POLL_MS = 1500;

/**
 * AI models, analysis state (polled while it runs) and, when done, the analysis
 * document, with the second half of a whole-match video turned round (see alignHalves).
 */
export function useVideoAnalysis(projectId: string, videoId: string, secondHalf?: number | null): VideoAnalysis {
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [info, setInfo] = useState<AnalysisInfo | null>(null);
  const [raw, setData] = useState<AnalysisData | null>(null);
  const data = useMemo(() => (raw ? alignHalves(raw, secondHalf) : null), [raw, secondHalf]);
  const [error, setError] = useState("");
  const loadedFor = useRef("");
  const [pollKey, setPollKey] = useState(0);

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
        if (next && (next.status === "pending" || next.status === "running")) {
          timer = window.setTimeout(poll, POLL_MS);
        }
      } catch (e) {
        if (alive) setError(e instanceof ApiError ? e.message : String(e));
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
        dropBadPositions(d);
        setData(d);
      })
      .catch((e) => loadedFor.current === key && setError(e instanceof ApiError ? e.message : String(e)));
  }, [projectId, videoId, info]);

  const start = useCallback(async () => {
    setError("");
    try {
      setInfo(await api.startAnalysis(projectId, videoId));
      setPollKey((k) => k + 1);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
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

  return { ai, info, data, error, start, setTeamMap };
}
