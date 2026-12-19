import { z } from "zod";

import { PluginCapability, definePlugin, registerDelegateOptions, registerHook } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { issueTools, reviewRequiredFor } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

import { ISSUE_GATE_DELEGATE_OPTIONS_ID, ISSUE_GATE_HOOK_ID, ISSUE_GATE_MATCHER, issueGateDecision } from "./Gate";
import { TaskBoardService } from "./Service";
import { registerTaskBoardSkills } from "./Skills";

/**
 * Options for the bundled `task-board` core plugin.
 */
export const TaskBoardOptionsSchema = z.strictObject({
  /** The tenant whose tasks the plugin works on; omitted uses the `tenant` seam. */
  tenant: z.string().min(1).optional(),
  /** How long a tool waits for its answer, in seconds (10 by default). */
  timeoutSeconds: z.number().gt(0).optional(),
  /** Optional prefix placed before each tool's registry id (`issue_read` ...). */
  prefix: z.string().optional(),
});
export type TaskBoardOptions = z.input<typeof TaskBoardOptionsSchema>;

interface IStorageSeam {
  unitOfWork(): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("task-board reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

/**
 * Bundled Core Plugin `task-board`: owns the Task Board service (`ctx.taskBoard`),
 * issue tools (`issue_read`, `issue_write`, `issue_review`), delegation gate & delegate options,
 * and task workflow skills.
 */
export default definePlugin<TaskBoardOptions>({
  name: "task-board",
  inject: ["tools", "skills", "hooks", "delegates"],
  capabilities: [
    PluginCapability.ContributeTools,
    PluginCapability.ContributeSkills,
    PluginCapability.HooksGate,
    PluginCapability.DelegateOptions,
  ],
  async apply(ctx, options) {
    const given = TaskBoardOptionsSchema.parse(options ?? {});

    new TaskBoardService(ctx, { ...(given.tenant === undefined ? {} : { tenant: given.tenant }) });

    const open = async (): Promise<LookupUnit> => {
      const uow = await storageOf(ctx).unitOfWork();
      return { uow, release: async () => await uow.commit() };
    };

    const runtimes = issueTools({
      open,
      tenant: given.tenant === undefined ? liveTenant(ctx) : given.tenant,
      policy: liveAccess(ctx),
      scrub: (text) => scrubPatterns(text).text,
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

    registerHook(ctx, {
      id: ISSUE_GATE_HOOK_ID,
      event: "pre_tool_use",
      kind: "gate",
      matcher: ISSUE_GATE_MATCHER,
      handler: async (payload, call) => {
        const p = payload as { tool_input?: unknown; session_id?: string | null };
        return (await issueGateDecision({ toolInput: p.tool_input, sessionId: p.session_id ?? null, lookups: call.lookups })) ?? undefined;
      },
    });

    registerDelegateOptions(ctx, {
      id: ISSUE_GATE_DELEGATE_OPTIONS_ID,
      options: (scope) => (scope.projectId === null ? {} : { issue: "optional", taskFolder: "optional" }),
    });

    registerTaskBoardSkills(ctx);
  },
});
