import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { assignmentTalkTools } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

export const DelegateTalkOptionsSchema = z.strictObject({
  timeoutSeconds: z.number().gt(0).optional(),
  prefix: z.string().optional(),
});
export const AgentTalkOptionsSchema = DelegateTalkOptionsSchema;
export type AgentTalkOptions = z.input<typeof AgentTalkOptionsSchema>;
export type DelegateTalkOptions = z.input<typeof DelegateTalkOptionsSchema>;

interface IStorageSeam {
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("delegate-talk reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

export default definePlugin<DelegateTalkOptions>({
  name: "delegate-talk",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const given = DelegateTalkOptionsSchema.parse(options);
    const open = async (label?: string): Promise<LookupUnit> => {
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork(label);
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = assignmentTalkTools({
      open,
      policy: liveAccess(ctx),
      tenant: liveTenant(ctx),
      scrub: (text) => scrubPatterns(text).text,
      ...(given.timeoutSeconds === undefined ? {} : { timeoutSeconds: given.timeoutSeconds }),
    });
    for (const runtime of runtimes) {
      await registerRuntime(ctx, runtime, given.prefix);
    }
  },
});
