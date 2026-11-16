/**
 * Exports seen from anywhere in a match: a dot on the Export tab while one runs, and a notice when it ends,
 * whatever page the analyst is on. Reads the shared poller of `lib/jobs.ts` (no requests of its own).
 */
import { useEffect } from "react";
import { onJobEnd, useJobs } from "../lib/jobs";
import { notify } from "../lib/notify";
import type { Page } from "../lib/router";
import { endNotice } from "./exportProgress";

/** True while an export of this match is queued or running. */
export function useExportWatch(projectId: string | null, page: Page, go: (page: Page) => void): boolean {
  const { active } = useJobs(projectId);
  useEffect(() => onJobEnd((job, id) => {
    if (id !== projectId || job.kind !== "export") return;
    const notice = endNotice(job);
    if (!notice) return;
    // From another page, one click leads to the file; on Export the list already shows it.
    notify(notice.text, { tone: notice.tone, ms: 10000, ...(page !== "export" ? { action: { label: "Vai a Export", run: () => go("export") } } : {}) });
  // `go` is made anew at every render of the shell: it only navigates, so the first one is as good.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [projectId, page]);
  return active.some((j) => j.kind === "export");
}
