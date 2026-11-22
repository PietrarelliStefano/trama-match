import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Base styles first, so component styles can override them.
import "./styles/global.css";
// Fonts of the banner, drawn on canvas: bundled because the app works offline.
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/barlow-condensed/800.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "./workspace/Workspace.css";
import { App } from "./App";
import { exposeToMenu } from "./lib/commands";
import { moveOldPrefs } from "./lib/oldPrefs";

try {
  moveOldPrefs(localStorage);
} catch {
  // No storage (private window): nothing to move.
}

// The menu bar of the Mac app talks to the page through this.
exposeToMenu();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
