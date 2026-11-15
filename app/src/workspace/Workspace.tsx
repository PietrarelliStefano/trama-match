import { useEffect } from "react";
import { TeamMark } from "../components/TeamMark";
import { formatDate } from "../lib/format";
import { commands } from "../lib/commands";
import { navigate, PAGES, type Page } from "../lib/router";
import { useCommands } from "../lib/useCommands";
import { PitchMark } from "../screens/ProjectsScreen";
import { AnalisiPage } from "./pages/AnalisiPage";
import { EditorPage } from "./pages/EditorPage";
import { ExportPage } from "./pages/ExportPage";
import { GaraPage } from "./pages/GaraPage";
import { ReportPage } from "../report/ReportPage";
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
  useCommands({ "go:gara": () => go("gara"), "go:analisi": () => go("analisi"), "go:editor": () => go("editor"), "go:export": () => go("export"), "go:report": () => go("report") });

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

  return (
    <div className="ws">
      <header className="ws-head">
        <button className="btn ghost sm" onClick={() => navigate({ screen: "projects" })} title="Torna alle gare">
          ← Gare
        </button>
        <PitchMark />
        {project && (
          <div className="ws-title">
            <span className="team">
              <TeamMark color={project.home_color} logo={project.home_logo} size={18} />
              {project.home_name}
            </span>
            <span className="muted">–</span>
            <span className="team">
              <TeamMark color={project.away_color} logo={project.away_logo} size={18} />
              {project.away_name}
            </span>
            <span className="ws-sub muted">
              {[project.competition, formatDate(project.match_date)].filter(Boolean).join(" · ")}
            </span>
          </div>
        )}
        <button className="btn ghost sm ws-keys" onClick={() => commands.run("help:shortcuts")} title="Scorciatoie da tastiera (?)" aria-label="Scorciatoie da tastiera">
          <span aria-hidden="true">⌨</span>
        </button>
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
        {project && page === "gara" && <GaraPage project={project} onChange={setProject} reload={reload} />}
        {project && page === "analisi" && <AnalisiPage project={project} onChange={setProject} goToGara={() => go("gara")} />}
        {project && page === "editor" && <EditorPage project={project} goTo={go} />}
        {project && page === "export" && <ExportPage project={project} />}
        {project && page === "report" && <ReportPage project={project} />}
      </main>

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
          </button>
        ))}
      </nav>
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
