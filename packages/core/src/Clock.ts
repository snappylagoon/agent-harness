
export interface IClock {
  now(): Date;
  sleep(seconds: number, signal?: AbortSignal): Promise<void>;
  readonly timeZone?: string;
}

export function clockTimeZone(clock: IClock): string {
  return clock.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export type Clock = IClock;

export class SystemClock implements IClock {
  now(): Date {
    return new Date();
  }

  async sleep(seconds: number, signal?: AbortSignal): Promise<void> {
    let remaining = seconds * 1000;
    do {
      signal?.throwIfAborted();
      const delay = Number.isFinite(remaining) ? Math.min(remaining, 2_147_483_647) : remaining;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let abort = (): void => {};
      try {
        await new Promise<void>((resolve, reject) => {
          abort = () => reject(signal?.reason);
          signal?.addEventListener("abort", abort, { once: true });
          timer = setTimeout(resolve, delay);
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
      remaining -= delay;
    } while (remaining > 0);
  }
}

export class ManualClock implements IClock {
  readonly sleeps: number[] = [];

  private current: number;

  readonly timeZone: string;

  constructor(start?: Date, timeZone = "UTC") {
    this.current = (start ?? new Date(Date.UTC(2000, 0, 1))).getTime();
    this.timeZone = timeZone;
  }

  now(): Date {
    return new Date(this.current);
  }

  advance(seconds: number): void {
    this.current += seconds * 1000;
  }

  async sleep(seconds: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    this.sleeps.push(seconds);
    this.advance(seconds);
  }
}

export const systemClock: IClock = new SystemClock();
