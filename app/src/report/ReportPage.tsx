import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Project, ReportDoc, ReportListItem } from "../api/types";
import { newDoc } from "./inputs";
import { copyName, displayName } from "./listing";
import { normalizeDoc } from "./model";
import { ReportEditor } from "./ReportEditor";
import { ReportList } from "./ReportList";
import { ConfirmDialog } from "../components/Dialog";
import { notify } from "../lib/notify";
import { useCommands } from "../lib/useCommands";
import "./Report.css";

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

/** The reports of the match's team, then the editor of one of them (the list comes back with «‹ Report»). */
export function ReportPage({ project }: { project: Project }) {
  const [list, setList] = useState<ReportListItem[]>([]);
  const [current, setCurrent] = useState<ReportDoc | null>(null);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<ReportListItem | null>(null);
  // A report being deleted must not be saved again by its editor going away.
  const deleted = useRef(new Set<string>());
  const team = (project.analysis_team === "away" ? project.away_name : project.home_name) || "";

  const refresh = useCallback(() => api.listReports().then(setList).catch((e) => setError(errorText(e))), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (work: () => Promise<void>) => {
    setError("");
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const create = () => run(async () => {
    setCurrent(normalizeDoc(await api.createReport(newDoc(project))));
    void refresh();
  });
  // From the menu too; with a report open, the new one takes its place (the open one is saved as it goes away).
  useCommands({ "report:new": () => void create() });
  const open = (id: string) => run(async () => setCurrent(normalizeDoc(await api.getReport(id))));
  const rename = (id: string, name: string) => run(async () => {
    await api.saveReport({ ...(await api.getReport(id)), name });
    await refresh();
  });
  const duplicate = (r: ReportListItem) => run(async () => {
    const { id: _id, ...doc } = await api.getReport(r.id);
    const name = copyName(displayName(r), list.map(displayName));
    await api.createReport({ ...doc, name });
    await refresh();
    notify(`Duplicato: «${name}»`, { tone: "ok", subtle: true });
  });
  const remove = async (id: string) => {
    deleted.current.add(id);
    if (current?.id === id) setCurrent(null);
    await api.deleteReport(id).catch((e) => setError(errorText(e)));
    void refresh();
  };

  return (
    <div className="report">
      {current ? (
        <ReportEditor
          key={current.id} initial={current} project={project} onSaved={() => void refresh()} isDeleted={(id) => deleted.current.has(id)}
          onBack={() => { setCurrent(null); setTimeout(() => void refresh(), 400); }}
        />
      ) : (
        <ReportList list={list} team={team} error={error} onCreate={() => void create()} onOpen={(id) => void open(id)} onRename={(id, name) => void rename(id, name)} onDuplicate={(r) => void duplicate(r)} onRemove={setRemoving} />
      )}
      {removing && (
        <ConfirmDialog
          title="Elimina report"
          message={<>Eliminare il report <b>{displayName(removing)}</b>? Si perdono anche i commenti e le modifiche fatte. Le gare e i tag non vengono toccati.</>}
          confirmLabel="Elimina"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const target = removing;
            setRemoving(null);
            void remove(target.id);
          }}
        />
      )}
    </div>
  );
}
