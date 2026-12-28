import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { Context, ISessionUnitOfWork, LookupUnit } from "@agent-harness/plugin-sdk";

import { getToolBindings, liveAccess } from "./HostBindings";
import { registerRuntime } from "./Runtime";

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
    const { timerTools } = getToolBindings();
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
