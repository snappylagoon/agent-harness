/**
 * Shares one in-flight load between identical concurrent requests and keeps the result for a short time.
 * A failed load is never kept. `invalidate(prefix)` drops the kept results and the in-flight link for keys that start with it,
 * so a write that finishes after a read started is not hidden by that read.
 */
export class Coalescer<T> {
  private readonly slots = new Map<string, { promise: Promise<T>; doneAt: number | null }>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.slots.size;
  }

  async get(key: string, load: () => Promise<T>): Promise<T> {
    const slot = this.slots.get(key);
    if (slot !== undefined && (slot.doneAt === null || this.now() - slot.doneAt < this.ttlMs)) return await slot.promise;
    const entry: { promise: Promise<T>; doneAt: number | null } = { promise: undefined as unknown as Promise<T>, doneAt: null };
    entry.promise = load().then(
      (value) => {
        if (this.slots.get(key) === entry) entry.doneAt = this.now();
        return value;
      },
      (error: unknown) => {
        if (this.slots.get(key) === entry) this.slots.delete(key);
        throw error;
      },
    );
    this.slots.set(key, entry);
    return await entry.promise;
  }

  invalidate(prefix = ""): void {
    for (const key of [...this.slots.keys()]) if (key.startsWith(prefix)) this.slots.delete(key);
  }
}
