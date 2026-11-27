import { Check } from "lucide-react";
import { Icon } from "../components/Icon";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import "./RecordingBadge.css";

export interface RecordingHandle {
  /** A one-second confirmation of a one-touch code or an event: «Tiro ✓». */
  flash: (text: string) => void;
}

interface Props {
  /** The moment being recorded (null = none): its name as the analysed team reads it, its colour, where it starts. */
  open: { name: string; color: string; start: number } | null;
  getTime: () => number;
}

export const FLASH_MS = 1000;

/** «m:ss» since the moment was opened (never negative: the playhead may have been moved back). */
export function elapsedText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * What the keys did, where the analyst is looking: on the picture, in the top left corner (never over the middle),
 * out of the layout. «● Costruzione bassa 0:07» while a moment is open, a flash for the codes that make a clip.
 */
export const RecordingBadge = forwardRef<RecordingHandle, Props>(function RecordingBadge({ open, getTime }, ref) {
  const [flash, setFlash] = useState<{ text: string; n: number } | null>(null);
  const timer = useRef(0);
  const clock = useRef<HTMLSpanElement>(null);

  useImperativeHandle(ref, () => ({
    flash: (text) => {
      window.clearTimeout(timer.current);
      setFlash((f) => ({ text, n: (f?.n ?? 0) + 1 }));
      timer.current = window.setTimeout(() => setFlash(null), FLASH_MS);
    },
  }), []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const start = open?.start;
  useEffect(() => {
    if (start == null) return;
    let last = "";
    const tick = () => {
      const text = elapsedText(getTime() - start);
      if (text !== last && clock.current) {
        clock.current.textContent = text;
        last = text;
      }
    };
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [start, getTime]);

  if (!open && !flash) return null;
  return (
    <div className="rec" aria-live="polite">
      {open && (
        <div className="rec-open" style={{ borderColor: open.color }}>
          <span className="rec-dot" aria-hidden="true">●</span>
          <span className="rec-name">{open.name}</span>
          <span ref={clock} className="rec-clock mono" />
        </div>
      )}
      {flash && <div key={flash.n} className="rec-flash">{flash.text} <Icon icon={Check} size={14} /></div>}
    </div>
  );
});
