import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The suite's tokens (generated into vendor/trama by the trama repo), then the base styles that use them,
// then component styles that can override both.
import "../../vendor/trama/tokens.css";
import "./styles/global.css";
// Fonts of the banner, drawn on canvas: bundled because the app works offline.
// Identity 3.0 of the suite: Archivo with its width axis for titles (100 %) and figures (62 %).
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/barlow-condensed/800.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
// Monospaced font of the suite (timecodes, numbers).
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "./workspace/Workspace.css";
import { App } from "./App";
import { exposeToMenu } from "./lib/commands";

// The menu bar of the Mac app talks to the page through this.
exposeToMenu();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
