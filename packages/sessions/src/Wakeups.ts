/**
 * `TurnWakeups`: a process telling one of its running turns to look, now, for what was asked of it elsewhere.
 *
 * A running turn learns of a cancel, a steer or a person's answer asked from another process by looking for it in the
 * store, every `SessionEnv.cancelPollSeconds` (the journal's heartbeat). That poll is the floor: nothing asked is ever
 * missed. A host that knows which process holds a turn can do better: it writes the request as before, then pokes the
 * holder (`poke`), whose turn looks at once instead of at its next poll. The request is applied exactly as the poll
 * applies it; the poke only moves the look forward, so a poke that is lost costs one poll, never a request.
 *
 * One per process, given to every unit of work that runs turns (`SessionEnv.wakeups`); the runner takes a turn's event
 * when its heartbeat starts and gives it back when the turn's loop is over.
 */

/** The JS counterpart of `asyncio.Event`: set once, waited on with a timeout, cleared to be used again. */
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

  /** Resolves `true` once the event is set, or `false` when `timeoutSeconds` pass first (or `signal` aborts). */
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

  /** The turn's wakeup: set by `poke`, waited on by its heartbeat. */
  event(turnId: string): WakeupEvent {
    const held = this.events.get(turnId);
    if (held !== undefined) {
      return held;
    }
    const made = new WakeupEvent();
    this.events.set(turnId, made);
    return made;
  }

  /** Tell the turn to look now; whether this process runs it. */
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
