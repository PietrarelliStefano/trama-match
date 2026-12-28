/**
 * Exports seen from anywhere in a match: a dot on the Montaggio tab while one runs, and a notice when it ends,
 * whatever page the analyst is on. Reads the shared poller of `lib/jobs.ts` (no requests of its own).
 * A finished export offers «Mostra nel Finder»; a failed one «Apri i lavori» (the centre of the top bar).
 */
import { useEffect } from "react";
import { api } from "../api/client";
import { onJobEnd, openJobsCentre, useJobs } from "../lib/jobs";
import { notify } from "../lib/notify";
import { endNotice } from "./exportProgress";

/** True while an export of this match is being prepared, queued in the engine or running. */
export function useExportWatch(projectId: string | null): boolean {
  const { active } = useJobs(projectId);
  useEffect(() => onJobEnd((job, id) => {
    if (id !== projectId || job.kind !== "export" || job.prepId) return;
    const notice = endNotice(job);
    if (!notice) return;
    // A freeze sent to a report (F10b) leaves no file: it is in the report.
    const action = job.status === "done" && (job.export?.outputs.length ?? 1) > 0
      ? { label: "Mostra nel Finder", run: () => void api.revealExport(id, job.rawId).catch((e: Error) => notify(e.message, { tone: "warn", ms: 12000 })) }
      : job.status === "error" ? { label: "Apri i lavori", run: openJobsCentre } : undefined;
    notify(notice.text, { tone: notice.tone, ms: 10000, ...(action ? { action } : {}) });
  }), [projectId]);
  return active.some((j) => j.kind === "export");
}
