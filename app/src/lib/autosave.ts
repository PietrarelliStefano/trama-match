/**
 * Delayed saving of a document that is never lost: `change` schedules a save after `delay` ms (the last value wins),
 * `flush` saves at once what is still pending (leaving the page, switching document), and saves run one after the
 * other in the order they were asked, so an older version never lands after a newer one.
 */
export class Autosave<T> {
  private pending: { value: T } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private save: (value: T) => Promise<unknown>,
    private delay: number,
    private onSaved: (value: T) => void = () => undefined,
    private onError: (e: unknown) => void = () => undefined,
  ) {}

  /** Something not yet saved. */
  get dirty(): boolean {
    return this.pending !== null;
  }

  change(value: T): void {
    this.pending = { value };
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delay);
  }

  /** Saves what is pending now (no-op when nothing is). Resolves when every save asked so far is done. */
  flush(): Promise<unknown> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const job = this.pending;
    this.pending = null;
    if (job) {
      this.chain = this.chain
        .then(() => this.save(job.value))
        .then(() => this.onSaved(job.value), (e) => this.onError(e));
    }
    return this.chain;
  }

  /** Forgets what is pending (the document was deleted). */
  discard(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
