/**
 * «Aggiungi il fermo al report…» (F10b): the report (only those whose team plays in this match), the title proposed
 * from the tag under the freeze; then, in the background, the top-down view at the same instant and the freeze itself
 * (16:9, no banner) go to the report as a key moment.
 */
import { useEffect, useState } from "react";
import { topDownSnapshot } from "../ai/TopDownView";
import type { Codebook } from "../analysis/codebook";
import { matchMinute, placeMatchEvents } from "../analysis/derive";
import { api } from "../api/client";
import type { MatchEvent, Project, TagEvent, TeamSide, Video } from "../api/types";
import { Dialog } from "../components/Dialog";
import { Select } from "../components/Select";
import { formatTime } from "../lib/format";
import { notify } from "../lib/notify";
import { startExport } from "./exportRunner";
import type { FreezeHere } from "./still";
import { buildMoment, eligibleReports, fieldFile, fieldView, matchLine, newMomentId, proposedTitle, scoreAt, type Eligible } from "./toReport";

/** What the report's pictures are made at: the freeze always 16:9, the top-down view 1200 px wide. */
export const STILL_OUTPUT = { width: 1600, height: 900, fps: 25, codec: "h264" as const, quality: "alta" as const, audio: false };
const FIELD_WIDTH = 1200;

export function ToReportDialog({ project, here, events, book, onClose }: {
  project: Project;
  here: FreezeHere;
  /** The confirmed tags of the match. */
  events: TagEvent[];
  book: Codebook;
  onClose: () => void;
}) {
  const [list, setList] = useState<Eligible[] | null>(null);
  const [reportId, setReportId] = useState("");
  const [title, setTitle] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const chosen = list?.find((e) => e.report.id === reportId) ?? null;

  useEffect(() => {
    api.listReports()
      .then((all) => {
        const ok = eligibleReports(all, project);
        setList(ok);
        if (ok.length) setReportId(ok[0].report.id);
      })
      .catch((e: Error) => setError(e.message));
  }, [project]);
  // The title follows the report's team until the analyst writes one.
  useEffect(() => {
    if (!chosen || touched) return;
    setTitle(proposedTitle(events, book, chosen.side, here.item.video_id, here.item.at));
  }, [chosen, touched, events, book, here]);

  const team = project.analysis_team || "home";
  const teamName = team === "home" ? project.home_name : project.away_name;
  const newReport = async () => {
    setBusy(true);
    try {
      const doc = await api.createReport({ name: `Report ${teamName}`, team: teamName });
      const item: Eligible = { report: { id: doc.id, name: doc.name, team: doc.team, updated_at: doc.updated_at ?? "" }, side: team };
      setList((l) => [item, ...(l ?? [])]);
      setReportId(doc.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const add = () => {
    if (!chosen) return;
    onClose();
    void sendToReport({ project, here, report: chosen, title });
  };

  return (
    <Dialog
      title="Aggiungi il fermo al report"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Annulla</button>
          <button id="to-report-add" className="btn primary" onClick={add} disabled={!chosen || busy}>Aggiungi al report</button>
        </>
      }
    >
      {error && <p className="notice error">{error}</p>}
      {!list ? <div className="spinner" /> : !list.length ? (
        <div className="field">
          <p className="muted">Nessun report è su {project.home_name} o {project.away_name}. Un report nuovo su {teamName} prende questo fermo come primo momento chiave.</p>
          <div><button className="btn" onClick={() => void newReport()} disabled={busy}>Nuovo report su {teamName}</button></div>
        </div>
      ) : (
        <div className="to-report-fields">
          <label className="field"><span>Report</span>
            <Select value={reportId} onChange={setReportId}
              options={list.map((e) => ({ value: e.report.id, label: `${e.report.name || "Senza nome"} · ${e.report.team}` }))} />
          </label>
          <label className="field"><span>Titolo del momento</span>
            <input id="to-report-title" className="input" value={title} maxLength={120} placeholder="Es. Costruzione bassa"
              onChange={(e) => { setTitle(e.target.value); setTouched(true); }} />
          </label>
          <p className="muted">
            Nel report vanno il fermo con le grafiche (16:9, senza banner) e, se la gara ha la pre-analisi, la vista dall'alto nello stesso istante
            con {chosen ? (chosen.side === "home" ? project.home_name : project.away_name) : "la squadra del report"} che attacca verso destra.
            Osservazione e implicazione si scrivono nel report.
          </p>
        </div>
      )}
    </Dialog>
  );
}

/** Everything after «Aggiungi al report»: closing the window or changing page does not stop it. */
export async function sendToReport({ project, here, report, title }: { project: Project; here: FreezeHere; report: Eligible; title: string }): Promise<void> {
  const reportId = report.report.id;
  const id = newMomentId();
  // A clip from outside the match (Montaggio › Clip esterne) has neither minute nor pre-analysis.
  const video: Video | undefined = project.videos.find((v) => v.id === here.item.video_id);
  const t = here.item.at;
  try {
    let espn: MatchEvent[] | null = null;
    if (project.espn_event) espn = await api.matchEvents(project.id).then((r) => r.events).catch(() => null);
    const placed = espn ? placeMatchEvents(espn, project.videos) : null;
    const field = video ? await topDown(project, video, report.side, t).catch(() => null) : null;
    if (field) await api.putReportFile(reportId, fieldFile(id), field);
    const moment = buildMoment({
      id, project, video: video ?? { id: here.item.video_id, part: "ALTRO", kickoff_offset: null, second_half: null }, t, title,
      score: scoreAt(placed, project.videos, here.item.video_id, t), match: matchLine(project, espn), field: !!field,
    });
    await startExport({
      project, items: [here.item], name: `Momento per «${report.report.name || report.report.team}»`, mode: "still", stillAt: here.local,
      folder: "", output: STILL_OUTPUT, queued: false, report: { report_id: reportId, moment },
    });
  } catch (e) {
    notify(`Momento non aggiunto al report (${(e as Error).message})`, { tone: "error", ms: 12000 });
  }
}

/** The top-down view at `t`, the report's team attacking right, as a JPEG; null without a pre-analysis. */
async function topDown(project: Project, video: Video, side: TeamSide, t: number): Promise<Blob | null> {
  const info = await api.getAnalysis(project.id, video.id);
  if (!info?.has_data) return null;
  const raw = await api.analysisData(project.id, video.id);
  // Both halves the same way round (so no flipFrom), the report's team attacking right.
  const { data, mirror } = fieldView(raw, video.second_half, info.team_map, side);
  const minute = matchMinute(video, t);
  const url = topDownSnapshot({ data, teamMap: info.team_map, project, mirror, flipFrom: null, t, label: minute ? `${minute} · ${formatTime(t)}` : formatTime(t) });
  return jpegOf(url, FIELD_WIDTH);
}

function jpegOf(url: string, width: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.round((img.height * width) / img.width);
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("vista dall'alto non convertita"))), "image/jpeg", 0.88);
    };
    img.onerror = () => reject(new Error("vista dall'alto non disegnata"));
    img.src = url;
  });
}
