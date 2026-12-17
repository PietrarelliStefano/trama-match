import { ArrowLeft, ArrowRight, Keyboard } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { ProjectWork } from "../api/types";
import { JobsIndicator } from "../components/JobsIndicator";
import { TeamMark } from "../components/TeamMark";
import { formatDate } from "../lib/format";
import { commands } from "../lib/commands";
import { onJobEnd, useJobs, type Job } from "../lib/jobs";
import { notify } from "../lib/notify";
import { navigate, PAGES, type Page } from "../lib/router";
import { useCommands } from "../lib/useCommands";
import { BrandMark } from "../components/BrandMark";
import { PageErrorBoundary } from "../components/PageErrorBoundary";
import { nextStep, type NextStep } from "../screens/workStatus";
import { ExportMatchDialog } from "../screens/MatchTransfer";
import { AnalisiPage } from "./pages/AnalisiPage";
import { EditorPage } from "./pages/EditorPage";
import { ExportPage } from "./pages/ExportPage";
import { summaryText } from "./pages/ExternalDataPanel";
import { GaraPage } from "./pages/GaraPage";
import { setGaraTab } from "./pages/garaTabs";
import { requestAnalisiView } from "./pages/analisiView";
import { ReportPage } from "../report/ReportPage";
import { useExportWatch } from "../editor/useExportWatch";
import { useProject } from "./useProject";
import "./Workspace.css";

const PAGE_LABELS: Record<Page, string> = {
  gara: "Gara",
  analisi: "Analisi",
  editor: "Editor",
  export: "Export",
  report: "Report",
};

interface Props {
  projectId: string;
  page: Page;
}

