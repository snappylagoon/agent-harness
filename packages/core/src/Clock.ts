/**
 * Time as a dependency, so backoff and deadlines are testable.
 *
 * `core/` owns the `Clock` because retry backoff needs it first. `SystemClock.now` is the single place that reads
 * wall-clock time.
 */

/** What the layers may ask of time: the current instant (UTC), and a wait. */
export interface IClock {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  /**
   * The IANA zone whose calendar a "day" is read in (`Europe/Lisbon`); left out: the host's own. A clock that is told one makes a
   * day boundary deterministic for a test.
   */
  readonly timeZone?: string;
}

/** The zone of a clock: the one it names, else the host's. */
export function clockTimeZone(clock: IClock): string {
  return clock.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The Python name of the port. */
export type Clock = IClock;

/** Wall-clock time and a real timer. */
export class SystemClock implements IClock {
  now(): Date {
    // The one permitted wall-clock read in the package.
    return new Date();
  }

  async sleep(seconds: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

/**
 * A clock that only moves when told to. `sleep` advances it instead of waiting. A retry that sleeps three times
 * finishes instantly and leaves `now()` exactly the sum of its waits behind the start.
 */
export class ManualClock implements IClock {
  readonly sleeps: number[] = [];

  private current: number;

  /** `UTC` unless told otherwise, so a test's days do not depend on the machine it runs on. */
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

  async sleep(seconds: number): Promise<void> {
    this.sleeps.push(seconds);
    this.advance(seconds);
  }
}

export const systemClock: IClock = new SystemClock();
