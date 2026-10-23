import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { formatTime } from "../lib/format";
import "./VideoPlayer.css";

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4];

export interface PlayerHandle {
  seek: (seconds: number) => void;
  currentTime: () => number;
  duration: () => number;
  play: () => void;
  pause: () => void;
  isPaused: () => boolean;
}

interface VideoPlayerProps {
  src: string | null;
  fps: number;
  /** Keyboard shortcuts on the whole window (disabled while dialogs or forms have focus). */
  shortcuts?: boolean;
  emptyMessage?: string;
  onTimeChange?: (seconds: number) => void;
  /** Shown over the picture (e.g. the clip being played). */
  overlay?: ReactNode;
  onDurationChange?: (seconds: number) => void;
  onPlayingChange?: (playing: boolean) => void;
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

export const VideoPlayer = forwardRef<PlayerHandle, VideoPlayerProps>(function VideoPlayer(
  { src, fps, shortcuts = true, emptyMessage = "Nessun video", onTimeChange, overlay, onDurationChange, onPlayingChange },
  ref,
) {
  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");
  const frame = 1 / (fps || 25);

  const seek = useCallback((seconds: number) => {
    const v = video.current;
    if (!v) return;
    const max = Number.isFinite(v.duration) ? v.duration : seconds;
    v.currentTime = Math.min(Math.max(0, seconds), max);
    setTime(v.currentTime);
  }, []);

  const nudge = useCallback((delta: number) => seek((video.current?.currentTime ?? 0) + delta), [seek]);

  const step = useCallback(
    (frames: number) => {
      video.current?.pause();
      nudge(frames * frame);
    },
    [frame, nudge],
  );

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v || !src) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  }, [src]);

  const changeSpeed = useCallback((dir: 1 | -1) => {
    setSpeed((s) => SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, SPEEDS.indexOf(s) + dir))]);
  }, []);

  useImperativeHandle(ref, () => ({
    seek,
    currentTime: () => video.current?.currentTime ?? 0,
    duration: () => (Number.isFinite(video.current?.duration) ? (video.current?.duration ?? 0) : 0),
    play: () => void video.current?.play().catch(() => undefined),
    pause: () => video.current?.pause(),
    isPaused: () => video.current?.paused ?? true,
  }), [seek]);

  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    setError("");
    setTime(0);
    setDuration(0);
    setPlaying(false);
  }, [src]);

  // Smooth time display while playing (timeupdate fires only ~4 times a second).
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const t = video.current?.currentTime ?? 0;
      setTime(t);
      onTimeChange?.(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, onTimeChange]);

  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector(".scrim")) return;
      const handled = () => e.preventDefault();
      switch (e.code) {
        case "Space": handled(); toggle(); break;
        case "ArrowLeft": handled(); nudge(e.shiftKey ? -10 : -2); break;
        case "ArrowRight": handled(); nudge(e.shiftKey ? 10 : 2); break;
        case "ArrowUp": handled(); changeSpeed(1); break;
        case "ArrowDown": handled(); changeSpeed(-1); break;
        case "Comma": handled(); step(-1); break;
        case "Period": handled(); step(1); break;
        case "KeyJ": handled(); nudge(-5); break;
        case "KeyK": handled(); video.current?.pause(); break;
        case "KeyL":
          handled();
          if (video.current?.paused) toggle();
          else changeSpeed(1);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcuts, toggle, nudge, step, changeSpeed]);

  return (
    <div className="player">
      <div className="player-screen" onClick={toggle}>
        {src ? (
          <video
            ref={video}
            src={src}
            preload="auto"
            muted={muted}
            playsInline
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration);
              onDurationChange?.(e.currentTarget.duration);
              e.currentTarget.playbackRate = speed;
            }}
            onPlay={() => {
              setPlaying(true);
              onPlayingChange?.(true);
            }}
            onPause={() => {
              setPlaying(false);
              onPlayingChange?.(false);
            }}
            onTimeUpdate={(e) => {
              if (!playing) {
                setTime(e.currentTarget.currentTime);
                onTimeChange?.(e.currentTarget.currentTime);
              }
            }}
            onError={() => setError("Questo browser non riesce a riprodurre il video. Usa Chrome o Safari aggiornati.")}
          />
        ) : (
          <div className="player-empty muted">{emptyMessage}</div>
        )}
        {error && <div className="player-error">{error}</div>}
        {overlay}
      </div>

      <input
        className="player-scrub"
        type="range"
        min={0}
        max={duration || 0}
        step={frame}
        value={Math.min(time, duration || 0)}
        onChange={(e) => seek(Number(e.target.value))}
        disabled={!src || !duration}
        aria-label="Posizione nel video"
        style={{ "--pct": `${duration ? (time / duration) * 100 : 0}%` } as CSSProperties}
      />

      <div className="player-bar">
        <div className="player-buttons">
          <button className="btn ghost sm" onClick={() => nudge(-10)} disabled={!src} title="−10 s (⇧←)">−10</button>
          <button className="btn ghost sm" onClick={() => nudge(-2)} disabled={!src} title="−2 s (←)">−2</button>
          <button className="btn ghost sm icon" onClick={() => step(-1)} disabled={!src} title="Fotogramma precedente (,)" aria-label="Fotogramma precedente">◀︎|</button>
          <button className="btn sm player-play" onClick={toggle} disabled={!src} title="Play/pausa (spazio)" aria-label={playing ? "Pausa" : "Play"}>
            {playing ? "❚❚" : "▶"}
          </button>
          <button className="btn ghost sm icon" onClick={() => step(1)} disabled={!src} title="Fotogramma successivo (.)" aria-label="Fotogramma successivo">|▶︎</button>
          <button className="btn ghost sm" onClick={() => nudge(2)} disabled={!src} title="+2 s (→)">+2</button>
          <button className="btn ghost sm" onClick={() => nudge(10)} disabled={!src} title="+10 s (⇧→)">+10</button>
        </div>
        <div className="player-time mono">
          <span>{formatTime(time, fps || 25)}</span>
          <span className="muted"> / {formatTime(duration)}</span>
        </div>
        <div className="player-buttons">
          <select
            id="player-speed"
            className="select player-speed"
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Velocità"
            title="Velocità (↑ ↓)"
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>{String(s).replace(".", ",")}×</option>
            ))}
          </select>
          <button className="btn ghost sm" onClick={() => setMuted((m) => !m)} disabled={!src}>
            {muted ? "Audio off" : "Audio on"}
          </button>
        </div>
      </div>
    </div>
  );
});
