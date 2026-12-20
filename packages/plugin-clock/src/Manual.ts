import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IClockService } from "@agent-harness/kernel";

import { ManualClock } from "@agent-harness/core/Clock";

export interface IManualClockOptions {
  readonly start?: string;
  readonly timeZone?: string;
}

export class ManualClockService extends Service implements IClockService {
  private readonly clock: ManualClock;

  constructor(ctx: Context, options: IManualClockOptions = {}) {
    super(ctx, "clock");
    this.clock = new ManualClock(options.start === undefined ? undefined : new Date(options.start), options.timeZone);
  }

  get timeZone(): string {
    return this.clock.timeZone;
  }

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

export default definePlugin<IManualClockOptions>({
  name: "clock-manual",
  capabilities: [],
  apply(ctx, options) {
    new ManualClockService(ctx, options);
  },
});
