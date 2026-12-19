import { z } from "zod";

import { PluginCapability, definePlugin, registerDelegateOptions, registerHook } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { scrubPatterns } from "@agent-harness/plugin-secrets";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { issueTools, reviewRequiredFor } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, LookupUnit } from "@agent-harness/sessions";

import { registerTaskBoardAgentExtensions } from "./AgentExtensions";
import { ISSUE_GATE_DELEGATE_OPTIONS_ID, ISSUE_GATE_HOOK_ID, ISSUE_GATE_MATCHER, issueGateDecision } from "./Gate";
import { TaskBoardService } from "./Service";
import { registerTaskBoardSkills } from "./Skills";
import { registerTaskBoardUi } from "./Ui";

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
  inject: ["tools", "skills", "hooks", "delegates", "ui"],
  capabilities: [
    PluginCapability.ContributeTools,
    PluginCapability.ContributeSkills,
    PluginCapability.ContributeUi,
    PluginCapability.HooksGate,
    PluginCapability.DelegateOptions,
  ],
  async apply(ctx, options) {
    const given = TaskBoardOptionsSchema.parse(options ?? {});
    const rowId = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "task-board";
    const lifecycle = ctx.root.get("pluginLifecycle");

    new TaskBoardService(ctx, {
      ...(given.tenant === undefined ? {} : { tenant: given.tenant }),
      ...(lifecycle === undefined ? {} : { tracker: { acquireRun: () => lifecycle.retain(rowId) } }),
    });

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

    let surfaceDisposers: (() => void)[] = [];
    const mountNewSurfaces = (): void => {
      if (surfaceDisposers.length > 0) {
        return;
      }
      surfaceDisposers = [
        registerHook(ctx, {
          id: ISSUE_GATE_HOOK_ID,
          event: "pre_tool_use",
          kind: "gate",
          matcher: ISSUE_GATE_MATCHER,
          handler: async (payload, call) => {
            const p = payload as { tool_input?: unknown; session_id?: string | null };
            return (await issueGateDecision({ toolInput: p.tool_input, sessionId: p.session_id ?? null, lookups: call.lookups })) ?? undefined;
          },
        }),
        registerDelegateOptions(ctx, {
          id: ISSUE_GATE_DELEGATE_OPTIONS_ID,
          options: (scope) => (scope.projectId === null ? {} : { issue: "optional", taskFolder: "optional" }),
        }),
        registerTaskBoardSkills(ctx),
        registerTaskBoardAgentExtensions(ctx),
        registerTaskBoardUi(ctx),
      ];
    };
    const unmountNewSurfaces = (): void => {
      const current = surfaceDisposers;
      surfaceDisposers = [];
      for (const dispose of current) {
        try {
          dispose();
        } catch {
          // ignore already-removed entries
        }
      }
    };

    mountNewSurfaces();
    if (lifecycle !== undefined) {
      const offDrain = lifecycle.onDrain(rowId, (draining) => {
        if (draining) {
          unmountNewSurfaces();
        } else {
          mountNewSurfaces();
        }
      });
      ctx.effect(() => () => {
        offDrain();
        unmountNewSurfaces();
      });
    }
  },
});
