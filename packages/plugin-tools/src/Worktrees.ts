import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { worktreeTools } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

/**
 * Plugin `tools-worktrees`: registers `worktree_read` and `worktree_write` so agents can inspect,
 * create, sync, recreate, and clean up git worktrees (task folders) of their chat's project.
 */
export const WorktreeToolOptionsSchema = z.strictObject({
  /** The tenant whose projects the tools work on; left out: the `tenant` seam's. */
  tenant: z.string().min(1).optional(),
  /** Root directory under which project folders live; left out: `$AGENT_HARNESS_PROJECTS_DIR` or `~/.agent-harness/projects`. */
  projectsBase: z.string().min(1).optional(),
  /** How long a tool waits for its answer, in seconds (60 by default). */
  timeoutSeconds: z.number().gt(0).optional(),
  /** Put before each tool's registry id (`worktree_read`, `worktree_write`). */
  prefix: z.string().optional(),
});
export type WorktreeToolOptions = z.input<typeof WorktreeToolOptionsSchema>;

interface IStorageSeam {
  unitOfWork(): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-worktrees reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

function defaultProjectsBase(): string {
  const env = process.env["AGENT_HARNESS_PROJECTS_DIR"];
  return env !== undefined && env.trim() !== "" ? env.trim() : join(homedir(), ".agent-harness", "projects");
}

export default definePlugin<WorktreeToolOptions>({
  name: "tools-worktrees",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const given = WorktreeToolOptionsSchema.parse(options);
    const open = async (): Promise<LookupUnit> => {
      const uow = await storageOf(ctx).unitOfWork();
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = worktreeTools({
      open,
      tenant: given.tenant === undefined ? liveTenant(ctx) : given.tenant,
      policy: liveAccess(ctx),
      projectsBase: given.projectsBase ?? defaultProjectsBase,
      scrub: (text) => scrubPatterns(text).text,
      ...(given.timeoutSeconds === undefined ? {} : { timeoutSeconds: given.timeoutSeconds }),
    });
    for (const runtime of runtimes) {
      await registerRuntime(ctx, runtime, given.prefix);
    }
  },
});
