import type { Tool } from "./shortcuts";

/** Small pictograms for the drawing tools, also on the bars of the graphics in the timeline. */
export function ToolIcon({ type, size = 20 }: { type: Tool; size?: number }) {
  const p = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (type) {
    case "arrow": return <svg {...p}><path d="M5 19 19 5" /><path d="M11 5h8v8" /></svg>;
    case "curve": return <svg {...p}><path d="M4 18C6 8 14 6 19 8" /><path d="m15 5 4 3-3 4" /></svg>;
    case "line": return <svg {...p}><path d="M4 20 20 4" /></svg>;
    case "disc": return <svg {...p}><circle cx="12" cy="12" r="7.5" /></svg>;
    case "circle": return <svg {...p}><ellipse cx="12" cy="13" rx="8.5" ry="5" fill="currentColor" fillOpacity=".25" /></svg>;
    case "lens": return <svg {...p}><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5M8 10.5h5M10.5 8v5" /></svg>;
    case "link": return <svg {...p}><ellipse cx="6" cy="16" rx="3.5" ry="2" /><ellipse cx="18" cy="8" rx="3.5" ry="2" /><path d="M9 14.5 15 9.5" /></svg>;
    case "spotlight": return <svg {...p}><ellipse cx="12" cy="17" rx="7" ry="3" /><path d="M9 4h6l2 10H7z" opacity=".55" /></svg>;
    case "rect": return <svg {...p}><rect x="4" y="6" width="16" height="12" rx="1" /></svg>;
    case "zone": return <svg {...p}><path d="M4 17 8 6l9 2 3 10z" fill="currentColor" fillOpacity=".25" /></svg>;
    case "freehand": return <svg {...p}><path d="M4 15c3-5 5 3 8-2s4-6 8-1" /></svg>;
    case "text": return <svg {...p}><path d="M5 6h14M12 6v13" /></svg>;
    case "timer": return <svg {...p}><circle cx="12" cy="13" r="7" /><path d="M12 13V9M10 3h4" /></svg>;
  }
}
