import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { issueTools, reviewRequiredFor } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

/**
 * What a plugins file says to mount the three issue tools (`issue_read`, `issue_write`, `issue_review`): an
 * agent files and moves the issues of its chat's task board, and the review run of a task gives its verdict (docs/ISSUES.md). The chat and its project are the session the call
 * runs in, the person is the caller of the call, the tenant is the `tenant` seam's (or the option); no call names one. An agent
 * lists the tools in `tools.enabled` to use them. Issue text is untrusted, so every text written and returned passes the secret
 * scrubber (`[secret:detected:<kind>]`).
 *
 *     - id: issues
 *       module: ./packages/plugin-tools/src/Issues.ts
 *       options:
 *         tenant: acme               # left out: the `tenant` seam's (default `default`)
 */
export const IssueToolOptionsSchema = z.strictObject({
  /** The tenant whose issues the tools work on; left out: the `tenant` seam's. */
  tenant: z.string().min(1).optional(),
  /** How long a tool waits for its answer, in seconds (10 by default). */
  timeoutSeconds: z.number().gt(0).optional(),
  /** Put before each tool's registry id (`issue_read` ...). */
  prefix: z.string().optional(),
});
export type IssueToolOptions = z.input<typeof IssueToolOptionsSchema>;

/** The storage seam as this plugin uses it: a unit of work, and whether each unit has a connection of its own. */
interface IStorageSeam {
  unitOfWork(): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-issues reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

/** Plugin `tools-issues`: the three issue tools, registered once. It reads the storage seam as it is at each call. */
export default definePlugin<IssueToolOptions>({
  name: "tools-issues",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const given = IssueToolOptionsSchema.parse(options);
    const open = async (): Promise<LookupUnit> => {
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork();
      // a store that leases a connection per unit needs the write committed; one that shares a unit (a file) must not end the turn's own
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = issueTools({
      open,
      tenant: given.tenant === undefined ? liveTenant(ctx) : given.tenant,
      policy: liveAccess(ctx),
      scrub: (text) => scrubPatterns(text).text,
      // the close refusal follows the chat's setting `delegation.review` (docs/ISSUES.md)
      reviewRequired: async (_projectId, sessionId) => {
        const uow = await storageOf(ctx).unitOfWork();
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