export function Workspace({ projectId, page }: Props) {
  const { project, setProject, error, reload } = useProject(projectId);
  const go = (p: Page) => navigate({ screen: "project", projectId, page: p });
  // The same pages from the menu bar (Vai).
  // «Esporta la gara…» (F8) of the open match: menu File and palette.
  const [exportingMatch, setExportingMatch] = useState(false);
  useCommands({ "go:gara": () => go("gara"), "go:analisi": () => go("analisi"), "go:editor": () => go("editor"), "go:export": () => go("export"), "go:report": () => go("report"), "projects:export": () => setExportingMatch(true) });

  // ⌘1…⌘5 switch page. (⇧ + digit is taken by opponent events in Analisi.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || document.querySelector(".scrim")) return;
      const index = Number(e.code.replace("Digit", "")) - 1;
      const target = e.code.startsWith("Digit") ? PAGES[index] : undefined;
      if (target) {
        e.preventDefault();
        navigate({ screen: "project", projectId, page: target });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [projectId]);

  // Background jobs of the match (lib/jobs.ts): the indicator in the bar, and a notice when one ends elsewhere.
  const jobs = useJobs(project ? projectId : null, project?.videos);
  // A dot on the Export tab while an export runs, and a notice when it ends on whatever page (editor/useExportWatch.ts).
  const exporting = useExportWatch(project ? projectId : null, page, go);
  // Bumped when an import ends: the Gara page reads rosters and data again.
  const [dataVersion, setDataVersion] = useState(0);
  const here = useRef(page);
  here.current = page;
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(
    () =>
      onJobEnd((job, id) => {
        if (id !== projectId) return;
        const open = (p: Page, job: Job) => ({ label: `Apri ${PAGE_LABELS[p]}`, run: () => openJob(p, job) });
        if (job.kind === "import") {
          void reloadRef.current();
          setDataVersion((v) => v + 1);
          if (job.status === "done") {
            api.externalJobs(projectId)
              .then((all) => all.find((j) => j.id === job.rawId))
              .catch(() => undefined)
              .then((raw) => notify((raw && summaryText(raw)) || "Importazione finita.", { tone: "ok", ms: 10000, action: here.current === "analisi" ? undefined : open("analisi", job) }));
          } else if (job.status === "error") notify(job.error || "Importazione non riuscita.", { tone: "error", ms: 12000, action: open("gara", job) });
          else notify("Importazione annullata.");
        } else if (job.kind === "analysis" && here.current !== "analisi") {
          if (job.status === "done") notify("Pre-analisi AI finita: puoi fare le proposte.", { tone: "ok", ms: 10000, action: open("analisi", job) });
          else if (job.status === "error") notify(`Pre-analisi AI non riuscita${job.error ? `: ${job.error}` : "."}`, { tone: "error", ms: 12000, action: open("analisi", job) });
        } else if (job.kind === "proxy" && job.status === "error") {
          notify(`Preparazione del video non riuscita${job.error ? `: ${job.error}` : "."}`, { tone: "error", ms: 12000, action: open("gara", job) });
        }
        // Exports: the Export page (and its own app-wide poll) says when one ends.
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId],
  );
  const openJob = (p: Page, job: Job) => {
    if (p === "gara") setGaraTab(job.kind === "import" ? "dati" : "video");
    go(p);
  };

  // The work summary of the match, for the «next step»: read again when the page, the project or the jobs change.
  const [work, setWork] = useState<ProjectWork | undefined>();
  const jobsKey = jobs.jobs.map((j) => `${j.id}:${j.status}`).join(",");
  useEffect(() => {
    if (!project) return;
    let alive = true;
    api.projectWork(projectId).then((w) => alive && setWork(w)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [projectId, project, page, jobsKey]);
  // While an import fills the match, what is missing is about to arrive: no step to suggest yet.
  // In Gara the missing kickoff is already said where it is set: the bar does not repeat it (EM4, one warning per page).
  const suggested = project && !jobs.active.some((j) => j.kind === "import") ? nextStep(work) : null;
  const step = suggested?.key === "kickoff" && page === "gara" ? null : suggested;
  const takeStep = (s: NextStep) => {
    if (s.tab) setGaraTab(s.tab);
    if (s.view) requestAnalisiView(s.view);
    go(s.page);
  };

  return (
    <div className="ws">
      <header className="ws-head">
        <button className="btn ghost sm ws-back" onClick={() => navigate({ screen: "projects" })} title="Torna alle gare" aria-label="Torna alle gare">
          <Icon icon={ArrowLeft} /> <span className="ws-back-text">Gare</span>
        </button>
        <BrandMark size={22} />
        {project && (
          <div className="ws-title" title={[`${project.home_name} – ${project.away_name}`, project.competition, formatDate(project.match_date)].filter(Boolean).join(" · ")}>
            <span className="team">
              <TeamMark color={project.home_color} logo={project.home_logo} size={18} />
              <span className="team-name">{project.home_name}</span>
            </span>
            <span className="muted">–</span>
            <span className="team">
              <TeamMark color={project.away_color} logo={project.away_logo} size={18} />
              <span className="team-name">{project.away_name}</span>
            </span>
            <span className="ws-sub muted">
              {[project.competition, formatDate(project.match_date)].filter(Boolean).join(" · ")}
            </span>
          </div>
        )}
        <nav className="ws-pages" aria-label="Pagine">
          {PAGES.map((p, i) => (
            <button
              key={p}
              className={`ws-tab${p === page ? " active" : ""}`}
              onClick={() => go(p)}
              aria-current={p === page ? "page" : undefined}
              title={`${PAGE_LABELS[p]} (⌘${i + 1})`}
            >
              <PageIcon page={p} />
              <span>{PAGE_LABELS[p]}</span>
              {p === "export" && exporting && <i className="ws-tab-dot" role="status" aria-label="Export in corso" title="Export in corso" />}
            </button>
          ))}
        </nav>
        <div className="ws-tools">
          {step && (
            <button
              className={`ws-next${step.tone ? ` ${step.tone}` : ""}`}
              onClick={() => takeStep(step)}
              title={`Prossimo passo: ${step.title}`}
              aria-label={`Prossimo passo: ${step.label}`}
            >
              <span className="ws-next-eyebrow" aria-hidden>Prossimo passo</span>
              <span className={`ws-next-label${step.tone === "warn" ? " warn-icon" : ""}`}>{step.label}</span>
              <Icon icon={ArrowRight} size={14} />
            </button>
          )}
          {project && <JobsIndicator projectId={projectId} state={jobs} onOpen={openJob} />}
          <button className="btn ghost sm ws-keys" onClick={() => commands.run("app:palette")} title="Cerca un comando o una gara (⌘K)" aria-label="Cerca un comando o una gara">
            <span aria-hidden>⌘K</span>
          </button>
          <button className="btn ghost sm ws-keys" onClick={() => commands.run("help:shortcuts")} title="Scorciatoie da tastiera (?)" aria-label="Scorciatoie da tastiera">
            <Icon icon={Keyboard} />
          </button>
        </div>
      </header>

      <main className="ws-page">
        {error && !project && (
          <div className="ws-center">
            <div className="notice error">{error}</div>
            <button className="btn" onClick={() => navigate({ screen: "projects" })}>
              Torna alle gare
            </button>
          </div>
        )}
        {!project && !error && (
          <div className="ws-center">
            <div className="spinner" />
          </div>
        )}
        {project && exportingMatch && <ExportMatchDialog project={project} onClose={() => setExportingMatch(false)} />}
        {project && (
          <PageErrorBoundary key={`${project.id}/${page}`}>
            {page === "gara" && <GaraPage project={project} onChange={setProject} reload={reload} dataVersion={dataVersion} />}
            {page === "analisi" && <AnalisiPage project={project} onChange={setProject} goToGara={() => go("gara")} />}
            {page === "editor" && <EditorPage project={project} goTo={go} />}
            {page === "export" && <ExportPage project={project} />}
            {page === "report" && <ReportPage project={project} />}
          </PageErrorBoundary>
        )}
      </main>
    </div>
  );
}

function PageIcon({ page }: { page: Page }) {
  const common = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, "aria-hidden": true } as const;
  switch (page) {
    case "gara":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="1.5" />
          <line x1="12" y1="5" x2="12" y2="19" />
          <circle cx="12" cy="12" r="2.5" />
        </svg>
      );
    case "analisi":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="11" rx="1.5" />
          <path d="M10 7.5v4l3.5-2z" fill="currentColor" stroke="none" />
          <line x1="3" y1="19" x2="21" y2="19" />
          <line x1="7" y1="17.5" x2="7" y2="20.5" />
          <line x1="14" y1="17.5" x2="14" y2="20.5" />
        </svg>
      );
    case "editor":
      return (
        <svg {...common}>
          <rect x="3" y="6" width="7" height="5" rx="1" />
          <rect x="12" y="6" width="9" height="5" rx="1" />
          <rect x="3" y="14" width="11" height="5" rx="1" />
          <line x1="17" y1="13" x2="17" y2="20" />
        </svg>
      );
    case "export":
      return (
        <svg {...common}>
          <path d="M12 4v11" />
          <path d="M7.5 10.5 12 15l4.5-4.5" />
          <path d="M4 17v3h16v-3" />
        </svg>
      );
    case "report":
      return (
        <svg {...common}>
          <path d="M6 3h9l4 4v14H6z" />
          <line x1="9" y1="12" x2="16" y2="12" />
          <line x1="9" y1="16" x2="14" y2="16" />
        </svg>
      );
  }
}
