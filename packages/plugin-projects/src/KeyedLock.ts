/**
 * A keyed async lock: tasks of one key run one after another in call order, tasks of different keys run in parallel.
 * The lock is released when a task resolves or throws; the error goes to its own caller only. A key with no waiting
 * task is deleted from the map, so nothing leaks.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  /** The number of keys that are held or waited for. */
  get size(): number {
    return this.tails.size;
  }

  /** True when a task of this key runs or waits. */
  has(key: string): boolean {
    return this.tails.has(key);
  }

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      // the queue of this key is empty when no later task replaced our tail
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
