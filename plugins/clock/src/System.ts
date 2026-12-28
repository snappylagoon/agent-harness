import { Service, definePlugin, SystemClock } from "@agent-harness/plugin-sdk";
import type { Context, IClockService } from "@agent-harness/plugin-sdk";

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
