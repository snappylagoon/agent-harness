/** An unbounded async queue: `put` never waits, `get` waits for an item. What `asyncio.Queue` was to the host's inbox. */
export class AsyncQueue<T> {
  private readonly items: T[] = [];

  private readonly waiting: ((item: T) => void)[] = [];

  put(item: T): void {
    const waiter = this.waiting.shift();
    if (waiter !== undefined) {
      waiter(item);
      return;
    }
    this.items.push(item);
  }

  async get(): Promise<T> {
    const item = this.items.shift();
    if (item !== undefined) {
      return item;
    }
    return await new Promise<T>((resolve) => {
      this.waiting.push(resolve);
    });
  }

  get size(): number {
    return this.items.length;
  }
}
