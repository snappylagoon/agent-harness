import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IClockService } from "@agent-harness/kernel";

import { SystemClock } from "@agent-harness/core/Clock";

export class SystemClockService extends Service implements IClockService {
  private readonly clock = new SystemClock();

  constructor(ctx: Context) {
    super(ctx, "clock");
  }

  now(): Date {
    return this.clock.now();
  }

  sleep(seconds: number): Promise<void> {
    return this.clock.sleep(seconds);
  }
}

export default definePlugin({
  name: "clock-system",
  capabilities: [],
  apply(ctx) {
    new SystemClockService(ctx);
  },
});
