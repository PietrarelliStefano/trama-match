import { dateTimeLabel, shortItalianDate } from "./dates";

const pad = (n: number) => String(n).padStart(2, "0");

/** Video time as H:MM:SS or MM:SS, optionally with frames (MM:SS.ff). */
export function formatTime(seconds: number, fps = 0): string {
  const t = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  let out = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  if (fps > 0) {
    const perSecond = Math.round(fps);
    const frame = Math.floor(t * fps + 1e-6) % perSecond;
    out += `.${pad(frame)}`;
  }
  return out;
}

export function formatDuration(seconds: number): string {
  if (!seconds) return "—";
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${pad(m % 60)} min` : `${m} min`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1).replace(".", ",")} GB`;
}

/** «7 nov 2026»: the date of lists and headers (lib/dates.ts has the rule and the other forms). */
export function formatDate(iso: string): string {
  return shortItalianDate(iso);
}

/** «7 nov 2026, 14:32»: date and time, where the hour matters (exports, jobs). */
export function formatDateTime(iso: string): string {
  return dateTimeLabel(iso);
}

export function resolutionLabel(width: number, height: number): string {
  if (!height) return "";
  if (height >= 2160) return "4K";
  if (height >= 1440) return "1440p";
  if (height >= 1080) return "1080p";
  if (height >= 720) return "720p";
  return `${width}×${height}`;
}
