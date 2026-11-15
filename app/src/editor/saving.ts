/** Saves of whole documents, one at a time and in order: the latest document always ends up saved last. */
export class SaveQueue<T> {
  private pending: { id: string; doc: T } | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly put: (id: string, doc: T) => Promise<unknown>,
    /** Told when a save starts and ends, with the error if it failed. */
    public onState: (saving: boolean, error: string) => void = () => undefined,
  ) {}

  /** The document to save next, replacing one not yet sent. */
  set(id: string, doc: T): void {
    this.pending = { id, doc };
  }

  /** Forgets what was not sent yet (the sequence is being deleted). */
  drop(id?: string): void {
    if (!id || this.pending?.id === id) this.pending = null;
  }

  get dirty(): boolean {
    return this.pending !== null;
  }

  /** Sends what is pending after the saves already under way; resolves when all of them are done. */
  flush(): Promise<void> {
    this.chain = this.chain.then(async () => {
      const job = this.pending;
      if (!job) return;
      this.pending = null;
      this.onState(true, "");
      try {
        await this.put(job.id, job.doc);
        this.onState(false, "");
      } catch (e) {
        // Kept for the next try, unless something newer has come in meanwhile.
        this.pending ??= job;
        this.onState(false, `Montaggio non salvato: ${(e as Error).message}`);
      }
    });
    return this.chain;
  }
}

/** Undo history in which close changes of the same thing (a slider dragged, a word typed) are one step. */
export class History<T> {
  past: T[] = [];
  future: T[] = [];
  /** What each step did, in the analyst's words ("" when unnamed): same order as `past` and `future`. */
  private pastLabels: string[] = [];
  private futureLabels: string[] = [];
  private lastKey: string | null = null;
  private lastAt = 0;

  constructor(private readonly limit = 100, private readonly window = 1000) {}

  /** Before a change: `current` is what undo goes back to, unless the change continues the previous one. */
  record(current: T, coalesce?: string, now = Date.now(), label = ""): void {
    const continues = !!coalesce && coalesce === this.lastKey && now - this.lastAt < this.window;
    this.lastKey = coalesce ?? null;
    this.lastAt = now;
    this.future = [];
    this.futureLabels = [];
    if (continues) return;
    this.past.push(current);
    this.pastLabels.push(label);
    if (this.past.length > this.limit) {
      this.past.shift();
      this.pastLabels.shift();
    }
  }

  /** The name of the step undo would take back, if it was given one. */
  get undoLabel(): string {
    return this.pastLabels[this.pastLabels.length - 1] ?? "";
  }

  get redoLabel(): string {
    return this.futureLabels[this.futureLabels.length - 1] ?? "";
  }

  undo(current: T): T | undefined {
    const prev = this.past.pop();
    this.lastKey = null;
    if (prev !== undefined) {
      this.future.push(current);
      this.futureLabels.push(this.pastLabels.pop() ?? "");
    }
    return prev;
  }

  redo(current: T): T | undefined {
    const next = this.future.pop();
    this.lastKey = null;
    if (next !== undefined) {
      this.past.push(current);
      this.pastLabels.push(this.futureLabels.pop() ?? "");
    }
    return next;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.pastLabels = [];
    this.futureLabels = [];
    this.lastKey = null;
  }
}
