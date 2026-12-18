import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IClockService } from "@agent-harness/kernel";

import { ManualClock } from "@agent-harness/core/Clock";

export interface IManualClockOptions {
  /** The instant it starts at, as an ISO string. Default 2000-01-01T00:00:00Z. */
  readonly start?: string;
  /** The IANA zone whose calendar the turns' day gaps are read in. Default UTC. */
  readonly timeZone?: string;
}

/** The `clock` seam over a clock that only moves when told to: `advance`, or `sleep`, which advances instead of waiting. */
export class ManualClockService extends Service implements IClockService {
  private readonly clock: ManualClock;

  constructor(ctx: Context, options: IManualClockOptions = {}) {
    super(ctx, "clock");
    this.clock = new ManualClock(options.start === undefined ? undefined : new Date(options.start), options.timeZone);
  }

  get timeZone(): string {
    return this.clock.timeZone;
  }

  /** The waits asked of `sleep`, in order. */
  get sleeps(): readonly number[] {
    return this.clock.sleeps;
  }

  now(): Date {
    return this.clock.now();
  }

  advance(seconds: number): void {
    this.clock.advance(seconds);
  }

  sleep(seconds: number): Promise<void> {
    return this.clock.sleep(seconds);
  }
}

/** Plugin `clock-manual`: provides `clock` from a manual clock (tests). */
export default definePlugin<IManualClockOptions>({
  name: "clock-manual",
  capabilities: [],
  apply(ctx, options) {
    new ManualClockService(ctx, options);
  },
});
