
export class WakeupEvent {
  private flag = false;
  private waiters: (() => void)[] = [];

  isSet(): boolean {
    return this.flag;
  }

  set(): void {
    this.flag = true;
    const waiting = this.waiters;
    this.waiters = [];
    for (const wake of waiting) {
      wake();
    }
  }

  clear(): void {
    this.flag = false;
  }

  async wait(timeoutSeconds?: number, signal?: AbortSignal): Promise<boolean> {
    if (this.flag) {
      return true;
    }
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: boolean): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        signal?.removeEventListener("abort", onAbort);
        this.waiters = this.waiters.filter((waiter) => waiter !== onSet);
        resolve(result);
      };
      const onSet = (): void => finish(true);
      const onAbort = (): void => finish(this.flag);
      this.waiters.push(onSet);
      if (timeoutSeconds !== undefined) {
        timer = setTimeout(() => finish(this.flag), timeoutSeconds * 1000);
      }
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

export class TurnWakeups {
  private readonly events = new Map<string, WakeupEvent>();

  event(turnId: string): WakeupEvent {
    const held = this.events.get(turnId);
    if (held !== undefined) {
      return held;
    }
    const made = new WakeupEvent();
    this.events.set(turnId, made);
    return made;
  }

  poke(turnId: string): boolean {
    const event = this.events.get(turnId);
    if (event === undefined) {
      return false;
    }
    event.set();
    return true;
  }

  release(turnId: string): void {
    this.events.delete(turnId);
  }

  holds(turnId: string): boolean {
    return this.events.has(turnId);
  }
}
