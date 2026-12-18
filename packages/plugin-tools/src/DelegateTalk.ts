import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { delegateTalkTools } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

/**
 * What a plugins file says to mount the three delegate talk tools: `agent_message` (a lead writes to one of its own delegates),
 * `agent_session` (anyone reads a session's state and recent messages, optionally waiting) and `agent_ask_parent` (a delegate asks its lead).
 * The calling session is the one the call runs in and the person is the caller of the call; no call names either. An agent lists
 * the tools in `tools.enabled` to use them. Text that crosses passes the secret scrubber.
 *
 *     - id: delegate-talk
 *       module: ./packages/plugin-tools/src/DelegateTalk.ts
 */
export const DelegateTalkOptionsSchema = z.strictObject({
  /** How long a tool waits for its answer, in seconds (10 by default; `agent_session` adds its own wait). */
  timeoutSeconds: z.number().gt(0).optional(),
  /** Put before each tool's registry id (`agent_message` ...). */
  prefix: z.string().optional(),
});
export type DelegateTalkOptions = z.input<typeof DelegateTalkOptionsSchema>;

/** The storage seam as this plugin uses it: a unit of work, and whether each unit has a connection of its own. */
interface IStorageSeam {
  unitOfWork(): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("delegate-talk reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

/** Plugin `delegate-talk`: the three delegate talk tools, registered once. It reads the storage seam as it is at each call. */
export default definePlugin<DelegateTalkOptions>({
  name: "delegate-talk",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const given = DelegateTalkOptionsSchema.parse(options);
    const open = async (): Promise<LookupUnit> => {
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork();
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = delegateTalkTools({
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
