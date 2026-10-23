import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { Project } from "../api/types";

/** Loads a project and keeps polling while a video is being prepared. */
export function useProject(projectId: string) {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      setProject(await api.getProject(projectId));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, [projectId]);

  useEffect(() => {
    setProject(null);
    void reload();
  }, [reload]);

  const preparing = project?.videos.some((v) => v.proxy_status === "pending" || v.proxy_status === "running");
  useEffect(() => {
    if (!preparing) return;
    const id = window.setInterval(() => void reload(), 1000);
    return () => window.clearInterval(id);
  }, [preparing, reload]);

  return { project, setProject, error, reload };
}
