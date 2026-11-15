/**
 * The one notice of the whole app: a short message at the bottom of the window, optionally with one action
 * («Annulla»). `notify(text, { action, tone, ms })` from anywhere; `NoticeHost` (components/CommandNotice.tsx),
 * mounted once in the shell, shows the last three.
 */

export type NoticeTone = "info" | "ok" | "warn" | "error";

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface NoticeOptions {
  /** One button beside the text; running it closes the notice. */
  action?: NoticeAction;
  tone?: NoticeTone;
  /** How long it stays (default 6 s; `subtle` ones 2,5 s). */
  ms?: number;
  /**
   * A small confirmation of something the analyst just did: shorter, and it replaces the previous subtle one.
   * Ignored with an `action`: a way back («Annulla») always gets its full time and is not replaced by the next notice.
   */
  subtle?: boolean;
}

export interface Notice {
  id: number;
  text: string;
  tone: NoticeTone;
  action?: NoticeAction;
  subtle: boolean;
  ms: number;
}

export const NOTICE_MS = 6000;
export const SUBTLE_MS = 2500;
export const MAX_NOTICES = 3;

export interface NoticeEnv {
  later: (fn: () => void, ms: number) => number;
  cancel: (timer: number) => void;
}

/** The notices on screen, oldest first: at most `max`, each going away by itself unless held (pointer or focus on it). */
export class NoticeQueue {
  private items: Notice[] = [];
  private timers = new Map<number, number>();
  private held = new Set<number>();
  private listeners = new Set<() => void>();
  private nextId = 1;

  constructor(private env: NoticeEnv, private max = MAX_NOTICES) {}

  push(text: string, options: NoticeOptions = {}): number {
    const subtle = !!options.subtle && !options.action;
    const notice: Notice = {
      id: this.nextId++,
      text,
      tone: options.tone ?? "info",
      action: options.action,
      subtle,
      ms: options.ms ?? (subtle ? SUBTLE_MS : NOTICE_MS),
    };
    // The same text again (a key pressed many times) or another small confirmation: one line, not a pile.
    let rest = this.items.filter((n) => !(n.text === text || (subtle && n.subtle)));
    if (rest.length >= this.max) rest = rest.slice(rest.length - this.max + 1);
    for (const old of this.items) if (!rest.includes(old)) this.forget(old.id);
    this.items = [...rest, notice];
    this.arm(notice);
    this.emit();
    return notice.id;
  }

  dismiss(id: number): void {
    if (!this.items.some((n) => n.id === id)) return;
    this.forget(id);
    this.items = this.items.filter((n) => n.id !== id);
    this.emit();
  }

  /** Runs the action of a notice and closes it. */
  act(id: number): void {
    const notice = this.items.find((n) => n.id === id);
    if (!notice) return;
    this.dismiss(id);
    notice.action?.run();
  }

  /** Pointer or focus on a notice: it stays until released, then gets its full time again. */
  hold(id: number): void {
    if (!this.items.some((n) => n.id === id)) return;
    this.held.add(id);
    this.disarm(id);
  }

  release(id: number): void {
    if (!this.held.delete(id)) return;
    const notice = this.items.find((n) => n.id === id);
    if (notice) this.arm(notice);
  }

  clear(): void {
    for (const n of this.items) this.forget(n.id);
    this.items = [];
    this.emit();
  }

  list = (): Notice[] => this.items;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private arm(notice: Notice): void {
    this.disarm(notice.id);
    this.timers.set(notice.id, this.env.later(() => this.dismiss(notice.id), notice.ms));
  }

  private disarm(id: number): void {
    const timer = this.timers.get(id);
    if (timer !== undefined) this.env.cancel(timer);
    this.timers.delete(id);
  }

  private forget(id: number): void {
    this.disarm(id);
    this.held.delete(id);
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }
}

export const notices = new NoticeQueue({
  later: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
  cancel: (timer) => globalThis.clearTimeout(timer),
});

/** Shows a notice; returns its id (for `dismissNotice`). */
export function notify(text: string, options: NoticeOptions = {}): number {
  return notices.push(text, options);
}

export function dismissNotice(id: number): void {
  notices.dismiss(id);
}
