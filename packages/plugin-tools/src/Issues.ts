import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { issueTools, reviewRequiredFor } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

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
      reviewRequired: async (_projectId, sessionId) => {
        const uow = await storageOf(ctx).unitOfWork("issues.reviewRequired");
        try {
          return await reviewRequiredFor(uow, sessionId);
        } finally {
          await uow.commit();
        }
      },
      ...(given.timeoutSeconds === undefined ? {} : { timeoutSeconds: given.timeoutSeconds }),
    });
    for (const runtime of runtimes) {
      await registerRuntime(ctx, runtime, given.prefix);
    }
  },
});
