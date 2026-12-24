import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { timerTools } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

export const TimerToolOptionsSchema = z.strictObject({
  timeoutSeconds: z.number().gt(0).optional(),
  prefix: z.string().optional(),
});
export type TimerToolOptions = z.input<typeof TimerToolOptionsSchema>;

interface IStorageSeam {
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-timers reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

export default definePlugin<TimerToolOptions>({
  name: "tools-timers",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const given = TimerToolOptionsSchema.parse(options);
    const open = async (): Promise<LookupUnit> => {
      const uow = await storageOf(ctx).unitOfWork("timers.open");
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = timerTools({ open, policy: liveAccess(ctx), ...(given.timeoutSeconds === undefined ? {} : { timeoutSeconds: given.timeoutSeconds }) });
    for (const runtime of runtimes) {
      await registerRuntime(ctx, runtime, given.prefix);
    }
  },
});
