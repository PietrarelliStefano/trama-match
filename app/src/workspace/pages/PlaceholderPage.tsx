import type { ReactNode } from "react";

export function PlaceholderPage({ title, phase, children }: { title: string; phase: string; children: ReactNode }) {
  return (
    <div className="placeholder">
      <span className="badge">In arrivo · {phase}</span>
      <h2>{title}</h2>
      <p className="muted">{children}</p>
    </div>
  );
}
