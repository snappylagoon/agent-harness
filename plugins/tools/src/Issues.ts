import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { Context, ISessionUnitOfWork, LookupUnit } from "@agent-harness/plugin-sdk";

import { getToolBindings, liveAccess, liveTenant, scrubPatterns } from "./HostBindings";
import { registerRuntime } from "./Runtime";

export const IssueToolOptionsSchema = z.strictObject({
  tenant: z.string().min(1).optional(),
  timeoutSeconds: z.number().gt(0).optional(),
  prefix: z.string().optional(),
});
export type IssueToolOptions = z.input<typeof IssueToolOptionsSchema>;

interface IStorageSeam {
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-issues reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

export default definePlugin<IssueToolOptions>({
  name: "tools-issues",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const { issueTools, reviewRequiredFor } = getToolBindings();
    const given = IssueToolOptionsSchema.parse(options);
    const open = async (): Promise<LookupUnit> => {
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork("issues.open");
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = issueTools({
      open,
      tenant: given.tenant === undefined ? liveTenant(ctx) : given.tenant,
      policy: liveAccess(ctx),
      scrub: (text) => scrubPatterns(text).text,
      reviewRequired: async (_projectId, sessionId, uow) => await reviewRequiredFor(uow, sessionId),
      ...(given.timeoutSeconds === undefined ? {} : { timeoutSeconds: given.timeoutSeconds }),
    });
    for (const runtime of runtimes) {
      await registerRuntime(ctx, runtime, given.prefix);
    }
  },
});
